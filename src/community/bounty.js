// Bounty board: staff posts contracts from the bounty pool (synced from
// the bounty sheet). No sign-up: anyone hunts, gets the drop while the
// contract is live, and claims from the board. Since Dec 26, 2026 (the
// owner's "Figure it out" on the bounty-as-modmail design) a claim
// rides the conversations engine: the claim opens (or joins) the
// member's one conversation under the Modmail channel, the member's
// side is their DMs with the bot (an opening DM names the contract
// and its proof, proof pictures land through the relay and run the
// proof check on their own, staff words and the grant or reject land
// as DM messages), and the staff side is the claim card in the
// conversation thread, one entry per claim with its own Check Proof,
// Grant Winnings and Reject buttons. The claim state stays here, in
// the bounty store, one record per claim; the engine only carries
// the conversation. Claims opened before the switch were keyed by
// their proof thread's id and finish on that road: the old thread
// payload and buttons below stay live for them, and the handlers
// tell the two apart by the claim's via field ('engine' for a claim
// opened on the engine; absent for a proof-thread claim, whose key
// IS its thread id).
const {
  AttachmentBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SeparatorBuilder,
  TextDisplayBuilder,
} = require('discord.js');
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { verifyProof, resolveRsn, dropsTrustedFor } = require('./bounty-verify');
const { atomicWrite, loadJsonSafe } = require('../store');
const { isStaff, ZAMORAK_RED, getRoleById, DAY_MS, HOUR_MS } = require('../utils');
const layouts = require('../layouts');

const STATE_FILE = path.join(__dirname, '..', '..', 'data', 'bounties.json');
// Time limit is set by threat level, not by hand.
const DAYS_BY_THREAT = { Easy: 7, Medium: 14, Hard: 21, Extreme: 21 };
// Clan member roles allowed to claim: Member, Friend of the Clan.
// (Iron Sworn and Unbound are labels only and grant nothing.)
const GUILD_MEMBER_ROLES = [config.roles.member, config.roles.friend].filter(Boolean);
const LANE_TITLES = { PvM: 'Reaper of Chaos', Skilling: 'Artisan of Chaos' };

// The pool lives in the data dir so staff edits land without a rebuild:
// the sync drops a fresh bounty-pool.json there and the next read picks it
// up. The bundled copy is only a first-boot fallback.
const POOL_FILE = path.join(__dirname, '..', '..', 'data', 'bounty-pool.json');
let POOL = [];
let poolMtime = 0;
let poolLoaded = false;
function loadPool() {
  // Stage 5: in the database modes the change stamp is the store's
  // database stamp and the read goes through the store, so the
  // pool follows STORE_BACKEND; json mode keeps the mtime gate.
  const db = require('../db');
  if (db.backendMode() !== 'json') {
    try {
      const stamp = db.storeUpdatedAt('bounty-pool');
      if (stamp !== poolMtime || !poolLoaded) {
        const parsed = require('../store').loadJsonPlain(POOL_FILE, () => null);
        if (parsed) {
          POOL = parsed.contracts || [];
          poolMtime = stamp;
          poolLoaded = true;
          console.log(`Bounty pool loaded from data dir: ${POOL.length} contracts`);
          return POOL;
        }
        poolMtime = stamp;
      } else {
        return POOL;
      }
    } catch { /* fall through to the bundled fallback */ }
    if (!POOL.length) {
      try {
        POOL = require('./bounty-pool.json').contracts || [];
      } catch {
        POOL = [];
      }
    }
    return POOL;
  }
  try {
    const st = fs.statSync(POOL_FILE);
    if (st.mtimeMs !== poolMtime) {
      POOL = JSON.parse(fs.readFileSync(POOL_FILE, 'utf8')).contracts || [];
      poolMtime = st.mtimeMs;
      poolLoaded = true;
      console.log(`Bounty pool loaded from data dir: ${POOL.length} contracts`);
    }
  } catch {
    if (!POOL.length) {
      try {
        POOL = require('./bounty-pool.json').contracts || [];
      } catch {
        POOL = [];
      }
    }
  }
  return POOL;
}
loadPool();

function loadState() {
  // Stage 5: the strict read through the backend — a missing store
  // is the first-run case; anything else throws, in every mode.
  const db = require('../db');
  if (db.backendMode() === 'sqlite') {
    const res = db.readStore('bounties');
    return res.found ? res.value : { bounties: {}, claims: {} };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (db.backendMode() === 'verify') db.verifyRead('bounties', raw);
    return raw;
  } catch (err) {
    if (err && err.code === 'ENOENT') return { bounties: {}, claims: {} };
    throw err;
  }
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  atomicWrite(STATE_FILE, state);
}

// Serializes state mutations (same pattern as teams' mutateTeams): one
// load-mutate-save cycle runs to completion before the next starts, so two
// handlers can never load the same state and save over each other's changes.
let stateQueue = Promise.resolve();
function mutateBounty(fn) {
  const run = stateQueue.then(() => fn());
  stateQueue = run.catch(() => {});
  return run;
}

function bountyConfig() {
  return config.bounty || {};
}

// The owner asked to be pinged personally when a bounty is claimed
// (ruling 2026-11-24): he is added to the proof thread and mentioned
// in its first message, and mentioned again when the proof check
// posts. His user ID lives in the FAILSAFE_PING_USER_ID env var,
// never in code or config (same pattern as recruit.js).
function claimPingUserId() {
  return process.env.FAILSAFE_PING_USER_ID || null;
}

// Dec 16, 2026 (full audit finding 3): the Inquisitor role is pinged
// alongside the owner on a claim and on the proof check, and every
// staff-role holder is added to the proof thread at creation - a
// claim only the owner could see could sit unseen for a month while
// he is away. Set bounty.claimPingRoleId in config (Inquisitor).
function claimPingRoleId() {
  return bountyConfig().claimPingRoleId || null;
}

// =====================================================================
// CLAIMS ON THE CONVERSATIONS ENGINE (Dec 26, 2026). A claim opened
// on the engine carries via: 'engine', its own claim key (the button
// ids carry the key), and a threadId pointing at the member's one
// conversation thread. A claim opened before the switch has no via
// and no threadId: its key IS its proof thread's id. Every handler
// below resolves a claim by its key and reads the thread through
// claimThreadId, so the old road and the new one share the grant,
// reject and check machinery.
// =====================================================================
const conversations = () => require('../conversations/conversations');
const modmail = () => require('../conversations/modmail');

function claimThreadId(key, claim) {
  return (claim && claim.threadId) || key;
}
function isEngineClaim(claim) {
  return !!claim && claim.via === 'engine';
}
function newClaimKey(threadId, bountyId) {
  return `e${threadId}x${bountyId}x${Date.now().toString(36)}`;
}

// The claim ping, one shape for both roads: the owner named with
// "New bounty claim." and the Inquisitor role beside him (rulings
// 2026-11-24 and Dec 16, 2026), carried in allowedMentions or
// Discord renders the mentions without notifying anyone. On the
// engine road this payload is the conversation's opening ping
// (passed to openConversation as its override, so no staff-role
// ping fires beside it); a claim joining a standing conversation
// posts the same payload itself.
// A claim by the test account pings NOBODY (owner ruling, Dec 26,
// 2026, after a test claim pinged the owner and the Inquisitor for
// real): the exclusion is the conversation engine's one door, the
// same door the modmail paths read, and a canary claim builds no
// ping payload at all - the claim itself still opens and stands.
function claimPingPayload(claimerId) {
  if (claimerId && conversations().isTestAccount(claimerId)) return null;
  const pingUserId = claimPingUserId();
  const pingRoleId = claimPingRoleId();
  const parts = [];
  if (pingUserId) parts.push(`<@${pingUserId}> New bounty claim.`);
  if (pingRoleId) parts.push(`<@&${pingRoleId}>`);
  if (!parts.length) return null;
  return {
    content: parts.join(' '),
    allowedMentions: {
      users: pingUserId ? [pingUserId] : [],
      roles: pingRoleId ? [pingRoleId] : [],
    },
  };
}

// The member's opening DM for a claim: the contract named and the
// proof it needs, in the proof thread's first post's words, with
// the Done-button sentence reworded for DMs (a DM has no buttons;
// the check runs when the screenshot lands). Sent as a staff
// message through the modmail lane's own DM card builder, so a
// claim's words look like every other staff word in the member's
// DMs.
function claimDmText(bounty) {
  const pl = proofLine(bounty.proof);
  return (
    `You are claiming **${bounty.target}**.\n` +
    `Send your screenshot here. The drop has to be from after the contract was posted.` +
    (pl ? `\n${pl.replace(/\*\*/g, '')}` : '') +
    `\nThe bot checks the clan feeds for the drop when your screenshot lands. Staff cross-check and make the final call.`
  );
}

async function dmClaimer(client, claimerId, text) {
  try {
    const user = await client.users.fetch(claimerId);
    await user.send({
      ...modmail().buildStaffDmPayload({ text }),
      allowedMentions: { parse: [] },
    });
    return true;
  } catch (err) {
    console.error('[bounty] claim DM failed:', err.message);
    return false;
  }
}

function checkWord(status) {
  return status === 'proven'
    ? 'the bot believes the proof is good'
    : status === 'not'
      ? 'not found'
      : 'could not confirm';
}

// The claim card: the staff side of every claim riding one
// conversation. One standing post per thread (its message id rides
// on the bounty state as claimCards[threadId]), listing each open
// claim with its contract, lane, proof and last check, and one
// button row per claim. The buttons carry the claim KEY, never the
// thread id: several claims can ride one thread, and each claim's
// buttons work its own claim.
function claimCardPayload(state, threadId) {
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent('## ⛧ Bounty Claims ⛧'));
  const entries = Object.entries(state.claims || {}).filter(
    ([k, c]) => c.status === 'pending' && claimThreadId(k, c) === String(threadId)
  );
  if (!entries.length) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent('No open claims on this conversation.'));
    return { flags: MessageFlags.IsComponentsV2, embeds: [], components: [container], allowedMentions: { parse: [] } };
  }
  const rows = [];
  for (const [key, claim] of entries) {
    const bounty = state.bounties[claim.bountyId];
    if (!bounty) continue;
    const pl = proofLine(bounty.proof);
    const check = claim.lastCheck
      ? `\nLast check: ${checkWord(claim.lastCheck.status)}.`
      : '\nNo proof checked yet.';
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `**${bounty.target}** (${bountyLane(bounty)} lane)\nClaimed by <@${claim.claimerId}>` +
      (pl ? `\n${pl.replace(/\*\*/g, '')}` : '') + check
    ));
    // Five rows is Discord's cap on one post. Two lanes run at
    // once and a member holds at most one pending claim per
    // contract, so real conversations stay well under it; a claim
    // past the cap still stands in the list above, worked from
    // the board side until an earlier claim settles.
    if (rows.length < 5) {
      rows.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`bounty:done:${key}`).setLabel('Check Proof').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`bounty:grant:${key}`).setLabel('Grant Winnings').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`bounty:reject:${key}`).setLabel('Reject').setStyle(ButtonStyle.Danger)
      ));
    }
  }
  if (rows.length) {
    container.addSeparatorComponents(new SeparatorBuilder());
    container.addActionRowComponents(...rows);
  }
  const payload = { flags: MessageFlags.IsComponentsV2, embeds: [], components: [container], allowedMentions: { parse: [] } };
  // The layout store ("Bounty — Claim First Post") styles the card
  // when it carries one claim (the template's words name one); the
  // button rows are live (per-claim keys), so they are the built
  // rows. The card is edited in place as claims settle.
  if (entries.length !== 1) return payload;
  const [[, claim]] = entries;
  const bounty = state.bounties[claim.bountyId];
  if (!bounty) return payload;
  return layouts.applyLayout('Bounty — Claim First Post', payload, {
    slots: claimSlots({ bounty, claimerId: claim.claimerId, pingUserId: claimPingUserId(), pingRoleId: claimPingRoleId(), threadId }),
    liveRows: ['bounty:done:', 'bounty:grant:', 'bounty:reject:', 'bounty:lock:'],
    editsInPlace: true,
  });
}

// Post the claim card into the thread, or edit the standing one.
// Runs against the caller's in-flight state: the card's message id
// is written onto state.claimCards and the caller's save carries
// it. Best-effort throughout: a card that fails to post never
// costs the claim it describes.
async function postOrEditClaimCard(client, state, threadId) {
  try {
    const thread = await client.channels.fetch(threadId).catch(() => null);
    if (!thread || typeof thread.isThread !== 'function' || !thread.isThread()) return;
    const payload = claimCardPayload(state, threadId);
    state.claimCards = state.claimCards || {};
    const known = state.claimCards[String(threadId)];
    if (known) {
      const msg = await thread.messages.fetch(known).catch(() => null);
      if (msg) {
        await msg.edit(payload).catch(() => {});
        return;
      }
    }
    const sent = await thread.send(payload).catch(() => null);
    if (sent) state.claimCards[String(threadId)] = sent.id;
  } catch (err) {
    console.error('[bounty] claim card sync failed:', err.message);
  }
}

// The card sync for callers outside a state mutation: its own
// load-mutate-save cycle through the one queue.
async function syncClaimCard(client, threadId) {
  await mutateBounty(async () => {
    const state = loadState();
    await postOrEditClaimCard(client, state, threadId);
    saveState(state);
  });
}

// The title role for a lane. PvM falls back to the legacy bounty role
// config (the original champion role, renamed Reaper of Chaos).
function laneRole(guild, lane) {
  const cfg = bountyConfig();
  const laneCfg = (cfg.laneRoles && cfg.laneRoles[lane]) || {};
  if (lane === 'Skilling') {
    return getRoleById(guild, laneCfg.id, laneCfg.name || LANE_TITLES.Skilling);
  }
  return getRoleById(guild, laneCfg.id || cfg.roleId, laneCfg.name || LANE_TITLES.PvM);
}

function isMember(member) {
  return member.roles.cache.some((r) => GUILD_MEMBER_ROLES.includes(r.id));
}

function bountyLane(bounty) {
  return bounty.lane === 'Skilling' ? 'Skilling' : 'PvM';
}

function bountyCap(bounty) {
  const cap = parseInt(bounty.winners, 10);
  return Number.isFinite(cap) && cap > 1 ? cap : 1;
}

function proofLine(proof) {
  if (!proof || !proof.type) return null;
  const label = { drop: 'Drop', kc: 'KC', xp: 'XP', clog: 'Collection log' }[proof.type] || proof.type;
  const amount = proof.amount ? ` x${proof.amount}` : '';
  return `**Proof:** ${label}: ${proof.target}${amount} (the drop must land after the post date)`;
}


const CARD_API = process.env.CARD_API_URL || 'https://oathforsaken.cc/api/cards';
const thumbCache = new Map();

async function thumbB64(url) {
  if (thumbCache.has(url)) return thumbCache.get(url);
  let out = null;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    const res = await fetch(url, {
      headers: { 'User-Agent': 'OathForsaken-Bot/1.0 (https://oathforsaken.cc)' },
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (res.ok) out = Buffer.from(await res.arrayBuffer()).toString('base64');
  } catch {
    out = null;
  }
  thumbCache.set(url, out);
  return out;
}

function posterProofText(proof) {
  if (!proof || !proof.type) return null;
  const label = { drop: 'Drop', kc: 'KC', xp: 'XP', clog: 'Collection log' }[proof.type] || proof.type;
  const amount = proof.amount ? ` x${proof.amount}` : '';
  return `Proof: ${label}: ${proof.target}${amount}, must land after the post date.`;
}

// Card calls share one keep-alive agent: the card service is a
// same-machine hop, and a fresh connection setup per card was pure
// overhead on every command. If undici is ever unavailable the
// fetch simply runs without a dispatcher, as it did before.
let _cardAgent = null;
try {
  const { Agent } = require('undici');
  _cardAgent = new Agent({ keepAliveTimeout: 30000, keepAliveMaxTimeout: 60000 });
} catch { _cardAgent = null; }
const _cardDispatcher = _cardAgent ? { dispatcher: _cardAgent } : {};

// Wanted-poster render from the card service. Null on any failure;
// callers fall back to the board post's words as container text so
// posting never breaks.
// The poster's set pictures for a bounty, as image URLs: a set
// contract (one that pays on any of a set) shows its whole set on
// the poster, not one member of it (the owner's ruling, Dec 28,
// 2026). The set rides on the record when the contract was posted
// after sets existed; an older record picks the set up from the
// pool entry it came from. Null when the contract has no set, and
// the poster falls back to the record's single image.
function posterSetImages(bounty) {
  let set = Array.isArray(bounty.set) && bounty.set.length ? bounty.set : null;
  if (!set && bounty.poolId != null) {
    const entry = loadPool().find((c) => c.id === bounty.poolId);
    if (entry && Array.isArray(entry.set) && entry.set.length) set = entry.set;
  }
  if (!set) return null;
  const urls = set.map((s) => s && s.image).filter(Boolean);
  return urls.length ? urls : null;
}

async function fetchPoster(bounty, hunters, statusText) {
  try {
    const lane = bountyLane(bounty);
    const setUrls = posterSetImages(bounty);
    const setImages = setUrls
      ? (await Promise.all(setUrls.map((u) => thumbB64(u)))).filter(Boolean)
      : null;
    const daysLeft = bounty.expiresAt
      ? Math.max(0, Math.ceil((bounty.expiresAt - Date.now()) / DAY_MS))
      : bounty.days;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    const res = await fetch(CARD_API + '/bounty', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'OathForsaken-Bot/1.0 (https://oathforsaken.cc)' },
      body: JSON.stringify({
        target: bounty.target,
        location: bounty.location,
        tier: bounty.threat,
        hunterWord: bounty.pet ? 'pet hunter' : (lane === 'Skilling' ? 'skiller' : 'hunter'),
        postedText: bounty.createdAt
          ? new Date(bounty.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
          : null,
        lane,
        rewardTitle: LANE_TITLES[lane],
        daysLeft,
        proofText: posterProofText(bounty.proof),
        hunters,
        bottomLine: { text: 'First back with the drop takes the title.', kind: 'voice' },
        statusText: statusText || null,
        image: setImages && setImages.length ? null : (bounty.image ? await thumbB64(bounty.image) : null),
        images: setImages && setImages.length ? setImages : null,
      }),
      signal: ctrl.signal,
      ..._cardDispatcher,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    return Buffer.from(await res.arrayBuffer());
  } catch {
    return null;
  }
}

const HOUSE_RED = 0xA31621; // the card-style frame red (Surface 1)

// The board post's words, one source for the post and every
// re-render: the rule line, the contract line, the blurb, the
// Reward line, and the Closes line, exactly as the post has always
// carried them. The notify-role ping line rides apart (below).
// The set line a set contract's board post carries under its
// closes line, naming the set it pays on. It rides on the record
// when the contract was posted after set lines existed; an older
// record picks it up from the pool entry it came from.
function bountySetLine(bounty) {
  if (bounty.setLine) return bounty.setLine;
  if (bounty.poolId != null) {
    const entry = loadPool().find((c) => c.id === bounty.poolId);
    if (entry && entry.setLine) return entry.setLine;
  }
  return null;
}

function boardLines(bounty, rewardRoleId) {
  const lane = bountyLane(bounty);
  const lines = [
    '━━━━━━ ⛧ ━━━━━━',
    `⛧ **A new contract: ${bounty.target}** ⛧`,
    bounty.blurb ||
      `The drop has to be earned after the contract posts. First ${bounty.pet ? 'pet hunter' : lane === 'Skilling' ? 'skiller' : 'hunter'} back with the drop takes the title.`,
    rewardRoleId ? `Reward: <@&${rewardRoleId}>` : `Reward: ${LANE_TITLES[lane]}`,
    `⏳ Closes <t:${Math.floor(bountyExpiresAt(bounty) / 1000)}:R>`,
  ];
  const setLine = bountySetLine(bounty);
  if (setLine) lines.push(setLine);
  return lines.join('\n');
}

function boardButtons(bountyId, wikiUrl) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`bounty:claim:${bountyId}`)
      .setLabel('Submit Proof')
      .setStyle(ButtonStyle.Danger)
      .setEmoji({ id: config.bounty?.claimEmojiId, name: 'zamoraksymbol' }),
    new ButtonBuilder().setLabel('Wiki Link').setStyle(ButtonStyle.Link).setURL(wikiUrl).setEmoji('📖')
  );
}

// The board post in Discord's new card style (Surface 14): one
// house-red container carrying the Components V2 flag, no embeds,
// and never a content field beside the flag. The notify-role ping
// line stands as the frame's first text with its mention carried by
// allowedMentions (the Surface 12 shape). Under it stand the post's
// words, then the drawn poster in the gallery slot when the card
// service answers; when it does not, the same words stand as text
// and the status line (retire, last call, close, expiry) stands as
// a small line at the foot, where the legacy embed's footer carried
// it. The buttons stand inside the frame under a divider; a close
// carries no buttons. embeds: [] rides on every payload so an edit
// clears a classic post's standing embeds (Discord rejects the flag
// beside them, 50035, proven live at Surface 13).
function boardPayload(bounty, { bountyId, png = null, statusText = null, close = false, rewardRoleId = null, suppressPing = false } = {}) {
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  const notifyRoleId = bountyConfig().notifyRoleId;
  if (notifyRoleId) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`<@&${notifyRoleId}>`));
  }
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(boardLines(bounty, rewardRoleId)));
  if (png) {
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(
      new MediaGalleryItemBuilder().setURL('attachment://bounty-poster.png').setDescription(`Bounty: ${bounty.target}`)
    ));
  } else if (statusText) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${statusText}`));
  }
  if (!close) {
    container.addSeparatorComponents(new SeparatorBuilder());
    container.addActionRowComponents(boardButtons(bountyId, bounty.wiki));
  }
  const payload = {
    flags: MessageFlags.IsComponentsV2,
    embeds: [],
    components: [container],
    // suppressPing keeps the ping line's words but sends no ping:
    // the one-time conversion repost uses it, because the contract's
    // ping already fired when the post first went up.
    allowedMentions: notifyRoleId && !suppressPing ? { roles: [notifyRoleId] } : { parse: [] },
  };
  if (png) {
    payload.files = [new AttachmentBuilder(png, { name: 'bounty-poster.png' })];
  } else {
    payload.files = [];
    payload.attachments = [];
  }
  // The layout store ("Bounty — Board Post") styles the live form;
  // a closed post (no buttons) stays built-in. The post is edited in
  // place (re-stamps, refreshes), so the style is pinned.
  if (close) return payload;
  const slots = {
    'Bounty target': String(bounty.target),
    'Bounty blurb': boardLines(bounty, rewardRoleId).split('\n')[2],
    Date: Math.floor(bountyExpiresAt(bounty) / 1000),
    'Bounty ID': String(bountyId),
  };
  // The template names the two roles apart: [Role ID] is the ping
  // role (the ping line and the post's mention list), [Reward role
  // ID] is the reward line's role.
  if (notifyRoleId) slots['Role ID'] = String(notifyRoleId);
  if (rewardRoleId) slots['Reward role ID'] = String(rewardRoleId);
  if (png) slots.Picture = `Bounty: ${bounty.target}`;
  if (config.bounty?.claimEmojiId) slots['Emoji ID'] = String(config.bounty.claimEmojiId);
  if (bounty.wiki) slots['Wiki URL'] = String(bounty.wiki);
  return layouts.applyLayout('Bounty — Board Post', payload, { slots, editsInPlace: true });
}

// Re-render a board post in the new style. The poster carries the
// status line drawn when the card service answers. When it does
// not: a plain refresh leaves the standing post alone (returns
// false, the poster stays), while a status change (a stamp or a
// close) still lands as the text form, so no board post is ever
// stamped through a legacy embed again.
async function boardPosterEdit(msg, bounty, state, { statusText = null, textStatus = null, close = false } = {}) {
  const hunters = Object.values(state.claims || {}).filter(
    (c) => c.bountyId === msg.id && c.status === 'pending'
  ).length;
  const png = await fetchPoster(bounty, hunters, statusText);
  if (!png && !statusText && !close) return false;
  const role = msg.guild ? laneRole(msg.guild, bountyLane(bounty)) : null;
  await msg.edit(boardPayload(bounty, {
    bountyId: msg.id,
    png,
    statusText: textStatus || statusText,
    close,
    rewardRoleId: role ? role.id : null,
  }));
  return true;
}

async function refreshBoard(client, bountyId, state, opts = {}) {
  const bounty = state.bounties[bountyId];
  if (!bounty) return false;
  try {
    const chan = await client.channels.fetch(bounty.channelId).catch(() => null);
    if (!chan || !chan.isTextBased()) return false;
    const msg = await chan.messages.fetch(bountyId).catch(() => null);
    if (!msg) return false;
    return await boardPosterEdit(msg, bounty, state, opts);
  } catch (err) {
    console.warn('Bounty board refresh failed:', err.message);
    return false;
  }
}

function reviewButtons(threadId) {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`bounty:done:${threadId}`)
        .setLabel('Done - Check My Proof')
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`bounty:grant:${threadId}`)
        .setLabel('Grant Winnings')
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId(`bounty:reject:${threadId}`)
        .setLabel('Reject')
        .setStyle(ButtonStyle.Danger),
      new ButtonBuilder()
        .setCustomId(`bounty:lock:${threadId}`)
        .setLabel('Lock & Archive Thread')
        .setStyle(ButtonStyle.Secondary)
    ),
  ];
}

// The proof thread's first post in the new card style (Surface
// 14): the ping line stands as the frame's first text (the Surface
// 12 shape — the owner's "New bounty claim." line and the
// Inquisitor role, config.bounty.claimPingRoleId, exactly the pings
// the plain post carried, moved to the front of the frame), the
// claim words under it word for word, a divider, then the four
// review buttons inside the frame. Mentions ride through
// allowedMentions, never a content field beside the flag.
// OLD ROAD (Dec 26, 2026): claims opened before the engine switch
// carry this post at the head of their proof threads and its
// buttons still work those claims. New claims open on the engine
// and never build it; the builder stays for the standing threads
// and their tests.
function claimThreadPayload({ bounty, claimerId, pingUserId, pingRoleId, threadId }) {
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  const pings = [];
  if (pingUserId) pings.push(`<@${pingUserId}> New bounty claim.`);
  if (pingRoleId) pings.push(`<@&${pingRoleId}>`);
  if (pings.length) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(pings.join(' ')));
  }
  const pl = proofLine(bounty.proof);
  const body =
    `<@${claimerId}> is submitting proof for **${bounty.target}**.\n` +
    `Post your screenshot here. The drop has to be from after the contract was posted.` +
    (pl ? `\n${pl.replace(/\*\*/g, '')}` : '') +
    `\nPress Done - Check My Proof and the bot checks the clan feeds for the drop. Staff cross-check and make the final call.`;
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(body));
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(...reviewButtons(threadId));
  const payload = {
    flags: MessageFlags.IsComponentsV2,
    embeds: [],
    components: [container],
    allowedMentions: {
      users: pingUserId ? [claimerId, pingUserId] : [claimerId],
      roles: pingRoleId ? [pingRoleId] : [],
    },
  };
  return layouts.applyLayout('Bounty — Claim First Post', payload, {
    slots: claimSlots({ bounty, claimerId, pingUserId, pingRoleId, threadId }),
  });
}

// Slot values for "Bounty — Claim First Post": the values the
// claim's own frame carries. [Member mention] is the claimer (the
// body); the ping line's first mention is the owner, [Owner mention].
function claimSlots({ bounty, claimerId, pingUserId = null, pingRoleId = null, threadId }) {
  const slots = {
    'Member mention': `<@${claimerId}>`,
    'Member ID': String(claimerId),
    'Bounty target': String(bounty.target),
    'Thread ID': String(threadId),
  };
  if (pingUserId) slots['Owner mention'] = `<@${pingUserId}>`;
  if (pingRoleId) {
    slots['Role mention'] = `<@&${pingRoleId}>`;
    slots['Role ID'] = String(pingRoleId);
  }
  if (bounty.proof && bounty.proof.type) {
    slots['Proof type'] = { drop: 'Drop', kc: 'KC', xp: 'XP', clog: 'Collection log' }[bounty.proof.type] || bounty.proof.type;
    slots['Proof target'] = `${bounty.proof.target}${bounty.proof.amount ? ` x${bounty.proof.amount}` : ''}`;
  }
  return slots;
}

function findContract(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return null;
  const pool = loadPool();
  return (
    pool.find((c) => c.name.toLowerCase() === q) ||
    pool.find((c) => c.name.toLowerCase().startsWith(q)) ||
    pool.find((c) => c.name.toLowerCase().includes(q)) ||
    null
  );
}

// "Next" for a lane: a random draw from the lane's contracts that have
// never been posted. Once the whole lane has run, the draw covers the
// lane again but leaves out the most recently posted contract, so the
// same contract never runs twice in a row.
function nextContract(lane, state) {
  const posted = state.poolPosted || {};
  const inLane = loadPool().filter((c) => (c.lane === 'Skilling' ? 'Skilling' : 'PvM') === lane);
  if (!inLane.length) return null;
  const fresh = inLane.filter((c) => !posted[c.name]);
  if (fresh.length) return fresh[Math.floor(Math.random() * fresh.length)];
  let latest = inLane[0];
  for (const c of inLane) {
    if ((posted[c.name] || 0) > (posted[latest.name] || 0)) latest = c;
  }
  const rest = inLane.filter((c) => c !== latest);
  const drawFrom = rest.length ? rest : inLane;
  return drawFrom[Math.floor(Math.random() * drawFrom.length)];
}

function bountyAutocompleteChoices(focused) {
  const q = String(focused || '').toLowerCase();
  const all = [
    { name: 'Next PvM contract', value: 'next:PvM' },
    { name: 'Next Skilling contract', value: 'next:Skilling' },
    ...loadPool().map((c) => ({ name: `${c.name} (${c.tier}, ${c.lane})`.slice(0, 100), value: c.name })),
  ];
  return all.filter((c) => !q || c.name.toLowerCase().includes(q) || c.value.toLowerCase().includes(q)).slice(0, 25);
}

// Post a contract from the pool to the bounty board. This was the
// /bounty post slash command until Dec 10, 2026, when the owner closed
// the slash door and moved posting into Staff Controls (the modal
// there collects the same inputs and calls this with plain params).
// interaction only needs the reply surface (reply/deferReply/
// editReply), client, guild and user - a modal submit qualifies.
async function postBountyContract(interaction, { query, daysOverride = null, proofType = null, proofTarget = null, proofAmount = null } = {}) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'Staff only.', ephemeral: true }).catch(() => {});
    return;
  }
  const channelId = bountyConfig().channelId;
  if (!channelId) {
    await interaction.reply({ content: 'Bounty board is not set up yet. Tell staff.', ephemeral: true }).catch(() => {});
    return;
  }
  const channel = await interaction.client.channels.fetch(channelId).catch(() => null);
  if (!channel) {
    await interaction.reply({ content: 'Could not find the bounty board channel.', ephemeral: true }).catch(() => {});
    return;
  }
  query = String(query || '').trim();
  proofTarget = proofTarget ? String(proofTarget).trim() : null;
  if ((proofType && !proofTarget) || (!proofType && proofTarget)) {
    await interaction
      .reply({ content: 'Proof needs both a type and a target, or neither.', ephemeral: true })
      .catch(() => {});
    return;
  }
  const proof = proofType ? { type: proofType, target: proofTarget, amount: proofAmount || null } : null;

  await interaction.deferReply({ ephemeral: true });

  return mutateBounty(async () => {
    const state = loadState();
    state.poolPosted = state.poolPosted || {};
    let contract = null;
    if (query.startsWith('next:')) {
      contract = nextContract(query.split(':')[1] === 'Skilling' ? 'Skilling' : 'PvM', state);
    } else {
      contract = findContract(query);
    }
    if (!contract) {
      await interaction.editReply({ content: `No pool contract matches "${query}".` }).catch(() => {});
      return;
    }
    const lane = contract.lane === 'Skilling' ? 'Skilling' : 'PvM';
    const role = laneRole(interaction.guild, lane);
    if (!role) {
      await interaction
        .editReply({ content: `The ${lane} title role (${LANE_TITLES[lane]}) is not set up yet.` })
        .catch(() => {});
      return;
    }
    const days = daysOverride || DAYS_BY_THREAT[contract.tier] || 14;
    const winners = contract.winners > 1 ? contract.winners : 1;

    // Retire the active bounty in this lane only; the other lane runs on.
    for (const [id, b] of Object.entries(state.bounties)) {
      if (b.active && bountyLane(b) === lane) {
        b.active = false;
        try {
          const oldMsg = await channel.messages.fetch(id);
          await boardPosterEdit(oldMsg, b, state, {
            statusText: 'Contract closed',
            textStatus: 'Contract closed.',
            close: true,
          }).catch(() => false);
        } catch (err) {
          console.warn('Bounty retire edit failed:', err.message);
        }
      }
    }

    const wikiUrl = `https://oldschool.runescape.wiki/w/${encodeURIComponent(contract.name.replace(/ /g, '_'))}`;
    const nowTs = Date.now();
    const record = {
      channelId: channel.id,
      target: contract.name,
      location: contract.content,
      threat: contract.tier,
      lane,
      winners,
      proof,
      poolId: contract.id,
      pet: contract.pet || false,
      blurb: contract.blurb || null,
      winLine: contract.winLine || null,
      days,
      wiki: wikiUrl,
      image: contract.thumbnail || null,
      set: contract.set || null,
      setLine: contract.setLine || null,
      active: true,
      winnerId: null,
      winnerIds: [],
      createdAt: nowTs,
      expiresAt: nowTs + days * DAY_MS,
      createdBy: interaction.user.id,
    };
    const poster = await fetchPoster(record, 0, null);
    let msg;
    try {
      msg = await channel.send(boardPayload(record, {
        bountyId: 'pending',
        png: poster,
        rewardRoleId: role.id,
      }));
    } catch (err) {
      console.error('Bounty post failed:', err.message);
      await interaction.editReply({ content: 'Could not post the bounty.' }).catch(() => {});
      return;
    }
    // Patch the claim button with the real bounty id now that we have it.
    await msg
      .edit(boardPayload(record, {
        bountyId: msg.id,
        png: poster,
        rewardRoleId: role.id,
      }))
      .catch((err) => console.warn('Bounty button patch failed:', err.message));

    state.bounties[msg.id] = record;
    state.poolPosted[contract.name] = Date.now();
    saveState(state);
    await interaction.editReply({ content: `Bounty posted (${lane}): ${contract.name}` }).catch(() => {});
  });
}

// The instant a bounty stops accepting claims: its stamped expiry,
// or the createdAt + days fallback the sweep uses. The sweep only
// runs every 6 hours, so the claim path checks this itself (a bounty
// could otherwise be claimed hours past its posted close).
function bountyExpiresAt(b) {
  return b.expiresAt || (b.createdAt || 0) + (b.days || 14) * DAY_MS;
}
function bountyExpired(b, now = Date.now()) {
  return !!b && bountyExpiresAt(b) <= now;
}

async function handleClaim(interaction, bountyId) {
  const state = loadState();
  const bounty = state.bounties[bountyId];
  if (!bounty || !bounty.active || bountyExpired(bounty)) {
    await interaction.reply({ content: 'This bounty is no longer active.', ephemeral: true }).catch(() => {});
    return;
  }
  if (!isMember(interaction.member)) {
    await interaction.reply({ content: 'Clan members only. Join the clan first.', ephemeral: true }).catch(() => {});
    return;
  }
  // One pending claim per member per bounty, and a past winner cannot
  // claim the same contract twice.
  const existing = Object.entries(state.claims).find(
    ([, c]) => c.bountyId === bountyId && c.claimerId === interaction.user.id && c.status === 'pending'
  );
  if (existing) {
    await interaction
      .reply({ content: 'You already have an open claim on this contract. Send your proof in your DMs with the bot.', ephemeral: true })
      .catch(() => {});
    return;
  }
  if ((bounty.winnerIds || []).includes(interaction.user.id)) {
    await interaction
      .reply({ content: 'You already won this contract. Let another hunter take a shot.', ephemeral: true })
      .catch(() => {});
    return;
  }

  // The checks above are a fast path only. The authoritative checks run
  // inside the queue on a fresh load: two fast taps both pass the early
  // pending check before either saves, so without this the second tap
  // would open a duplicate claim thread.
  return mutateBounty(async () => {
    const state = loadState();
    const bounty = state.bounties[bountyId];
    if (!bounty || !bounty.active || bountyExpired(bounty)) {
      await interaction.reply({ content: 'This bounty is no longer active.', ephemeral: true }).catch(() => {});
      return;
    }
    const dup = Object.values(state.claims).some(
      (c) => c.bountyId === bountyId && c.claimerId === interaction.user.id && c.status === 'pending'
    );
    if (dup) {
      await interaction
        .reply({ content: 'You already have an open claim on this contract. Send your proof in your DMs with the bot.', ephemeral: true })
        .catch(() => {});
      return;
    }
    if ((bounty.winnerIds || []).includes(interaction.user.id)) {
      await interaction
        .reply({ content: 'You already won this contract. Let another hunter take a shot.', ephemeral: true })
        .catch(() => {});
      return;
    }

    await interaction.deferReply({ ephemeral: true });
    if (!claimPingUserId()) {
      console.warn('[bounty] claim opened but FAILSAFE_PING_USER_ID is not set; the owner was not pinged');
    }
    // The claim rides the conversations engine (Dec 26, 2026): it
    // opens the member's one conversation under the Modmail
    // channel, or joins the one they already have open, and the
    // member's side is their DMs with the bot. The claim ping
    // (owner plus Inquisitor, nobody else) rides as the
    // conversation's opening ping when the open is fresh; a claim
    // joining a standing conversation posts the same line itself
    // below. The engine sends no generic opening DM on this door:
    // the claim DM further down names the contract and its proof.
    const pingPayload = claimPingPayload(interaction.user.id);
    const res = await conversations().openConversation(interaction.client, interaction.user, {
      door: 'bounty',
      kind: 'bounty',
      openedBy: 'user',
      guild: interaction.guild,
      openingPing: pingPayload || { content: '', allowedMentions: { parse: [] } },
    });
    let thread = res.thread || null;
    if (!thread && res.existing) {
      // The member's open conversation stands on an old system
      // (its own close path keeps it): the claim joins that thread,
      // so the member still has exactly one conversation. The
      // automatic picture check cannot run there (the old lane
      // relays those DMs); staff run Check Proof on the card.
      thread = await interaction.client.channels.fetch(res.existing.threadId).catch(() => null);
    }
    if (!thread) {
      await interaction.editReply({ content: 'Could not open your claim. Tell staff.' }).catch(() => {});
      return;
    }
    const key = newClaimKey(thread.id, bountyId);
    const claim = {
      bountyId,
      claimerId: interaction.user.id,
      status: 'pending',
      createdAt: Date.now(),
      threadId: String(thread.id),
      via: 'engine',
    };
    state.claims[key] = claim;
    if (!res.fresh && pingPayload) {
      await thread.send(pingPayload).catch(() => {});
    }
    await postOrEditClaimCard(interaction.client, state, thread.id);
    saveState(state);
    const dmOk = await dmClaimer(interaction.client, interaction.user.id, claimDmText(bounty));
    if (!dmOk) {
      await thread
        .send({ content: modmail().TEXT.dmNotDelivered, allowedMentions: { parse: [] } })
        .catch(() => {});
    }
    await refreshBoard(interaction.client, bountyId, state, {}).catch(() => {});
    await interaction.editReply({
      content: dmOk
        ? 'Claim opened. Check your DMs with the bot: send your proof screenshot there.'
        : 'Claim opened, but the bot could not DM you. Open your DMs for this server and tell staff.',
    }).catch(() => {});
  });
}

// Grant asks first (ruling 2026-11-21): one tap used to move the title,
// write the winners log, and close the contract with no check. The
// button's id carries the claim KEY (an old claim's key is its proof
// thread's id, so the standing buttons on old threads still land here).
async function handleGrantAsk(interaction, key) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'Staff only.', ephemeral: true }).catch(() => {});
    return;
  }
  const state = loadState();
  const claim = state.claims[key];
  if (!claim || claim.status !== 'pending') {
    await interaction.reply({ content: 'Nothing to grant here.', ephemeral: true }).catch(() => {});
    return;
  }
  const bounty = state.bounties[claim.bountyId];
  if (!bounty || !bounty.active) {
    await interaction.reply({ content: 'This bounty is no longer active.', ephemeral: true }).catch(() => {});
    return;
  }
  const winners = (bounty.winnerIds || (bounty.winnerId ? [bounty.winnerId] : [])).length;
  const firstWinner = winners === 0;
  const closes = winners + 1 >= bountyCap(bounty);
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`bounty:grantconfirm:${key}`)
      .setLabel('Yes, Grant It')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`bounty:grantcancel:${key}`)
      .setLabel('Cancel')
      .setStyle(ButtonStyle.Secondary)
  );
  await interaction.reply({
    content:
      `Grant **${bounty.target}** to <@${claim.claimerId}>?` +
      (firstWinner ? ' They take the title.' : '') +
      (closes ? ' This fills the last winner slot and closes the contract.' : '') +
      ' The win is written to the winners log. This cannot be undone.',
    components: [row],
    ephemeral: true,
    allowedMentions: { parse: [] },
  }).catch(() => {});
}

async function handleGrantCancel(interaction) {
  await interaction.update({ content: 'Cancelled.', components: [] }).catch(() => {});
}

async function handleGrantConfirm(interaction, key) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'Staff only.', ephemeral: true }).catch(() => {});
    return;
  }
  // Defer the confirm prompt; handleGrant's replies then land as edits
  // to it (see the deferred guards inside handleGrant).
  await interaction.deferUpdate().catch(() => {});
  return handleGrant(interaction, key);
}

// Ephemeral answer that works whether or not the interaction was
// already deferred by the grant confirm step.
async function sayEphemeral(interaction, content) {
  if (interaction.deferred || interaction.replied) {
    await interaction.editReply({ content }).catch(() => {});
  } else {
    await interaction.reply({ content, ephemeral: true }).catch(() => {});
  }
}

async function handleGrant(interaction, key) {
  if (!isStaff(interaction)) {
    await sayEphemeral(interaction, 'Staff only.');
    return;
  }
  // Claim cards on other conversations whose claims this grant
  // settles (superseded by a contract closing) are re-synced after
  // the mutation saves.
  const syncThreads = new Set();
  await mutateBounty(async () => {
    const state = loadState();
    const claim = state.claims[key];
    if (!claim || claim.status !== 'pending') {
      await sayEphemeral(interaction, 'Nothing to grant here.');
      return;
    }
    const threadId = claimThreadId(key, claim);
    const bounty = state.bounties[claim.bountyId];
    if (!bounty || !bounty.active) {
      await sayEphemeral(interaction, 'This bounty is no longer active.');
      return;
    }
    const guild = interaction.guild;
    const lane = bountyLane(bounty);
    const role = laneRole(guild, lane);
    if (!role) {
      await sayEphemeral(interaction, `${lane} title role is not set up.`);
      return;
    }
    if (!interaction.deferred && !interaction.replied) {
      await interaction.deferReply({ ephemeral: true });
    }

    const winner = await guild.members.fetch(claim.claimerId).catch(() => null);
    if (!winner) {
      await interaction.editReply({ content: 'Winner is no longer in the server.' }).catch(() => {});
      return;
    }

    bounty.winnerIds = bounty.winnerIds || (bounty.winnerId ? [bounty.winnerId] : []);
    const isFirstWinner = bounty.winnerIds.length === 0;
    const cap = bountyCap(bounty);

    // No step of a grant fails in silence (Dec 27, 2026, the owner's
    // "Fix it" on the stamp weakness the engine read-back named).
    // A step that does not land writes a log line and a Bot Health
    // entry that pings nobody, and the grant's closing word to staff
    // names what did not land instead of reading as a clean grant.
    // The stamp step failed this way on the build night's proofs:
    // its catch swallowed the error whole, so an interrupted stamp
    // left no trace and the grant read complete when it was not.
    const stepFailures = [];
    const noteStepFailure = async (step, alertKey, err) => {
      if (!stepFailures.includes(step)) stepFailures.push(step);
      const detail = err && err.message ? err.message : 'the step did not land';
      console.error(`Bounty grant: ${step} failed for "${bounty.target}":`, detail);
      await require('../bot-health')
        .alertHealth(
          interaction.client,
          alertKey,
          `Bounty grant: ${step} failed for **${bounty.target}** (winner <@${claim.claimerId}>). The grant itself stands; this step did not land and needs a hand. (${detail})`
        )
        .catch(() => {});
    };

    // The title changes hands on the first winner only. Later winners
    // inside the cap count as winners but do not strip the title.
    let retained = false;
    if (isFirstWinner) {
      retained = winner.roles.cache.has(role.id);
      if (!retained) {
        try {
          await winner.roles.add(role);
        } catch (err) {
          console.error('Bounty grant failed:', err.message);
          await interaction.editReply({ content: 'Could not grant the role. Check my permissions.' }).catch(() => {});
          return;
        }
      }
      const prevHolders = [...role.members.values()].filter((m) => m.id !== claim.claimerId);
      for (const m of prevHolders) {
        await m.roles
          .remove(role)
          .catch((err) => noteStepFailure('the title strip', `bounty-grant-strip:${claim.bountyId}`, err));
      }
    }

    claim.status = 'granted';
    claim.titleHolder = isFirstWinner;
    // Winners log for the website hall: one record per grant, in order.
    try {
      const winnersFile = path.join(__dirname, '..', '..', 'data', 'bounty-winners.json');
      // B20 policy (Dec 16, 2026): a corrupt winners log is moved
      // aside and Bot Health told, never silently read as empty and
      // overwritten with just the new entry.
      const log = loadJsonSafe(winnersFile, () => [], (v) => Array.isArray(v));
      log.push({
        target: bounty.target,
        lane,
        tier: bounty.threat || null,
        winnerId: winner.id,
        winnerName: winner.displayName,
        rsn: resolveRsn(winner.id) || null,
        titleHolder: isFirstWinner,
        poster: claim.bountyId || null,
        proof: bounty.proof ? `${bounty.proof.type}: ${bounty.proof.target}` : 'screenshot',
        at: Date.now(),
      });
      atomicWrite(winnersFile, log);
    } catch (err) {
      await noteStepFailure('the winners log entry', `bounty-grant-winners-log:${claim.bountyId}`, err);
    }
    bounty.winnerIds.push(claim.claimerId);
    if (!bounty.winnerId) bounty.winnerId = claim.claimerId;
    const winnersNow = bounty.winnerIds.length;
    const closesContract = winnersNow >= cap;

    if (closesContract) {
      bounty.active = false;
      for (const [k, c] of Object.entries(state.claims)) {
        if (c !== claim && c.bountyId === claim.bountyId && c.status === 'pending') {
          c.status = 'superseded';
          if (isEngineClaim(c)) syncThreads.add(claimThreadId(k, c));
        }
      }
      try {
        const chan = await guild.channels.fetch(bounty.channelId).catch(() => null);
        const msg = chan ? await chan.messages.fetch(claim.bountyId).catch(() => null) : null;
        if (!msg) {
          // The board post could not be fetched, so its closed,
          // stamped form never lands: on record, never silent.
          await noteStepFailure(
            'the board stamp',
            `bounty-grant-stamp:${claim.bountyId}`,
            new Error('the board post could not be fetched')
          );
        } else {
          const names = bounty.winnerIds.map((id) => `<@${id}>`).join(', ');
          const stamp = `Claimed by ${winner.displayName}${winnersNow > 1 ? ` and ${winnersNow - 1} more` : ''}`;
          let stampErr = null;
          const stamped = await boardPosterEdit(msg, bounty, state, {
            statusText: stamp,
            close: true,
          }).catch((err) => { stampErr = err; return false; });
          if (!stamped) {
            await noteStepFailure('the board stamp', `bounty-grant-stamp:${claim.bountyId}`, stampErr);
          }
          if (chan && chan.isTextBased()) {
            // The winners are named in the post; a test account
            // among them is named without a ping (Dec 26, 2026):
            // its mention stays in the words but out of
            // allowedMentions, so it notifies nobody.
            let winErr = null;
            await chan
              .send({
                content:
                  bounty.winLine
                    ? `🩸 ${bounty.winLine} ${names} ${winnersNow === 1 ? 'takes' : 'take'} the title. A new contract will be nailed to the board soon.`
                    : `🩸 Contract complete. **${bounty.target}** goes to ${names}. A new contract will be nailed to the board soon.`,
                allowedMentions: { users: bounty.winnerIds.map(String).filter((id) => !conversations().isTestAccount(id)) },
              })
              .catch((err) => { winErr = err; });
            if (winErr) {
              await noteStepFailure('the win line', `bounty-grant-win-line:${claim.bountyId}`, winErr);
            }
          }
        }
      } catch (err) {
        await noteStepFailure('the board stamp', `bounty-grant-stamp:${claim.bountyId}`, err);
      }
    }
    saveState(state);

    const thread = await guild.channels.fetch(threadId).catch(() => null);
    if (isEngineClaim(claim)) {
      // The member cannot see the conversation thread: the grant
      // word goes to their DMs as a staff message, in the thread
      // note's words turned to face them. The conversation itself
      // is NOT locked or archived, even when the contract closes:
      // it is the member's one conversation and may carry their
      // other claims. The claim card re-syncs below.
      let note;
      if (isFirstWinner) {
        note = retained
          ? `👑 Bounty Confirmed! You keep the title ${role.name}.`
          : `👑 Bounty Confirmed! You have been granted the title ${role.name}.`;
        if (!closesContract) note += ` The contract stays open: ${cap - winnersNow} winner slot${cap - winnersNow === 1 ? '' : 's'} left.`;
      } else {
        note = closesContract
          ? `👑 Bounty Confirmed! You take the final winner slot on this contract.`
          : `👑 Bounty Confirmed! You are a winner on this contract. ${cap - winnersNow} slot${cap - winnersNow === 1 ? '' : 's'} left. The title stays with the first winner.`;
      }
      const grantDmOk = await dmClaimer(interaction.client, claim.claimerId, note);
      if (!grantDmOk) {
        await noteStepFailure(
          'the grant DM',
          `bounty-grant-dm:${claim.claimerId}`,
          new Error('the DM did not deliver; the member may have DMs closed')
        );
      }
      syncThreads.add(threadId);
    } else if (thread && thread.isThread()) {
      let note;
      if (isFirstWinner) {
        note = retained
          ? `👑 Bounty Confirmed! <@${winner.id}> retains the title ${role.name}.`
          : `👑 Bounty Confirmed! <@${winner.id}> has been granted the title ${role.name}.`;
        if (!closesContract) note += ` The contract stays open: ${cap - winnersNow} winner slot${cap - winnersNow === 1 ? '' : 's'} left.`;
      } else {
        note = closesContract
          ? `👑 Bounty Confirmed! <@${winner.id}> takes the final winner slot on this contract.`
          : `👑 Bounty Confirmed! <@${winner.id}> is a winner on this contract. ${cap - winnersNow} slot${cap - winnersNow === 1 ? '' : 's'} left. The title stays with the first winner.`;
      }
      // A test account's grant note names it without a ping
      // (Dec 26, 2026); a real winner's note pings as it always has.
      let noteErr = null;
      await thread
        .send(conversations().isTestAccount(winner.id) ? { content: note, allowedMentions: { parse: [] } } : note)
        .catch((err) => { noteErr = err; });
      if (noteErr) {
        await noteStepFailure('the thread note', `bounty-grant-note:${threadId}`, noteErr);
      }
      if (closesContract) {
        let closeErr = null;
        await thread.setLocked(true).catch((err) => { closeErr = closeErr || err; });
        await thread.setArchived(true).catch((err) => { closeErr = closeErr || err; });
        if (closeErr) {
          await noteStepFailure('the thread close', `bounty-grant-thread-close:${threadId}`, closeErr);
        }
      }
    }
    await interaction.editReply({
      content: stepFailures.length
        ? stepFailures.length === 1
          ? `Granted to ${winner.displayName}, but ${stepFailures[0]} did not land. The failure is on record in Bot Health.`
          : `Granted to ${winner.displayName}, but these steps did not land: ${stepFailures.join(', ')}. Each failure is on record in Bot Health.`
        : `Granted to ${winner.displayName}.`,
    }).catch(() => {});
  });
  for (const t of syncThreads) {
    await syncClaimCard(interaction.client, t).catch(() => {});
  }
}


// Flatten recent clan chat relay messages into text lines the proof
// checker can search. Pages back until it covers the time since the
// contract was posted, capped so a long contract stays cheap.
// ONLY the DropTracker relay account's posts count (Dec 16, 2026,
// security hunt B-2): #clan-chat also carries ordinary member posts,
// and the old code flattened every message in the channel, so a
// member typing their own name and the item name in the channel
// forged the bot's "proven" verdict. The CC counter in activity.js
// has always gated on this same author id.
async function fetchFeedLines(client, sinceMs) {
  const channelId = config.channels && config.channels.clanChat;
  if (!channelId) return [];
  const chan = await client.channels.fetch(channelId).catch(() => null);
  if (!chan || !chan.isTextBased()) return [];
  const relayId = config.droptrackerUserId || null;
  const lines = [];
  let before;
  for (let page = 0; page < 6; page += 1) {
    const batch = await chan.messages
      .fetch({ limit: 100, ...(before ? { before } : {}) })
      .catch(() => null);
    if (!batch || !batch.size) break;
    let oldest = Infinity;
    for (const m of batch.values()) {
      oldest = Math.min(oldest, m.createdTimestamp);
      if (!relayId || !m.author || m.author.id !== relayId) continue;
      const parts = [m.content || ''];
      for (const e of m.embeds || []) {
        if (e.title) parts.push(e.title);
        if (e.description) parts.push(e.description);
        if (e.author && e.author.name) parts.push(e.author.name);
        if (e.footer && e.footer.text) parts.push(e.footer.text);
        for (const f of e.fields || []) parts.push(`${f.name} ${f.value}`);
      }
      lines.push({ text: parts.filter(Boolean).join(' | '), at: m.createdTimestamp });
    }
    if (oldest <= sinceMs) break;
    before = batch.last().id;
  }
  return lines;
}

// The proof check itself, one copy for the Done button, the claim
// card's Check Proof button, and the automatic check that runs when
// a picture lands in a claim conversation. Returns the verdict's
// standing and its full text (header, evidence lines, and the
// staff-final-call line), the words every road posts word for word.
async function runProofCheck(client, claim, bounty) {
  const rsn = resolveRsn(claim.claimerId);
  const feedLines = await fetchFeedLines(client, bounty.createdAt);
  const result = await verifyProof({
    rsn,
    proof: bounty.proof,
    postedAt: bounty.createdAt,
    feedLines,
    dropsTrusted: dropsTrustedFor(claim.claimerId, rsn),
  }).catch((err) => {
    console.error('Bounty proof check failed:', err.message);
    return { status: 'unknown', lines: ['The drop check could not run. Post the screenshot again, or ask staff to check it.'] };
  });
  const header =
    result.status === 'proven'
      ? '✅ **Proof check: the bot believes this is good.**'
      : result.status === 'not'
        ? '❌ **Proof check: not found.**'
        : '⚠️ **Proof check: could not confirm.**';
  return {
    status: result.status,
    text: `${header}\n${result.lines.join('\n')}\nStaff cross-check and make the final call.`,
  };
}

// Stamp a check's standing onto its claim, so the claim card can
// show the last check without re-running it.
async function recordClaimCheck(key, status) {
  await mutateBounty(() => {
    const s = loadState();
    const c = s.claims[key];
    if (c && c.status === 'pending') {
      c.lastCheck = { status, at: Date.now() };
      saveState(s);
    }
  });
}

// The proof-check ping (rulings 2026-11-24 and Dec 16, 2026): the
// owner and the Inquisitor role are told in the claim's thread that
// a check has landed. A plain thread post: an interaction reply
// does not reliably notify. A test account's claim posts no check
// ping either (Dec 26, 2026): the verdict itself still posts.
async function postCheckPing(thread, bounty, claimerId) {
  if (claimerId && conversations().isTestAccount(claimerId)) return;
  const pingUserId = claimPingUserId();
  const pingRoleId = claimPingRoleId();
  if ((!pingUserId && !pingRoleId) || !thread) return;
  await thread
    .send({
      content: `${pingUserId ? `<@${pingUserId}> ` : ''}${pingRoleId ? `<@&${pingRoleId}> ` : ''}Proof check posted for **${bounty.target}**.`,
      allowedMentions: {
        users: pingUserId ? [pingUserId] : [],
        roles: pingRoleId ? [pingRoleId] : [],
      },
    })
    .catch(() => {});
}

// The Done button on an old proof thread, and the claim card's
// Check Proof button on an engine claim: run the proof checker and
// post the verdict as evidence. Staff still grant or reject. The
// roads differ in where the verdict stands: on the old road it is
// the presser's public reply in the proof thread, as it always was;
// on the engine road the member cannot see the thread, so the
// verdict stands in the thread as a post AND reaches the member as
// a DM line.
async function handleDone(interaction, key) {
  const state = loadState();
  const claim = state.claims[key];
  if (!claim || claim.status !== 'pending') {
    await interaction.reply({ content: 'Nothing to check here.', ephemeral: true }).catch(() => {});
    return;
  }
  if (interaction.user.id !== claim.claimerId && !isStaff(interaction)) {
    await interaction.reply({ content: 'Only the claimant or staff can run the check.', ephemeral: true }).catch(() => {});
    return;
  }
  const bounty = state.bounties[claim.bountyId];
  if (!bounty || !bounty.proof) {
    await interaction
      .reply({ content: 'This contract has no proof target. Post a screenshot and staff will judge it.', ephemeral: true })
      .catch(() => {});
    return;
  }
  const threadId = claimThreadId(key, claim);
  if (!isEngineClaim(claim)) {
    await interaction.deferReply();
    const { status, text } = await runProofCheck(interaction.client, claim, bounty);
    await recordClaimCheck(key, status);
    await interaction.editReply({ content: text }).catch(() => {});
    if (interaction.channel && interaction.channel.isThread()) {
      await postCheckPing(interaction.channel, bounty, claim.claimerId);
    }
    return;
  }
  await interaction.deferReply({ ephemeral: true });
  const { status, text } = await runProofCheck(interaction.client, claim, bounty);
  await recordClaimCheck(key, status);
  const thread = await interaction.guild.channels.fetch(threadId).catch(() => null);
  if (thread && thread.isThread()) {
    await thread.send({ content: `Proof check for **${bounty.target}**:\n${text}`, allowedMentions: { parse: [] } }).catch(() => {});
    await postCheckPing(thread, bounty, claim.claimerId);
  }
  await dmClaimer(interaction.client, claim.claimerId, text);
  await syncClaimCard(interaction.client, threadId).catch(() => {});
  await interaction.editReply({ content: `Proof check posted for **${bounty.target}**.` }).catch(() => {});
}

// The automatic check (Dec 26, 2026, settled line 2): a picture
// landing in a claim conversation runs the proof check on its own,
// no staff press. Called by the conversations engine after a
// member DM carrying attachments relays into the thread. Only
// engine claims with a proof target run: a contract with no target
// is judged by staff off the picture standing in the thread, and
// old-road claims never reach this door (their members post in
// proof threads, not DMs). The verdict stands in the thread as
// evidence and reaches the member as a DM line; no extra ping
// fires, the claim ping at the open already named the staff who
// follow claims.
async function onConversationPicture(client, { threadId, userId }) {
  const state = loadState();
  const mine = Object.entries(state.claims || {}).filter(
    ([k, c]) => isEngineClaim(c) && c.status === 'pending'
      && c.claimerId === String(userId) && claimThreadId(k, c) === String(threadId)
  );
  if (!mine.length) return;
  const thread = await client.channels.fetch(threadId).catch(() => null);
  for (const [key, claim] of mine) {
    const bounty = state.bounties[claim.bountyId];
    if (!bounty || !bounty.proof) continue;
    const { status, text } = await runProofCheck(client, claim, bounty);
    await recordClaimCheck(key, status);
    if (thread && thread.isThread()) {
      await thread.send({ content: `Proof check for **${bounty.target}** (a picture landed in the conversation):\n${text}`, allowedMentions: { parse: [] } }).catch(() => {});
    }
    await dmClaimer(client, claim.claimerId, text);
  }
  await syncClaimCard(client, threadId).catch(() => {});
}

async function handleReject(interaction, key) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'Staff only.', ephemeral: true }).catch(() => {});
    return;
  }
  let engineThreadId = null;
  await mutateBounty(async () => {
    const state = loadState();
    const claim = state.claims[key];
    if (!claim || claim.status !== 'pending') {
      await interaction.reply({ content: 'Nothing to reject here.', ephemeral: true }).catch(() => {});
      return;
    }
    claim.status = 'rejected';
    saveState(state);
    await refreshBoard(interaction.client, claim.bountyId, state, {}).catch(() => {});
    if (isEngineClaim(claim)) {
      // The member cannot see the thread: the reject word goes to
      // their DMs, and the claim card re-syncs after the mutation.
      engineThreadId = claimThreadId(key, claim);
      await dmClaimer(interaction.client, claim.claimerId, 'Proof rejected. Send better proof here if you have it.');
    } else {
      const thread = await interaction.guild.channels.fetch(claimThreadId(key, claim)).catch(() => null);
      if (thread && thread.isThread()) {
        await thread.send('Proof rejected. Post better proof if you have it.').catch(() => {});
      }
    }
    await interaction.reply({ content: 'Proof rejected.', ephemeral: true }).catch(() => {});
  });
  if (engineThreadId) {
    await syncClaimCard(interaction.client, engineThreadId).catch(() => {});
  }
}

async function handleLock(interaction, threadId) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'Staff only.', ephemeral: true }).catch(() => {});
    return;
  }
  const thread = await interaction.guild.channels.fetch(threadId).catch(() => null);
  if (thread && thread.isThread()) {
    await thread.setLocked(true).catch(() => {});
    await thread.setArchived(true).catch(() => {});
  }
  await interaction.reply({ content: 'Thread locked and archived.', ephemeral: true }).catch(() => {});
}

const LAST_CALL_MS = 48 * HOUR_MS;

// Periodic sweep with a pulse. Inside the final 48 hours a contract
// gets one last call: the board post is marked, a notice lands on the
// board, and every open claim thread is pinged. At expiry the claims
// flip to expired and the closing post says what actually happened
// (no claims, claims that never proved, or winners before the close).
// Idempotent across restarts: lastCallAt is stamped once.
async function sweepExpiredBounties(client) {
  // Claim cards on conversations whose claims this sweep expires
  // are re-synced after the mutation saves.
  const expiredCardThreads = new Set();
  await mutateBounty(async () => {
    const state = loadState();
    const now = Date.now();
    let changed = false;
    for (const [id, b] of Object.entries(state.bounties)) {
      if (!b.active) continue;
      // Repair a stranded claim button: a poster goes up with the
      // placeholder id 'bounty:claim:pending' and is patched with the
      // real id right after. If that edit failed, the button is dead
      // and a press reads as "no longer active" (ruling 2026-11-21).
      try {
        const chan = await client.channels.fetch(b.channelId).catch(() => null);
        if (chan && chan.isTextBased()) {
          const msg = await chan.messages.fetch(id).catch(() => null);
          // The claim button rides inside the card frame now; the
          // placeholder id shows anywhere in the component tree.
          if (msg && JSON.stringify(msg.components || []).includes('bounty:claim:pending')) {
            await boardPosterEdit(msg, b, state, {}).catch(() => false);
            console.log(`Bounty button repaired for ${id}.`);
          }
        }
      } catch (err) {
        console.warn('Bounty button repair failed:', err.message);
      }
      const expiresAt = bountyExpiresAt(b);

      if (expiresAt > now) {
        // Last call window. The stamp lands only AFTER a confirmed
        // send (Dec 9, 2026): lastCallAt used to be stamped before
        // the sends, with every send's failure swallowed - one bad
        // minute (channel unfetchable, send rejected) burned the
        // last call forever and nobody was ever told. Now an
        // unconfirmed last call is retried on the next sweep.
        if (!b.lastCallAt && expiresAt - now <= LAST_CALL_MS) {
          try {
            const chan = await client.channels.fetch(b.channelId).catch(() => null);
            let confirmed = false;
            if (chan && chan.isTextBased()) {
              const msg = await chan.messages.fetch(id).catch(() => null);
              if (msg) {
                await boardPosterEdit(msg, b, state, {
                  statusText: 'Last call',
                  textStatus: 'Last call: this contract closes in under 48 hours.',
                }).catch(() => false);
              }
              confirmed = await chan
                .send(`⏳ Last call on **${b.target}** (${bountyLane(b)} lane): the contract closes in under 48 hours.`)
                .then(() => true)
                .catch(() => false);
            }
            if (confirmed) {
              b.lastCallAt = now;
              changed = true;
              for (const [claimKey, c] of Object.entries(state.claims)) {
                if (c.bountyId !== id || c.status !== 'pending') continue;
                if (isEngineClaim(c)) {
                  // The member cannot see the conversation thread:
                  // the last-call word goes by DM (Dec 26, 2026).
                  await dmClaimer(client, c.claimerId, `Last call: the contract on **${b.target}** closes in under 48 hours. Send your proof here if you have it.`);
                  continue;
                }
                const thread = await client.channels.fetch(claimThreadId(claimKey, c)).catch(() => null);
                if (thread && thread.isThread()) {
                  // The last call names the claimer; a test
                  // account's last call carries no ping (Dec 26,
                  // 2026), a real claimer's pings as it always has.
                  await thread
                    .send(conversations().isTestAccount(c.claimerId)
                      ? { content: `<@${c.claimerId}> Last call: this contract closes in under 48 hours. Press Done - Check My Proof if you have the proof.`, allowedMentions: { parse: [] } }
                      : `<@${c.claimerId}> Last call: this contract closes in under 48 hours. Press Done - Check My Proof if you have the proof.`)
                    .catch(() => {});
                }
              }
            } else {
              console.warn(`Bounty last call for ${id} could not be confirmed; it will retry on the next sweep.`);
            }
          } catch (err) {
            console.warn('Bounty last call failed:', err.message);
          }
        }
        continue;
      }

      // Expiry.
      b.active = false;
      changed = true;
      let pendingCount = 0;
      for (const [claimKey, c] of Object.entries(state.claims)) {
        if (c.bountyId === id && c.status === 'pending') {
          c.status = 'expired';
          pendingCount += 1;
          if (isEngineClaim(c)) expiredCardThreads.add(claimThreadId(claimKey, c));
        }
      }
      const winners = (b.winnerIds || []).length;
      const outcome =
        winners > 0
          ? `⌛ The contract on **${b.target}** closed with ${winners} winner${winners === 1 ? '' : 's'} on the board.`
          : pendingCount > 0
            ? `⌛ The contract on **${b.target}** expired mid-grind: ${pendingCount} proof thread${pendingCount === 1 ? '' : 's'} never proved in time.`
            : `⌛ The contract on **${b.target}** expired with no proof sent in.`;
      try {
        const chan = await client.channels.fetch(b.channelId).catch(() => null);
        if (!chan || !chan.isTextBased()) continue;
        const msg = await chan.messages.fetch(id).catch(() => null);
        if (msg) {
          await boardPosterEdit(msg, b, state, {
            statusText: 'Contract expired',
            textStatus: 'Contract expired.',
            close: true,
          }).catch(() => false);
        }
        await chan.send(`${outcome} A new contract will be nailed to the board soon.`).catch(() => {});
      } catch (err) {
        console.warn('Bounty expiry sweep failed:', err.message);
      }
    }
    if (changed) saveState(state);
  });
  for (const t of expiredCardThreads) {
    await syncClaimCard(client, t).catch(() => {});
  }
}

// Close one live contract now, through the sweep's own expiry
// leg (the Bounty Controls Close or Expire One door, Dec 28,
// 2026): the record's expiry is stamped to now and the standing
// sweep runs, so an early close lands exactly the way a natural
// expiry lands - board post closed, open claims flipped to
// expired, the closing post on the board. No new close logic
// lives here; this is only the trigger. Answers whether a live
// record was stamped.
async function expireBountyNow(client, bountyId) {
  let stamped = false;
  await mutateBounty(async () => {
    const state = loadState();
    const b = state.bounties && state.bounties[bountyId];
    if (b && b.active) {
      b.expiresAt = Date.now();
      saveState(state);
      stamped = true;
    }
  });
  if (stamped) await sweepExpiredBounties(client);
  return stamped;
}

// One-time conversion of the standing board posts (Surface 14):
// every active contract's classic post is replaced once — the new
// card-style post goes up, the bounty record repoints to it (the
// record's key is the post id, and any claim's bounty link
// follows), and only then is the old post deleted. Closed
// contracts' posts stand as history and do not convert. A post
// already in the new style is left alone, so the pass is safe to
// run again. Returns a map of old post id to outcome.
async function convertActiveBoardPosts(client) {
  return mutateBounty(async () => {
    const state = loadState();
    const results = {};
    for (const [id, b] of Object.entries(state.bounties)) {
      if (!b.active) continue;
      try {
        const chan = await client.channels.fetch(b.channelId).catch(() => null);
        if (!chan || !chan.isTextBased()) { results[id] = 'no channel'; continue; }
        const oldMsg = await chan.messages.fetch(id).catch(() => null);
        if (!oldMsg) { results[id] = 'old post gone'; continue; }
        if (oldMsg.flags && typeof oldMsg.flags.has === 'function'
          && oldMsg.flags.has(MessageFlags.IsComponentsV2)) {
          results[id] = 'already converted';
          continue;
        }
        const role = chan.guild ? laneRole(chan.guild, bountyLane(b)) : null;
        const hunters = Object.values(state.claims || {}).filter(
          (c) => c.bountyId === id && c.status === 'pending'
        ).length;
        const png = await fetchPoster(b, hunters, null);
        const rewardRoleId = role ? role.id : null;
        const msg = await chan.send(boardPayload(b, { bountyId: 'pending', png, rewardRoleId, suppressPing: true }));
        await msg.edit(boardPayload(b, { bountyId: msg.id, png, rewardRoleId, suppressPing: true })).catch(() => {});
        state.bounties[msg.id] = b;
        delete state.bounties[id];
        for (const c of Object.values(state.claims || {})) {
          if (c.bountyId === id) c.bountyId = msg.id;
        }
        results[id] = msg.id;
        await oldMsg.delete().catch(() => {});
      } catch (err) {
        results[id] = `failed: ${err.message}`;
      }
    }
    saveState(state);
    return results;
  });
}

async function handleBountyButton(interaction) {
  // customId: 'bounty:claim:<msgId>' opens a claim; every other
  // action's id is the claim KEY ('bounty:grant:<key>' |
  // 'bounty:reject:<key>' | 'bounty:done:<key>' |
  // 'bounty:lock:<key>'). An old claim's key is its proof thread's
  // id, so the standing buttons on old threads resolve unchanged.
  const [, action, id] = interaction.customId.split(':');
  if (action === 'claim') return handleClaim(interaction, id);
  if (action === 'done') return handleDone(interaction, id);
  if (action === 'grant') return handleGrantAsk(interaction, id);
  if (action === 'grantconfirm') return handleGrantConfirm(interaction, id);
  if (action === 'grantcancel') return handleGrantCancel(interaction);
  if (action === 'reject') return handleReject(interaction, id);
  if (action === 'lock') return handleLock(interaction, id);
}

module.exports = { handleBountyButton, sweepExpiredBounties, expireBountyNow, bountyAutocompleteChoices, nextContract, postBountyContract, boardPayload, claimThreadPayload, convertActiveBoardPosts, onConversationPicture, _internals: { fetchFeedLines, claimPingRoleId, claimPingUserId, bountyExpiresAt, bountyExpired, boardLines, boardPosterEdit, claimThreadId, isEngineClaim, newClaimKey, claimPingPayload, claimDmText, claimCardPayload, runProofCheck, loadState, posterSetImages, bountySetLine } };
