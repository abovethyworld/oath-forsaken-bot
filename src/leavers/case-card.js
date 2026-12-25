'use strict';

// Case cards (Dec 24, 2026, leaver tracking design B): one card
// per leaving in the leaver thread, listing every leg of the
// leaving with its state - Proven (with the proof and the time),
// Waiting (with the owner of the next step), or Stuck (past the
// leg's age limit). The CC Rank Checklist entry and the WOM Sync
// case stay as the working surfaces for the in-game rank and the
// group; the card mirrors leg states from the stores and from
// live reads, and the case close reads the card: the day-7 sweep
// archives a case only when every leg reads Proven, and a
// thirty-day hard archive (with a Bot Health entry) covers a leg
// nobody can finish. The tombstone is written from the card, so
// it carries a proof time per leg.
//
// The group leg proves from a LIVE group read, never from the
// bot's saved group list (the two disagreed over Wolf's case:
// the saved list read done while the live group still held
// Rolitin). No panel tap carries the proof. The bot never
// removes anyone from the group; the card names the owner as
// the leg's owner, as it names every leg's owner.
//
// A return lands on the same card: restore opens a Returned
// section, the leaving legs the return replaces close as
// superseded in the render, and return legs prove under the same
// rules (group add by live read, rank state by live role read,
// card build by the website probe, link state by the live link
// store). One card holds the whole story.
//
// Proofs are historical: once a leg reads Proven it stays
// Proven, with its first proof and time. The card store
// (data/case-cards.json) is the record; the Discord message is a
// render of it, edited in place when the render changes.
//
// The thread post is a working surface, not the record (Dec 25,
// 2026 fix, the owner's order after the Surface 7 conversion reposted
// seven settled cards into the thread): a card stands in the
// thread only while the case has work left on it. A settled card
// (every leaving leg Proven, or the case already closed, with no
// unproven return leg) has its post taken down at the next card
// pass and is never posted again by any path - refresh,
// restore-on-missing, conversion, boot reconcile, walker. The
// record stays in the store and the case still archives to its
// tombstone on the day-7 sweep, which reads the record, not the
// post. A return reopens the card: the Returned section's open
// legs make the card stand again until they prove.
const fs = require('fs');
const path = require('path');
const {
  ContainerBuilder,
  TextDisplayBuilder,
  MessageFlags,
} = require('discord.js');
const config = require('../config');
const store = require('../store');
const { entryRsns } = require('../membership');
const { normRsnName, nameForList } = require('../rsn-links');
const { DAY_MS, safeFetchResult } = require('../utils');

const HOUSE_RED = 0xA31621;

const CARDS_FILE = path.join(__dirname, '..', '..', 'data', 'case-cards.json');
const TAG = '[case-card]';

const LEG_LABELS = {
  record: 'Membership record',
  link: 'RSN link',
  connectCode: 'Plugin connect code',
  ccRank: 'CC rank',
  roles: 'Server roles',
  group: 'Wise Old Man group',
  website: 'Website card',
  trackedSet: 'Tracked set',
  seniority: 'Seniority clock',
};
const RETURN_LEG_LABELS = {
  groupAdd: 'Group add',
  rankState: 'Rank state',
  cardBuild: 'Website card',
  linkState: 'RSN link',
};
// Age limits per leg (Design A's numbers): a Waiting leg older
// than its limit reads Stuck and posts one Bot Health entry per
// spell. Bot-owned legs prove at case open and never age.
const LEG_AGE_MS = {
  group: 2 * DAY_MS, ccRank: 3 * DAY_MS, website: 1 * DAY_MS,
  roles: 3 * DAY_MS, trackedSet: 3 * DAY_MS,
  groupAdd: 2 * DAY_MS, cardBuild: 1 * DAY_MS, rankState: 3 * DAY_MS, linkState: 3 * DAY_MS,
};
const LEG_OWNERS = {
  ccRank: 'CC Updaters', group: 'the owner', website: 'Website export',
  roles: 'Role watch', trackedSet: 'the bot',
  groupAdd: 'the owner', rankState: 'CC Updaters', cardBuild: 'Website export', linkState: 'the member',
};

// The one RSN name fold lives in rsn-links (normRsnName); this
// lane calls it like every other surface instead of keeping a
// local copy with a narrower rule.
const fold = (n) => normRsnName(n);

// ---- Store ---------------------------------------------------------------

function loadCards() {
  const raw = store.loadJsonSafe(CARDS_FILE, () => ({}),
    (v) => v && typeof v === 'object' && !Array.isArray(v));
  return raw && typeof raw === 'object' ? raw : {};
}

function saveCards(cards) {
  fs.mkdirSync(path.dirname(CARDS_FILE), { recursive: true });
  store.atomicWrite(CARDS_FILE, cards && typeof cards === 'object' ? cards : {});
}

function getCard(userId) {
  return loadCards()[String(userId)] || null;
}

// ---- Leg helpers -----------------------------------------------------------

function proven(at, proof) {
  return { state: 'Proven', at, proof, owner: null, note: null, since: null, alertedAt: null };
}
function waiting(owner, since, note) {
  return { state: 'Waiting', at: null, proof: null, owner, note: note || null, since, alertedAt: null };
}
// Proofs are historical: a Proven leg is never rewritten by a
// later read. A Waiting leg keeps its original since (its age).
function keepLeg(prev, next) {
  if (prev && prev.state === 'Proven') return prev;
  if (prev && next && next.state === 'Waiting') return { ...next, since: prev.since || next.since, alertedAt: prev.alertedAt || null };
  return next;
}
function legAgeMs(leg, now) {
  return leg && leg.state !== 'Proven' && leg.since ? Math.max(0, now - leg.since) : 0;
}
function isStuck(key, leg, now) {
  if (!leg || leg.state === 'Proven') return false;
  const limit = LEG_AGE_MS[key];
  return typeof limit === 'number' && legAgeMs(leg, now) > limit;
}
function allProven(legs) {
  return Object.values(legs || {}).every((l) => l && l.state === 'Proven');
}
// Settled: the case has no work left on it, so its card is
// record, not a working post. Every leaving leg Proven settles a
// card, and so does the close stamp; an unproven return leg
// unsettles it (the return is live work on the same card).
function isSettledCard(card) {
  if (!card) return false;
  if (card.returned && !allProven(card.returned.legs)) return false;
  if (card.closedAt) return true;
  return allProven(card.legs);
}
function unprovenKeys(legs, now) {
  return Object.entries(legs || {}).filter(([, l]) => !l || l.state !== 'Proven').map(([k]) => k);
}

// ---- Facts -----------------------------------------------------------------
// One gather for a refresh. Every live read is guarded: a failed
// read reads as null (unknown), and the derivation keeps the
// leg's prior state for an unknown fact - a failed read never
// proves or unproves a leg. deps is the test seam, mirroring the
// card-population guard's shape.

async function defaultProbeCard(rsn) {
  const payload = await require('../cards/showoff').siteCardPayload(rsn);
  return !!payload;
}

async function gatherFacts(client, guild, userId, theCase, deps = {}) {
  const facts = { now: Date.now(), rsns: (theCase && theCase.rsns) || [] };
  const links = deps.links !== undefined ? deps.links : require('../rsn-links').loadLinksSafe();
  facts.liveLink = links ? links[String(userId)] || null : null;
  facts.liveLinkRsns = facts.liveLink ? [...entryRsns(facts.liveLink),
    ...(Array.isArray(facts.liveLink.verified) ? facts.liveLink.verified : [])] : [];
  facts.holderByName = new Map();
  if (links) {
    for (const [holder, entry] of Object.entries(links)) {
      for (const n of [...entryRsns(entry), ...(entry && Array.isArray(entry.verified) ? entry.verified : [])]) {
        facts.holderByName.set(fold(n), String(holder));
      }
    }
  }
  try {
    const cc = deps.ccLoad ? deps.ccLoad() : require('../cc-checklist').load();
    facts.removeEntryOpen = ((cc && cc.entries) || [])
      .some((e) => e && e.userId === String(userId) && e.newRank === 'Remove');
  } catch { facts.removeEntryOpen = null; }
  facts.groupNames = deps.groupNames !== undefined ? deps.groupNames : null;
  if (deps.groupNames === undefined) {
    if (!facts.rsns.length) facts.groupNames = []; // no names to check: no live read needed
    else {
      try {
        facts.groupNames = await require('../cards/wom').getGroupMembers(config.womGroupId);
      } catch { facts.groupNames = null; }
    }
  }
  facts.cardByName = {};
  if (deps.cardByName !== undefined) {
    facts.cardByName = deps.cardByName;
  } else if (facts.rsns.length) {
    const probe = deps.probeCard || defaultProbeCard;
    for (const rsn of facts.rsns) {
      try { facts.cardByName[fold(rsn)] = !!(await probe(rsn)); }
      catch { facts.cardByName[fold(rsn)] = null; }
    }
  }
  facts.trackedNames = deps.trackedNames !== undefined ? deps.trackedNames : null;
  if (deps.trackedNames === undefined) {
    if (!facts.rsns.length) facts.trackedNames = [];
    else {
      try { facts.trackedNames = await require('../cards/showoff').cardTrackedNames(); }
      catch { facts.trackedNames = null; }
    }
  }
  try {
    const dataDir = path.join(__dirname, '..', '..', 'data');
    const friends = store.loadJsonPlain(path.join(dataDir, 'friends.json'), () => null);
    facts.friendByName = new Map();
    if (Array.isArray(friends)) {
      for (const e of friends) if (e && e.rsn) facts.friendByName.set(fold(e.rsn), String(e.discordId || ''));
    }
  } catch { facts.friendByName = new Map(); }
  facts.membershipRecord = deps.membershipRecord !== undefined ? deps.membershipRecord
    : (store.getMembership(config.guildId) || {})[String(userId)] || null;
  facts.memberRoles = deps.memberRoles !== undefined ? deps.memberRoles : null;
  facts.memberGone = deps.memberGone === true;
  if (deps.memberRoles === undefined && guild) {
    try {
      const member = await guild.members.fetch(String(userId));
      if (member) facts.memberRoles = [...require('../staff/role-watch').roleIdsOf(member)];
    } catch (e) {
      // Only an Unknown Member answer proves the person is gone;
      // a failed fetch proves nothing and keeps the prior state.
      if (e && e.code === 10007) facts.memberGone = true;
    }
  }
  return facts;
}

// ---- Derivation --------------------------------------------------------------
// Pure over facts: the new leg states for a case. Bot-owned legs
// are seeded Proven at creation and stay Proven through
// keepLeg; this derivation owns the legs a refresh can move.

function deriveLegs(theCase, prevLegs, facts) {
  const legs = { ...(prevLegs || {}) };
  const now = facts.now;
  const openedAt = theCase.openedAt || now;
  const rsns = facts.rsns;
  const set = (key, next) => { legs[key] = keepLeg(legs[key], next); };

  // CC rank: a Remove entry open on the checklist is the work;
  // its closure is the proof. No rank held, nothing to prove.
  if (!theCase.priorRank) {
    set('ccRank', proven(openedAt, 'No CC rank held — nothing to remove'));
  } else if (facts.removeEntryOpen === true) {
    set('ccRank', waiting(LEG_OWNERS.ccRank, openedAt, 'Remove CC rank entry open on the checklist'));
  } else if (facts.removeEntryOpen === false) {
    set('ccRank', proven(now, 'Remove CC rank entry closed on the checklist'));
  }

  // Server roles: a server leave takes them; a panel removal
  // waits for the role watch to line the member's roles up with
  // the record (no clan access role left), or for the member to
  // be gone from the server.
  if (theCase.openedBy === 'panel') {
    if (facts.memberGone) {
      set('roles', proven(now, 'Member no longer in the server'));
    } else if (Array.isArray(facts.memberRoles)) {
      let access = [];
      try { access = require('../staff/role-watch').ACCESS_ROLE_IDS || []; } catch { access = []; }
      const held = facts.memberRoles.filter((id) => access.map(String).includes(String(id)));
      if (!held.length) set('roles', proven(now, 'Live role read: no clan access role held'));
      else set('roles', waiting(LEG_OWNERS.roles, openedAt, 'Clan access role still held'));
    }
  }

  // Wise Old Man group: proves from a live read only.
  if (!rsns.length) {
    set('group', proven(openedAt, 'No RSNs to remove from the group'));
  } else if (Array.isArray(facts.groupNames)) {
    const groupKeys = new Set(facts.groupNames.map(fold));
    const stillIn = rsns.filter((r) => groupKeys.has(fold(r)));
    if (!stillIn.length) set('group', proven(now, `Live group read: ${rsns.join(', ')} not in the group`));
    else set('group', waiting(LEG_OWNERS.group, openedAt, `${stillIn.join(', ')} still in the group`));
  }

  // Website card: the probe is the proof - no card built for any
  // case name. An unanswered probe keeps the prior state.
  if (!rsns.length) {
    set('website', proven(openedAt, 'No RSNs — no card to take down'));
  } else if (rsns.every((r) => facts.cardByName[fold(r)] !== null && facts.cardByName[fold(r)] !== undefined)) {
    const standing = rsns.filter((r) => facts.cardByName[fold(r)]);
    if (!standing.length) set('website', proven(now, 'No card built for the case names'));
    else set('website', waiting(LEG_OWNERS.website, openedAt, `Card still built for ${standing.join(', ')}`));
  }

  // Tracked set: a case name still promised a card is a leg
  // unless the claim belongs to someone else now (a live link
  // under another account, or a friends-file entry under another
  // account - the name moved on; the departed person's own claim
  // is what the leg watches).
  if (!rsns.length) {
    set('trackedSet', proven(openedAt, 'No RSNs'));
  } else if (Array.isArray(facts.trackedNames)) {
    const trackedKeys = new Set(facts.trackedNames.map(fold));
    const stuck = rsns.filter((r) => {
      if (!trackedKeys.has(fold(r))) return false;
      const holder = facts.holderByName.get(fold(r));
      if (holder && holder !== String(facts.userId)) return false;
      const friendHolder = facts.friendByName.get(fold(r));
      if (friendHolder && friendHolder !== String(facts.userId)) return false;
      return true;
    });
    if (!stuck.length) set('trackedSet', proven(now, 'No case name in the tracked set'));
    else set('trackedSet', waiting(LEG_OWNERS.trackedSet, openedAt, `${stuck.join(', ')} still in the tracked set`));
  }
  return legs;
}

function deriveReturnLegs(card, prevLegs, facts) {
  const legs = { ...(prevLegs || {}) };
  const now = facts.now;
  const rsns = (card.who && card.who.rsns) || [];
  const set = (key, next) => { legs[key] = keepLeg(legs[key], next); };
  const since = (card.returned && card.returned.at) || now;

  if (facts.liveLinkRsns && facts.liveLinkRsns.length) {
    set('linkState', proven(now, `Live link holds ${facts.liveLinkRsns.join(', ')}`));
  } else {
    set('linkState', waiting(LEG_OWNERS.linkState, since, 'No live link yet'));
  }
  if (Array.isArray(facts.groupNames) && rsns.length) {
    const groupKeys = new Set(facts.groupNames.map(fold));
    const missing = rsns.filter((r) => !groupKeys.has(fold(r)));
    if (!missing.length) set('groupAdd', proven(now, 'Live group read: in the group'));
    else set('groupAdd', waiting(LEG_OWNERS.groupAdd, since, `${missing.join(', ')} not in the group yet`));
  }
  const rankRoleIds = [...(config.seniorityRanks || [])].map((r) => r.roleId).filter(Boolean).map(String);
  if (Array.isArray(facts.memberRoles)) {
    const held = facts.memberRoles.filter((id) => rankRoleIds.includes(String(id)));
    if (!held.length) set('rankState', proven(now, 'Live role read: no clan rank role held'));
    else set('rankState', waiting(LEG_OWNERS.rankState, since, 'A clan rank role is still held'));
  } else if (facts.memberGone) {
    set('rankState', proven(now, 'Member no longer in the server'));
  }
  // Card build at the new standing: owed when the standing is a
  // card standing for this name (member record; friend entry;
  // guest only when the group carries the name - the site's own
  // rule). Not owed reads Proven with the reason.
  const standing = facts.membershipRecord && facts.membershipRecord.standing;
  let owed = null;
  if (standing === 'member') owed = true;
  else if (standing === 'guest') {
    owed = Array.isArray(facts.groupNames)
      ? rsns.some((r) => new Set(facts.groupNames.map(fold)).has(fold(r))) : null;
  } else if (!standing && rsns.some((r) => facts.friendByName.get(fold(r)) === String(facts.userId))) owed = true;
  else if (standing === 'left') owed = false;
  if (owed === false) {
    set('cardBuild', proven(now, `No card owed at ${standing || 'no'} standing`));
  } else if (owed === true && rsns.length
    && rsns.every((r) => facts.cardByName[fold(r)] !== null && facts.cardByName[fold(r)] !== undefined)) {
    if (rsns.some((r) => facts.cardByName[fold(r)])) set('cardBuild', proven(now, 'Card built at the new standing'));
    else set('cardBuild', waiting(LEG_OWNERS.cardBuild, since, 'Card not built yet at the new standing'));
  }
  return legs;
}

// ---- Card lifecycle -----------------------------------------------------------

function whoOf(theCase) {
  return {
    name: theCase.name || null,
    rsns: Array.isArray(theCase.rsns) ? theCase.rsns : [],
    openedAt: theCase.openedAt || Date.now(),
    openedBy: theCase.openedBy || null,
    leaveKind: theCase.leaveKind || null,
    banned: theCase.banned === true || theCase.leaveKind === 'ban',
    priorStanding: theCase.priorStanding || null,
    priorRank: theCase.priorRank || null,
  };
}

// Create the card record for a freshly opened case. Store-only
// plus two store reads (the checklist, the tracked set): the
// bot-owned legs seed Proven from the case open's own writes,
// and the live-read legs start Waiting for the first card walk.
// Never throws - a case must never fail because its card did.
async function openCard(client, guild, theCase, userId, deps = {}) {
  try {
    const cards = loadCards();
    if (cards[String(userId)]) return cards[String(userId)];
    const now = Date.now();
    const openedAt = theCase.openedAt || now;
    const facts = await gatherFacts(client, guild, userId, theCase, {
      ...deps, groupNames: null, cardByName: {}, memberRoles: null, trackedNames: null,
    });
    facts.userId = String(userId);
    facts.now = now;
    const legs = {
      record: proven(openedAt, 'Membership record marked left at case open'),
      link: proven(openedAt, 'RSN link parked in the case'),
      connectCode: proven(openedAt, 'Plugin connect code revoked at case open'),
      seniority: proven(openedAt, 'The left record ends seniority eligibility'),
    };
    if (theCase.openedBy !== 'panel') {
      legs.roles = proven(openedAt, 'Roles left the server with the member');
    }
    Object.assign(legs, deriveLegs(theCase, legs, facts));
    if (!legs.roles) legs.roles = waiting(LEG_OWNERS.roles, openedAt, 'Waiting on the role watch');
    if (!legs.group) legs.group = theCase.rsns && theCase.rsns.length
      ? waiting(LEG_OWNERS.group, openedAt, 'Waiting on a live group read') : proven(openedAt, 'No RSNs to remove from the group');
    if (!legs.website) legs.website = theCase.rsns && theCase.rsns.length
      ? waiting(LEG_OWNERS.website, openedAt, 'Waiting on the website export') : proven(openedAt, 'No RSNs — no card to take down');
    if (!legs.trackedSet) legs.trackedSet = waiting(LEG_OWNERS.trackedSet, openedAt, 'Waiting on the first card walk');
    const card = {
      who: whoOf(theCase), createdAt: now, messageId: null,
      legs, returned: null, closedAt: null, closeKind: null, unprovenLegs: null,
    };
    cards[String(userId)] = card;
    saveCards(cards);
    await syncCardMessage(client, cards, String(userId), deps);
    return card;
  } catch (e) {
    console.error(`${TAG} card open failed for ${userId}:`, e.message);
    return null;
  }
}

// Refresh one case's card from the world. Returns the card, or
// null when there is nothing to refresh.
async function refreshCase(client, guild, userId, deps = {}) {
  try {
    const id = String(userId);
    const cleanup = require('./leaver-cleanup');
    const theCase = cleanup.getCase(id);
    const cards = loadCards();
    let card = cards[id];
    if (!card && !theCase) return null;
    if (!card && theCase) {
      card = await openCard(client, guild, theCase, id, deps);
      if (!card) return null;
      // Fall through and refresh the returned card in place. (No
      // recursive retry: a store that did not keep the write -
      // a stubbed store in the test suites - would send a
      // create-and-recheck loop spinning forever.)
    }
    const factsCase = theCase || { rsns: card.who.rsns, openedAt: card.who.openedAt, openedBy: card.who.openedBy, priorRank: card.who.priorRank };
    const facts = await gatherFacts(client, guild, id, factsCase, deps);
    facts.userId = id;
    if (theCase) {
      card.legs = deriveLegs(theCase, card.legs, facts);
      card.who = { ...card.who, banned: card.who.banned || theCase.banned === true || theCase.leaveKind === 'ban' };
    }
    // Return detection for a closed card: a record or a live
    // link reappearing for a person whose case already closed
    // opens the Returned section here, so a return the restore
    // path never saw still lands on the card.
    if (!theCase && card.closedAt && !card.returned) {
      const back = (facts.membershipRecord && facts.membershipRecord.standing !== 'left')
        || (facts.liveLinkRsns && facts.liveLinkRsns.length);
      if (back) card.returned = { at: facts.now, legs: {} };
    }
    if (card.returned) {
      card.returned.legs = deriveReturnLegs(card, card.returned.legs, facts);
    }
    await noteStuckLegs(client, id, card, facts.now);
    const fresh = loadCards();
    fresh[id] = card;
    saveCards(fresh);
    await syncCardMessage(client, fresh, id, deps);
    return card;
  } catch (e) {
    console.error(`${TAG} refresh failed for ${userId}:`, e.message);
    return null;
  }
}

// The walker: refresh every open case's card, every closed card
// with an unfinished Returned section, and detect returns for
// closed cards. Twice a day from the job table.
async function refreshAllCards(client, guild, deps = {}) {
  const out = { refreshed: [], returnedOpened: [] };
  try {
    const cleanup = require('./leaver-cleanup');
    const caseIds = Object.keys(cleanup.loadCases() || {});
    const cards = loadCards();
    const cardIds = Object.keys(cards).filter((k) => !k.startsWith('_'));
    const ids = new Set([...caseIds, ...cardIds]);
    for (const id of ids) {
      const before = cards[id] && cards[id].returned;
      const card = await refreshCase(client, guild, id, deps);
      if (card) {
        out.refreshed.push(id);
        if (!before && card.returned) out.returnedOpened.push(id);
      }
    }
  } catch (e) {
    console.error(`${TAG} walk failed:`, e.message);
  }
  return out;
}

// Migration door (Dec 24, 2026): every open case that predates
// the cards gets one, derived the same way, with any named proof
// overrides applied (a proof a human read supplies, recorded as
// that read - proofs are sticky, so the override is never
// overwritten by a later read).
async function ensureCardsForOpenCases(client, guild, deps = {}) {
  const cleanup = require('./leaver-cleanup');
  const done = [];
  // A named proof override is the proof of record for its leg:
  // the migration names a human read, and the card carries that
  // read, with its time - even when a walker read has already
  // proven the leg in the meantime (the named read is usually
  // the earlier, truer proof; the walker merely confirmed it).
  // Stickiness governs the walker's own reads, never this door.
  // Applied before the refresh so the refresh cannot overwrite
  // it, and again after, for a leg the refresh moved first.
  const applyOverrides = (userId, overrides) => {
    if (!overrides) return false;
    const cards = loadCards();
    const live = cards[userId];
    if (!live) return false;
    let touched = false;
    for (const [key, o] of Object.entries(overrides)) {
      if (live.legs[key] && (live.legs[key].proof !== o.proof || live.legs[key].at !== o.at)) {
        live.legs[key] = proven(o.at, o.proof);
        touched = true;
      }
    }
    if (touched) saveCards(cards);
    return touched;
  };
  for (const [userId, theCase] of Object.entries(cleanup.loadCases() || {})) {
    const overrides = deps.legProofOverrides && deps.legProofOverrides[userId];
    if (!getCard(userId)) await openCard(client, guild, theCase, userId, deps);
    applyOverrides(userId, overrides);
    const card = await refreshCase(client, guild, userId, deps);
    if (card && applyOverrides(userId, overrides)) {
      const cards = loadCards();
      await syncCardMessage(client, cards, userId, deps);
    }
    if (card) done.push(userId);
  }
  return done;
}

// A restore landed: open the Returned section on the card. The
// return legs seed from store reads; live reads flip them on the
// next walk. Never throws.
async function markReturned(client, guild, userId, deps = {}) {
  try {
    const id = String(userId);
    const cards = loadCards();
    const card = cards[id];
    if (!card || card.returned) return card || null;
    const facts = await gatherFacts(client, guild, id, { rsns: card.who.rsns }, {
      ...deps, groupNames: null, cardByName: {}, memberRoles: null, trackedNames: null,
    });
    facts.userId = id;
    card.returned = { at: Date.now(), legs: {} };
    card.returned.legs = deriveReturnLegs(card, {}, facts);
    for (const key of Object.keys(RETURN_LEG_LABELS)) {
      if (!card.returned.legs[key]) {
        card.returned.legs[key] = waiting(LEG_OWNERS[key], card.returned.at, 'Waiting on the next card walk');
      }
    }
    saveCards(cards);
    await syncCardMessage(client, cards, id, deps);
    return card;
  } catch (e) {
    console.error(`${TAG} return mark failed for ${userId}:`, e.message);
    return null;
  }
}

function markClosed(userId, kind, unprovenLegs) {
  try {
    const cards = loadCards();
    const card = cards[String(userId)];
    if (!card) return;
    card.closedAt = Date.now();
    card.closeKind = kind;
    card.unprovenLegs = unprovenLegs || null;
    saveCards(cards);
  } catch (e) {
    console.error(`${TAG} close mark failed for ${userId}:`, e.message);
  }
}

// The close gate for the day-7 sweep: refresh the card, then say
// whether every leg reads Proven.
async function legGate(client, guild, userId, theCase, deps = {}) {
  const card = await refreshCase(client, guild, userId, deps);
  if (!card) {
    // No card could be built or read: the gate cannot prove the
    // legs, so the case stays open (the thirty-day hard archive
    // in the sweep is the backstop, and it reads the same null).
    return { proven: false, unproven: ['card'], card: null };
  }
  const unproven = unprovenKeys(card.legs, Date.now());
  return { proven: unproven.length === 0, unproven, card };
}

// Per-leg proof times for the tombstone, from the card.
function cardLegProofs(userId) {
  const card = getCard(userId);
  if (!card) return null;
  const out = {};
  for (const [key, leg] of Object.entries(card.legs || {})) {
    out[key] = leg && leg.state === 'Proven' ? { at: leg.at, proof: leg.proof } : { at: null, proof: null };
  }
  return out;
}

// One Bot Health entry per stuck spell per leg. Never pings.
async function noteStuckLegs(client, userId, card, now) {
  const groups = [['legs', card.legs], ['returned', card.returned && card.returned.legs]];
  for (const [, legs] of groups) {
    if (!legs) continue;
    for (const [key, leg] of Object.entries(legs)) {
      if (!isStuck(key, leg, now) || leg.alertedAt) continue;
      const label = LEG_LABELS[key] || RETURN_LEG_LABELS[key] || key;
      const name = (card.who && card.who.name) || `user ${userId}`;
      const text = `Leaver case: ${name}'s ${label} leg is stuck (${Math.floor(legAgeMs(leg, now) / DAY_MS)} days): `
        + `${leg.note || 'waiting'}. Owner: ${leg.owner || 'unknown'}. The case card in the leaver thread carries the state.`;
      let sent = false;
      try {
        sent = await require('../bot-health').alertHealth(client, `case-leg-${userId}-${key}`, text);
      } catch { sent = false; }
      if (sent) leg.alertedAt = now;
    }
  }
}

// ---- Render -----------------------------------------------------------------

const fmtDate = (ms) => (typeof ms === 'number' ? `<t:${Math.floor(ms / 1000)}:d>` : '—');
const fmtAge = (ms) => {
  const d = Math.floor(ms / DAY_MS);
  if (d >= 1) return `${d} day${d === 1 ? '' : 's'}`;
  const h = Math.floor(ms / (3600 * 1000));
  return `${h} hour${h === 1 ? '' : 's'}`;
};

function legLine(key, leg, now, labels) {
  const label = labels[key] || key;
  if (!leg) return `${label} — Waiting`;
  if (leg.state === 'Proven') return `${label} — Proven · ${fmtDate(leg.at)}${leg.proof ? `: ${leg.proof}` : ''}`;
  const stuck = isStuck(key, leg, now);
  const state = stuck ? `Stuck (${fmtAge(legAgeMs(leg, now))})` : 'Waiting';
  const owner = leg.owner ? ` — owner: ${leg.owner}` : '';
  const note = leg.note ? `${leg.owner ? ' — ' : ': '}${leg.note}` : '';
  return `${label} — ${state}${owner}${note}`;
}

// The title both renders print: a display name and the RSN
// list that follows it, or no list. The name comes through
// staffNameOf, so the placeholder guard covers both renders -
// a stored "user <id>" name never prints; the RSN carries the
// card instead. When the list follows, the name goes through
// the shared nameForList rule in src/rsn-links.js (the rule the
// Reminders panel and the CC checklist follow): a recorded
// nickname already carries its RSN in brackets ("Imoen
// [ImoenImoen]"), so the name's own bracket comes off and the
// title carries exactly one bracket group, the full list. A
// list that is just the display name itself does not follow.
function titleOf(card) {
  const who = card.who || {};
  const joined = (who.rsns || []).join(', ');
  const base = staffNameOf(card);
  const show = Boolean(joined) && joined !== base;
  return { name: show ? nameForList(base) : base, rsns: show ? joined : '' };
}

// The full record render: every leg with its proof. This is
// what the case record carries and what comes out when someone
// asks for the proofs. The staff thread does NOT get this render
// (Dec 23, 2026 ruling): the thread gets renderStaffCard below.
function renderCard(card) {
  const now = Date.now();
  const who = card.who || {};
  const title = titleOf(card);
  const kindBits = [];
  if (who.openedBy === 'panel') kindBits.push('staff removal');
  else kindBits.push('server leave');
  if (who.banned) kindBits.push('banned');
  else if (who.leaveKind === 'kick') kindBits.push('kick');
  else if (who.leaveKind === 'unknown') kindBits.push('leave kind unconfirmed');
  const lines = [];
  lines.push(`**Leaver case — ${title.name}${title.rsns ? ` (${title.rsns})` : ''}**`);
  lines.push(`Left ${fmtDate(who.openedAt)} · ${kindBits.join(' · ')} · was ${who.priorRank || 'no rank'}, standing ${who.priorStanding || 'unknown'}`);
  for (const key of Object.keys(LEG_LABELS)) {
    if (card.legs && card.legs[key]) lines.push(legLine(key, card.legs[key], now, LEG_LABELS));
  }
  if (card.returned) {
    lines.push('');
    lines.push(`**Returned** ${fmtDate(card.returned.at)}`);
    for (const key of Object.keys(RETURN_LEG_LABELS)) {
      if (card.returned.legs && card.returned.legs[key]) lines.push(legLine(key, card.returned.legs[key], now, RETURN_LEG_LABELS));
    }
    if (allProven(card.returned.legs)) lines.push('Return complete — every return leg proven.');
  }
  if (card.closedAt) {
    lines.push('');
    if (card.closeKind === 'hard-archive') {
      lines.push(`Case closed ${fmtDate(card.closedAt)} — thirty-day archive with legs unproven: ${(card.unprovenLegs || []).join(', ')}. Tombstone written.`);
    } else {
      lines.push(`Case closed ${fmtDate(card.closedAt)} — every leg proven. Tombstone written.`);
    }
  }
  return lines.join('\n').slice(0, 1990);
}

// The staff-thread render (Dec 23, 2026 ruling, on the first
// live cards): short, in the house card style. The person's name
// comes first and biggest; a raw user id never appears (a case
// whose recorded name is only the id placeholder falls back to
// the RSN). The card shows only the legs still open, each with
// its owner named, in plain words. When every leg is proven the
// card collapses to one closing line - the full proof lines stay
// in the case record (renderCard) and come out when asked for,
// they do not stack in the staff thread.
function staffNameOf(card) {
  const who = card.who || {};
  const name = who.name && !/^user \d+$/.test(who.name) ? who.name : null;
  return name || (who.rsns && who.rsns[0]) || 'Former member';
}

function renderStaffCard(card) {
  const now = Date.now();
  const who = card.who || {};
  const title = titleOf(card);
  const kindBits = [];
  if (who.openedBy === 'panel') kindBits.push('staff removal');
  else kindBits.push('server leave');
  if (who.banned) kindBits.push('banned');
  else if (who.leaveKind === 'kick') kindBits.push('kick');
  else if (who.leaveKind === 'unknown') kindBits.push('leave kind unconfirmed');
  const lines = [];
  lines.push(`**${title.name}${title.rsns ? ` (${title.rsns})` : ''}**`);
  lines.push(`Left ${fmtDate(who.openedAt)} · ${kindBits.join(' · ')} · was ${who.priorRank || 'no rank'}, standing ${who.priorStanding || 'unknown'}`);

  const openLines = (legs, labels) => Object.keys(labels)
    .filter((key) => legs && legs[key] && legs[key].state !== 'Proven')
    .map((key) => legLine(key, legs[key], now, labels));
  const openLeaving = openLines(card.legs, LEG_LABELS);
  if (openLeaving.length) lines.push(...openLeaving);

  let openReturn = [];
  if (card.returned) {
    openReturn = openLines(card.returned.legs, RETURN_LEG_LABELS);
    if (openReturn.length) {
      lines.push(`**Returned** ${fmtDate(card.returned.at)} — still open:`);
      lines.push(...openReturn);
    }
  }

  if (!openLeaving.length && !openReturn.length) {
    if (card.closedAt && card.closeKind === 'hard-archive') {
      const labels = { ...LEG_LABELS, ...RETURN_LEG_LABELS };
      const names = (card.unprovenLegs || []).map((k) => labels[k] || k).join(', ');
      lines.push(`Case closed ${fmtDate(card.closedAt)} — archived at thirty days with steps unproven: ${names}.`);
    } else if (card.closedAt) {
      lines.push(`Case closed ${fmtDate(card.closedAt)} — every step proven.`);
    } else if (card.returned) {
      lines.push(`Returned ${fmtDate(card.returned.at)} — every return step proven.`);
    } else {
      lines.push('Every step proven — nothing left open.');
    }
  }
  return lines.join('\n').slice(0, 1990);
}

// ---- Discord side ---------------------------------------------------------------
// The card message lives in the thread leaver cases already post
// to (the checklist thread: case posts and restore offers land
// there today), so a leaving's card sits with its case post and
// no new surface is created. The thread id is remembered in the
// card store. Every Discord step is guarded: the store is the
// record, and a failed post or edit retries on the next refresh.

async function ensureThread(client, cards) {
  try {
    if (!client) return null;
    const { needChannel } = require('../utils');
    const threadId = (cards._thread && cards._thread.threadId)
      || (config.ccChecklist && config.ccChecklist.threadId);
    if (!threadId) return null;
    const thread = await needChannel(client, threadId, 'case-card thread');
    if (thread && !cards._thread) {
      cards._thread = { threadId };
      saveCards(cards);
    }
    return thread || null;
  } catch (e) {
    console.error(`${TAG} thread ensure failed:`, e.message);
    return null;
  }
}

// The card post in the new card style (Dec 24, 2026, Surface 7
// of the card-style run): one red container holding the staff
// card's words as text. This surface has no card picture, no
// buttons, and no embed form: the words are the surface, so the
// card form and the fallback are the same payload. The name line
// stands as the container's heading, so the person's name reads
// first and biggest; every word under it is renderStaffCard's,
// unchanged.
function staffCardText(card) {
  const text = renderStaffCard(card);
  const nl = text.indexOf('\n');
  const first = nl < 0 ? text : text.slice(0, nl);
  const rest = nl < 0 ? '' : text.slice(nl);
  const m = first.match(/^\*\*(.+)\*\*$/);
  return (m ? `## ${m[1]}` : first) + rest;
}

function buildStaffPayload(card) {
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(staffCardText(card)));
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    allowedMentions: { parse: [] },
  };
}

// The words a standing card message carries, whichever style it
// stands in: the container's text for a new-style post, the plain
// content for a pre-style one. Null when neither can be read.
function messageTextOf(msg) {
  if (!msg) return null;
  if (typeof msg.content === 'string' && msg.content) return msg.content;
  try {
    const asJson = (x) => (x && typeof x.toJSON === 'function' ? x.toJSON() : x);
    const json = asJson(msg);
    for (const rawPart of (json && json.components) || []) {
      const part = asJson(rawPart);
      const subs = part && Array.isArray(part.components) ? part.components : [];
      for (const rawSub of subs) {
        const sub = asJson(rawSub);
        if (sub && typeof sub.content === 'string') return sub.content;
      }
    }
  } catch { /* unreadable shape: the caller treats it as changed */ }
  return null;
}

async function syncCardMessage(client, cards, userId, deps = {}) {
  try {
    if (!client || deps.noDiscord) return;
    const card = cards[String(userId)];
    if (!card) return;
    const thread = await ensureThread(client, cards);
    if (!thread) return;
    if (isSettledCard(card)) {
      // Settled cards never stand in the working thread (Dec 25,
      // 2026 fix): a standing post comes down here, the record's
      // pointer clears, and no path through this door posts the
      // card again - not the refresh, not the restore-on-missing
      // repost below, not the conversion. The record itself is
      // untouched: the store keeps the legs and proofs, and the
      // day-7 archive still writes the tombstone from it. A
      // transient fetch error keeps the pointer and retries on
      // the next pass; a proven-gone post just clears it.
      if (!card.messageId) return;
      if (!thread.messages || typeof thread.messages.fetch !== 'function') return;
      const res = await safeFetchResult(thread.messages.fetch(card.messageId), 'case-card settled message');
      if (res.error && !res.gone) return;
      if (res.value) {
        try {
          await res.value.delete();
        } catch (e) {
          console.error(`${TAG} settled card take-down failed for ${userId}:`, e.message);
          return;
        }
      }
      card.messageId = null;
      saveCards(cards);
      return;
    }
    const text = staffCardText(card);
    const payload = buildStaffPayload(card);
    if (card.messageId) {
      // The card already has a message (and is not settled: the
      // settled branch above has already taken those down). A
      // transient fetch error still skips the pass and posts
      // nothing - a duplicate card in the thread is worse than a
      // render that waits for the next refresh, and the store
      // stays the record. A post that reads gone (10008) is
      // reposted once below and the record repointed: a card
      // whose post is gone is a card staff cannot see, and one
      // repost per proven-gone read never stacks a duplicate.
      if (!thread.messages || typeof thread.messages.fetch !== 'function') return;
      const res = await safeFetchResult(thread.messages.fetch(card.messageId), 'case-card message');
      if (res.error && !res.gone) return;
      if (res.value) {
        const msg = res.value;
        const flagsReadable = msg.flags && typeof msg.flags.has === 'function';
        if (flagsReadable && !msg.flags.has(MessageFlags.IsComponentsV2)) {
          // Conversion: a pre-style post cannot take the new
          // style by edit, so it is deleted once and the fresh
          // post below takes its place (and its pin, when it
          // carries one). A failed delete posts nothing: the
          // next refresh retries rather than duplicating the card.
          const pinned = !!msg.pinned;
          try {
            await msg.delete();
          } catch (e) {
            console.error(`${TAG} pre-style card delete failed for ${userId}:`, e.message);
            return;
          }
          const sent = await thread.send(payload);
          card.messageId = sent.id;
          saveCards(cards);
          if (pinned && typeof sent.pin === 'function') {
            await sent.pin().catch((e) => console.error(`${TAG} card pin carry failed for ${userId}:`, e.message));
          }
          return;
        }
        if (messageTextOf(msg) !== text) await msg.edit(payload);
        return;
      }
    }
    const sent = await thread.send(payload);
    card.messageId = sent.id;
    saveCards(cards);
  } catch (e) {
    console.error(`${TAG} message sync failed for ${userId}:`, e.message);
  }
}

module.exports = {
  CARDS_FILE, LEG_LABELS, RETURN_LEG_LABELS, LEG_AGE_MS,
  loadCards, saveCards, getCard,
  proven, waiting, keepLeg, isStuck, allProven, isSettledCard, unprovenKeys,
  gatherFacts, deriveLegs, deriveReturnLegs,
  openCard, refreshCase, refreshAllCards, ensureCardsForOpenCases,
  markReturned, markClosed, legGate, cardLegProofs,
  renderCard, renderStaffCard, staffNameOf, syncCardMessage,
  staffCardText, buildStaffPayload, messageTextOf,
};
