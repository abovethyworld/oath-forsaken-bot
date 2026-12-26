// Time-in-service (tenure) ranks, shown as separate groups in the member list.
// A daily loop assigns each clan member the seniority role matching their
// accrued time in the clan chat: Initiate (<1 mo) -> Acolyte (1-2) ->
// Devout (3-5) -> Zealot (6-8) -> Heretic (9-11) -> Godslayer (1 yr+).
// Membership and tenure follow the clan rules: standing is recorded
// at approval (the membership record, ruling Nov 6, 2026). Approval
// records are the membership source; the WOM group list is not a
// membership gate. Accrued time comes from the tenure ledger
// (src/ranks/tenure.js), which banks time across leaves, so time away never
// counts. This sync only assigns and advances ranks. It never
// removes a rank: a member holding a rank at or above what their
// tenure earns is left exactly as they are, and non-members are
// skipped with no role changes. Removing a rank is a staff decision,
// never the sync's. The mirror rule holds too (Nov 8, 2026): once a
// member has been ranked, holding no rank is read as a staff removal
// and the sync never re-assigns over it. data/seniority-assigned.json
// is the sync's memory of everyone it has ranked or seen ranked.
// After each run the assigned ranks are published to
// data/seniority.json for the website, so site and bot cannot disagree.
// Brackets come from config.seniorityRanks. The Owner Controls panel's Sync seniority button runs it on demand.
// On rank-up, the bot pings the member in #general with their story.
// Stories finalized 2026-10-13: unified single arc (no iron/main split).
// Format is PLAIN TEXT (not embeds) because Discord doesn't render role
// mentions in embed titles.
const fs = require('fs');
const path = require('path');
const { PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const config = require('../config');
const store = require('../store');
const { addEntry: addCcEntry, updateOpenEntryRank, reconcileStaffHolds } = require('../cc-checklist');
const { reconcileStaffBundle, observeStaffBundleChange } = require('../staff/staff-bundle');
const { getMembers } = require('../guild-cache');
const { MONTH_MS, buildPromotionWelcome, isStaff, staffRankOf, isOwner, bottomRankEntry, heldRankShortOf, heldRankOf, rankShortName } = require('../utils');
const membership = require('../membership');
const tenure = require('./tenure');

// The website reads its roster ranks from this published file.
const SENIORITY_FILE = path.join(__dirname, '..', '..', 'data', 'seniority.json');

// All IDs from config.json
const SEN = config.seniority || {};
const GENERAL_CHANNEL_ID = SEN.generalChannelId;

const RANK_IDS = SEN.rankIds || {};

// Rank-up announcements, finalized 2026-10-13.
// Each has: header (with role mention), divider (matched to header length),
// tagline, and story. Plain text format for working @mentions.
const RANK_ANNOUNCEMENTS = {
  acolyte: {
    get roleId() { return RANK_IDS.acolyte; },
    get header() { return `⛧ <@&${RANK_IDS.acolyte}> ⛧`; },
    divider: '⛧ ━━━━━━━━━━━━━━━━━━━━ ⛧',
    tagline: (uid) => `<@${uid}> has risen to Acolyte. The first step is taken.`,
    story: `You'd heard about the Chaos altar in south-east Varrock. Zamorak's altar. You went to see it. You knelt and took off your old god's amulet, setting it on the floor. Said 'Zamorak' out loud for the first time. The flames leaned toward you. You didn't know the prayers yet. But you'd started.`,
  },
  devout: {
    get roleId() { return RANK_IDS.devout; },
    get header() { return `⛧ <@&${RANK_IDS.devout}> ⛧`; },
    divider: '⛧ ━━━━━━━━━━━━━━━━━━━ ⛧',
    tagline: (uid) => `<@${uid}> has risen to Devout. Faith, proven daily.`,
    story: `The flames stayed with you. You'd close your eyes and see them leaning toward you, the way they did at the altar. So you went back. Every night. You picked up the prayers from the others kneeling there. Your knees learned the stone floor. You weren't curious anymore. You were devoted.`,
  },
  zealot: {
    get roleId() { return RANK_IDS.zealot; },
    get header() { return `⛧ <@&${RANK_IDS.zealot}> ⛧`; },
    divider: '⛧ ━━━━━━━━━━━━━━━━━━━ ⛧',
    tagline: (uid) => `<@${uid}> has risen to Zealot. Power recognizes power.`,
    story: `The others at the altar talked about Yama. A demon in the Chasm of Fire who trades armor for oaths. You'd heard what happens to people who go looking for him. You packed what you needed and left everything else behind.`,
  },
  heretic: {
    get roleId() { return RANK_IDS.heretic; },
    get header() { return `⛧ <@&${RANK_IDS.heretic}> ⛧`; },
    divider: '⛧ ━━━━━━━━━━━━━━━━━━━━ ⛧',
    tagline: (uid) => `<@${uid}> has risen to Heretic. The oath is sealed.`,
    story: `You went down into the Chasm of Fire and found Yama on his throne. He offered you a contract \u2014 fight his weakened form, and the oathplate is yours if you win. You signed. Swore to the fire, swore you'd never kneel again. Then he stood, teleported to the middle of the room, axe in hand. The floor split into lava. You jumped stone to stone. Twice he sent his Judge to test you \u2014 his executioner, there to end anyone unworthy. You killed them both and went back for him. You barely walked out alive. But the oathplate was yours.`,
  },
  godslayer: {
    get roleId() { return RANK_IDS.godslayer; },
    get header() { return `⛧ <@&${RANK_IDS.godslayer}> ⛧`; },
    divider: '⛧ ━━━━━━━━━━━━━━━━━━━ ⛧',
    tagline: (uid) => `<@${uid}> has risen to Godslayer. A general has fallen.`,
    story: `You walked into Zamorak's fortress wearing the oathplate. You'd spent months preparing \u2014 tracked down Emberlight, the demonbane blade, because you knew what was waiting. Past the bloodvelds and werewolves, forty kills deep. The chamber goes dark \u2014 the kind of dark that swallows torchlight. Then you hear him. K'ril Tsutsaroth. Zamorak's general. He screams and his next hit smashes straight through your prayer. You didn't flinch. When he fell, you stood over his corpse with his spear in your hands.`,
  },
};

function storyKey(name) {
  return (name || '').toLowerCase().split(' ')[0]; // "Initiate (Under 1 month)" -> "initiate"
}

async function postRankUpStory(guild, member, rankName, isRecordedMemberFn) {
  try {
    const key = storyKey(rankName);
    // Story gate: recorded member standing from an approval only
    // (the membership record), the same source the ranked set uses.
    // The sync passes its run predicate; standalone calls read the
    // records directly.
    const recordedMember = (id) => {
      if (typeof isRecordedMemberFn === 'function') return isRecordedMemberFn(id);
      const rec = store.getMembership(guild.id)[id];
      return !!rec && rec.standing === 'member';
    };
    // Fire-time guard (Dec 9, 2026): never post a rank story for
    // someone with an open leaver-cleanup case, whatever the
    // standing read says - the case means they are on their way out
    // (or were removed) and the story would celebrate a departure.
    try {
      if (require('../leavers/leaver-cleanup').getCase(member.id)) return;
    } catch { /* no cleanup state readable: the standing gate decides */ }
    if (key === 'initiate') {
      const channel0 = guild.channels.cache.get(GENERAL_CHANNEL_ID);
      if (!channel0) return;
      if (!recordedMember(member.id)) return; // only recorded members get rank-up stories
      await channel0.send({ content: buildPromotionWelcome(member.id), allowedMentions: { parse: ['users'] } }).catch((e) => console.error("[seniority.js] Non-fatal error:", e.message));
      return;
    }
    const ann = RANK_ANNOUNCEMENTS[key];
    if (!ann) return;
    if (!recordedMember(member.id)) return; // only recorded members get rank-up stories
    const channel = guild.channels.cache.get(GENERAL_CHANNEL_ID);
    if (!channel) return;
    const message = `${ann.header}\n${ann.divider}\n${ann.tagline(member.id)}\n\n${ann.story}`;
    await channel.send({ content: message, allowedMentions: { parse: ['users'] } }).catch((e) => console.error("[seniority.js] Non-fatal error:", e.message));
  } catch (err) {
    console.error('Rank-up story failed:', err.message);
  }
}

// One rank's section of the promotion digest: the rank's own header
// and promotion line with every member who rose to it tagged in the
// one line (Dec 22, 2026), plus the rank's story. Initiate's
// section is the welcome itself (it carries its own framing and has
// no separate story).
function promotionSectionFor(members, rankName) {
  const key = storyKey(rankName);
  const mentions = members.map((m) => `<@${m.id}>`);
  const list = mentions.length === 1
    ? mentions[0]
    : mentions.length === 2
      ? mentions.join(' and ')
      : `${mentions.slice(0, -1).join(', ')} and ${mentions[mentions.length - 1]}`;
  if (key === 'initiate') {
    const text = members.length === 1
      ? buildPromotionWelcome(members[0].id)
      : buildPromotionWelcome(members[0].id)
        .replace(`<@${members[0].id}> has now become a member`, `${list} have now become members`);
    return { text, story: null };
  }
  const ann = RANK_ANNOUNCEMENTS[key];
  if (!ann) return null;
  let line = ann.tagline(members[0].id).replace(`<@${members[0].id}>`, list);
  if (members.length > 1) line = line.replace(' has risen', ' have risen');
  return { text: `${ann.header}\n${ann.divider}\n${line}`, story: ann.story };
}

// Promotion digest (Dec 22, 2026): a sync that promotes more than one
// member posts ONE message for the whole check, pinging everyone who
// rose at once - a section per rank, each rank's story once. A lone
// promotion keeps the single story (the caller routes it there). The
// single story's gates apply per member (recorded standing, no open
// leaver case). If the day's sections plus stories would overflow a
// Discord message, the stories drop and the lines still post as one.
async function postPromotionDigest(guild, groups, isRecordedMemberFn) {
  try {
    const recordedMember = (id) => {
      if (typeof isRecordedMemberFn === 'function') return isRecordedMemberFn(id);
      const rec = store.getMembership(guild.id)[id];
      return !!rec && rec.standing === 'member';
    };
    const sections = [];
    for (const g of groups) {
      const eligible = g.members.filter((m) => {
        if (!recordedMember(m.id)) return false;
        try { if (require('../leavers/leaver-cleanup').getCase(m.id)) return false; } catch { /* standing decides */ }
        return true;
      });
      if (!eligible.length) continue;
      const section = promotionSectionFor(eligible, g.rankName);
      if (section) sections.push(section);
    }
    if (!sections.length) return;
    const channel = guild.channels.cache.get(GENERAL_CHANNEL_ID);
    if (!channel) return;
    // One message whenever the day fits. If the stories push it past
    // a Discord message, the stories drop; if the lines alone still
    // overflow (a huge catch-up day), the digest splits across as
    // few messages as it takes rather than losing the announcement
    // (deep-check F5, Dec 22, 2026).
    const full = sections.map((s) => (s.story ? `${s.text}\n\n${s.story}` : s.text)).join('\n\n');
    let messages = [full];
    if (full.length > 1900) {
      messages = [];
      let cur = '';
      for (const s of sections) {
        if (cur && cur.length + 2 + s.text.length > 1900) { messages.push(cur); cur = s.text; }
        else cur = cur ? `${cur}\n\n${s.text}` : s.text;
      }
      if (cur) messages.push(cur);
    }
    for (const content of messages) {
      await channel.send({ content, allowedMentions: { parse: ['users'] } }).catch((e) => console.error('[seniority.js] Non-fatal error:', e.message));
    }
  } catch (err) {
    console.error('Promotion digest failed:', err.message);
  }
}

// CC checklist filing for a rank change. One home for the rule,
// shared by the daily sync and the role-change pass below (it
// lived inside syncSeniority until Dec 26, 2026, when the
// per-person pass needed the same door; the behaviour is the
// Dec 22, 2026 rulings with the Dec 26, 2026 staff ruling folded
// in):
// - A staff holder's clan chat rank is their staff rank: the
//   filing becomes the staff rank hold (one standing checklist
//   entry at the staff rank, main and alts), and no ladder entry
//   ever files for them. (Dec 22, 2026 had staff skipped with no
//   entry at all; Dec 26, 2026 supersedes that line.)
// - An Administrator-only holder has no staff rank name, so
//   they keep the Dec 22, 2026 treatment: no CC entry.
// - An open title removal absorbs the rank-up: the removal is
//   retargeted to the new rank instead of a second entry filing.
// - A live winner title files nothing: the title-off removal
//   names the new rank when the title comes off.
// - Anything that does file waits on the panel quietly, no ping.
const rsnsOf = (id) => {
  try {
    const links = membership.loadLinks();
    const e = links && links[id];
    return e ? membership.entryRsns(e) : [];
  } catch { return []; }
};

async function fileCcEntry(guild, member, oldRankName, newRankName) {
  const staffRank = staffRankOf(member);
  if (staffRank) {
    await reconcileStaffHolds(guild, [{ userId: member.id, staffRank, oldRank: oldRankName, ownerHold: isOwner(member) }])
      .catch((e) => { console.error('[seniority.js] Non-fatal error:', e.message); });
    return;
  }
  if (isStaff(member)) return;
  const rsns = rsnsOf(member.id);
  const retargeted = await updateOpenEntryRank(guild, member.id, rsns, newRankName)
    .catch((e) => { console.error('[seniority.js] Non-fatal error:', e.message); return false; });
  if (retargeted) return;
  let live = false;
  try { live = require('../competitions/champions').hasLiveTitle(member.id, rsns, Date.now()); } catch { live = false; }
  if (live) return;
  await addCcEntry(guild, member.id, oldRankName, newRankName, undefined, { ping: false })
    .catch((e) => console.error('[seniority.js] Non-fatal error:', e.message));
}

// Highest tier the member qualifies for (handles gaps between brackets).
function rankForMonths(months) {
  const ranks = [...(config.seniorityRanks || [])].sort((a, b) => a.minMonths - b.minMonths);
  let best = null;
  for (const r of ranks) {
    if (months >= r.minMonths) best = r;
  }
  return best;
}

async function syncSeniority(client, { dryRun = false } = {}) {
  const changes = []; // collected for dry-run reporting
  try {
    const ranks = config.seniorityRanks || [];
    if (ranks.length === 0) return changes;
    const guild = client.guilds.cache.get(config.guildId);
    if (!guild) return changes;
    const rankIds = ranks.map((r) => r.roleId);
    const members = await getMembers(guild);
    if (!members) return changes;

    const now = Date.now();
    const rankUps = []; // stories to send after all role changes (batched, not interleaved)
    const firstRanks = []; // first-ever assignments: CC checklist entry only, no story
    const roleFailures = []; // role add/remove failures: nothing marked or queued for these
    let updatedCount = 0; // role changes actually made (non-dry-run log total)
    // Load holds once: the per-member store lookup re-read the file every time
    const seniorityHolds = store.getSeniorityHolds(guild.id);
    // Recorded standing (approval decisions), read once per run.
    const standingRecords = store.getMembership(guild.id);
    const isRecordedMember = (id) => {
      const rec = standingRecords[id];
      return !!rec && rec.standing === 'member';
    };
    // Assigned record: everyone the sync has ranked before. Seeded
    // from the last published ranks, so a staff removal made before
    // this record existed is honored too. Marks collected during the
    // run are written back once, at the end.
    const assignedRecords = store.getSeniorityAssigned(guild.id);
    const assignedMarks = {}; // userId -> rank short name
    // Stage 5: the seed read goes through the store's snapshot
    // read, so it follows STORE_BACKEND; a missing or unreadable
    // copy simply seeds nothing, as the old catch did.
    const prev = store.loadJsonPlain(SENIORITY_FILE, () => null);
    if (prev) {
      for (const [id, rec] of Object.entries(prev.ranks || {})) {
        if (rec && rec.rank && !assignedRecords[id]) {
          assignedRecords[id] = { rank: rec.rank, at: 0 };
          assignedMarks[id] = rec.rank;
        }
      }
    }
    // Ladder order for held-vs-wanted comparisons: the tenure brackets
    // ascending by minMonths.
    const ladderIds = [...ranks].sort((a, b) => a.minMonths - b.minMonths).map((r) => r.roleId);
    const rankOrder = new Map(ladderIds.map((id, i) => [id, i]));

    for (const m of members.values()) {
      if (m.user.bot) continue;
      // Seniority hold: staff-set exception (honorary rank, etc.) — skip entirely
      if (seniorityHolds.has(m.id)) continue;
      // Only members get seniority roles. Everyone else is skipped,
      // with no role changes either way.
      // The permission-audit canary account must stay @everyone-only.
      // Its user ID lives in the AUDIT_CANARY_USER_ID env var, never in
      // the repo. Unset means no canary is configured and nobody is
      // skipped on this rule.
      const skipUsers = process.env.AUDIT_CANARY_USER_ID ? [process.env.AUDIT_CANARY_USER_ID] : [];
      if (skipUsers.includes(m.id)) continue;
      // Membership is recorded member standing from an approval only
      // (the membership record). The WOM group list is not consulted.
      const isMember = isRecordedMember(m.id);
      if (!isMember) continue;
      // Accrued time in the clan chat, from the tenure ledger. A member
      // with no ledger record yet has no accrued time.
      let months = tenure.accruedMs(tenure.getRecord(m.id), now) / MONTH_MS;
      if (months < 0) {
        // Future-dated tenure record (clock skew or a bad seed):
        // clamping to 0 months instead of silently skipping the member.
        console.warn(`[seniority] ${m.user.tag} has a future-dated tenure record; clamping to 0 months`);
        months = 0;
      }
      const want = rankForMonths(months);
      if (!want) continue;
      // Never derank: a member already holding a rank at or above the
      // tenure-wanted one keeps it, untouched.
      let heldId = null;
      for (const id of ladderIds) {
        if (m.roles.cache.has(id)) heldId = id;
      }
      if (heldId !== null) {
        // Remember every rank holder the sync sees. If staff later
        // remove the rank, this record is how the sync knows the
        // empty slot is a staff decision, not a first assignment.
        const heldNow = ranks.find((r) => r.roleId === heldId);
        assignedMarks[m.id] = heldNow ? heldNow.name.split(' ')[0] : 'Unknown';
        if (rankOrder.get(heldId) >= rankOrder.get(want.roleId)) continue;
      } else if (assignedRecords[m.id]) {
        // Ranked before, holding nothing now: staff removed it.
        // The sync never re-assigns over a manual removal.
        continue;
      }
      const has = m.roles.cache.has(want.roleId);
      const isRankUp = heldId !== null;
      const heldRank = heldId ? ranks.find((r) => r.roleId === heldId) : null;
      const oldRankName = heldRank ? heldRank.name.split(' ')[0] : 'None';
      const newRankName = want.name.split(' ')[0];

      if (dryRun) {
        changes.push(`${m.user.tag}: ${oldRankName} → ${newRankName}${isRankUp ? '' : ' (initial)'}`);
        continue;
      }

      const remove = rankIds.filter((id) => id !== want.roleId);
      // Role failures are NOT swallowed (Dec 9, 2026): the assigned
      // record, the count and the queued story/entry all assert the
      // role change happened. A failed swap marks nothing new, queues
      // nothing, and is reported to Bot Health after the run - the
      // next sync retries the person from their real state.
      // The swap ADDS before it removes (Dec 12, 2026, audit
      // must-fix): the old order removed first, so a failed add left
      // the member holding no rank at all - and because the assigned
      // record is written from the pre-swap observation, every later
      // sync read the empty slot as a staff removal and never
      // retried. Add-first leaves a failed attempt exactly where it
      // started; if the remove then fails, the add is rolled back
      // to the same end, so the member always keeps a rank and the
      // retry stays possible.
      let roleOk = true;
      if (!has) {
        roleOk = await m.roles.add(want.roleId, 'Seniority sync').then(() => true)
          .catch((e) => { console.error("[seniority.js] Non-fatal error:", e.message); return false; });
      }
      if (roleOk && remove.length) {
        roleOk = await m.roles.remove(remove, 'Seniority sync').then(() => true)
          .catch((e) => { console.error("[seniority.js] Non-fatal error:", e.message); return false; });
        if (!roleOk && !has) {
          // Roll the add back: the member keeps exactly the rank
          // they held, so the next sync retries the swap cleanly.
          await m.roles.remove(want.roleId, 'Seniority sync rollback')
            .catch((e) => console.error("[seniority.js] Non-fatal error:", e.message));
        }
      }
      if (!roleOk) {
        roleFailures.push({ id: m.id, tag: (m.user && m.user.tag) || m.id, rank: newRankName });
        continue;
      }
      updatedCount++;
      assignedMarks[m.id] = newRankName;
      // Queue the story — sent after all role changes to avoid interleaved rate limits
      if (isRankUp) rankUps.push({ member: m, rankName: want.name, oldRankName, newRankName });
      // First-ever assignment: no story, but staff still need the in-game CC
      // rank set, so it gets a checklist entry below. Initiate is included
      // on purpose for now (2026-11-06), while the onboarding flow is being
      // settled.
      else firstRanks.push({ member: m, newRankName });
    }

    // Persist the assigned record once per run: the publish seed,
    // every rank holder observed, and this run's assignments.
    if (!dryRun && Object.keys(assignedMarks).length) {
      try {
        store.markSeniorityAssigned(guild.id, assignedMarks);
      } catch (e) {
        console.error('[seniority] assigned-record write failed:', e.message);
      }
    }

    // Publish the result for the website, so its roster ranks are the
    // ranks assigned here and the two cannot disagree. Members only,
    // keyed by Discord id, read back off the roles as they now stand.
    if (!dryRun) {
      try {
        const published = {};
        for (const m of members.values()) {
          if (m.user.bot || !isRecordedMember(m.id)) continue;
          const rank = heldRankOf(m, RANK_IDS);
          const rec = tenure.getRecord(m.id);
          published[m.id] = {
            rank,
            months: Math.round((tenure.accruedMs(rec, now) / MONTH_MS) * 100) / 100,
            stretchStart: rec ? rec.stretchStart : null,
            bankedMs: rec && typeof rec.bankedMs === 'number' ? rec.bankedMs : 0,
          };
        }
        store.atomicWrite(SENIORITY_FILE, { generatedAt: new Date(now).toISOString(), ranks: published });
      } catch (err) {
        console.error('Seniority publish failed:', err.message);
      }
    }

    // Role failures surface in Bot Health (Dec 9, 2026): a rank the
    // sync could not actually grant is staff-visible, not a log line.
    if (roleFailures.length && !dryRun) {
      console.error(`[seniority] ${roleFailures.length} role change(s) failed: ${roleFailures.map((f) => `${f.tag} -> ${f.rank}`).join(', ')}`);
      try {
        if (client && client.user) {
          await require('../bot-health').alertHealth(client, 'seniority-role-fail',
            `Seniority sync could not change roles for ${roleFailures.length} member(s): ${roleFailures.map((f) => `<@${f.id}> (${f.rank})`).join(', ')}. Nothing was marked or filed for them; the next sync retries.`.slice(0, 500));
        }
      } catch { /* alerting must never reach the sync */ }
    }

    // Fire-time re-check (Dec 9, 2026): loop 1 decided from a
    // snapshot taken at the top of the run; by the time a story or
    // entry fires, the person may have left or had a case opened.
    // Re-read the standing, the case file and (when the member
    // cache is fully populated) live presence before posting.
    const stillMember = (id) => {
      try {
        const rec = store.getMembership(guild.id)[id];
        if (!rec || rec.standing !== 'member') return false;
      } catch { return false; }
      try { if (require('../leavers/leaver-cleanup').getCase(id)) return false; } catch { /* standing decides */ }
      const cache = guild.members && guild.members.cache;
      if (cache && typeof cache.has === 'function' && members && cache.size >= members.size && !cache.has(id)) return false;
      return true;
    };
    const freshRecordedMember = (id) => {
      try {
        const rec = store.getMembership(guild.id)[id];
        return !!rec && rec.standing === 'member';
      } catch { return false; }
    };

    // Second pass: stories + CC checklist entries, paced. The check
    // posts ONE message for everyone it promotes (Dec 22, 2026): a
    // lone promotion keeps the single story; two or more go out as
    // one digest pinging them all at once.
    const storyGroups = new Map();
    for (const ru of rankUps) {
      if (!stillMember(ru.member.id)) {
        console.log(`[seniority] rank-up story + entry skipped for ${ru.member.id}: no longer a recorded member in good standing`);
        continue;
      }
      const key = storyKey(ru.rankName);
      if (!storyGroups.has(key)) storyGroups.set(key, []);
      storyGroups.get(key).push(ru);
    }
    const totalUps = [...storyGroups.values()].reduce((n, g) => n + g.length, 0);
    if (totalUps === 1) {
      const only = [...storyGroups.values()][0][0];
      await postRankUpStory(guild, only.member, only.rankName, freshRecordedMember);
    } else if (totalUps > 1) {
      await postPromotionDigest(guild, [...storyGroups.values()].map((g) => ({ rankName: g[0].rankName, members: g.map((x) => x.member) })), freshRecordedMember);
    }
    for (const group of storyGroups.values()) {
      for (const ru of group) {
        await fileCcEntry(guild, ru.member, ru.oldRankName, ru.newRankName);
        await new Promise((r) => setTimeout(r, 2000));
      }
    }

    // First assignments get their checklist entry (old rank None), paced the
    // same way; addEntry dedupes, so a re-assignment never double-lists.
    for (const { member, newRankName } of firstRanks) {
      if (!stillMember(member.id)) {
        console.log(`[seniority] first-rank entry skipped for ${member.id}: no longer a recorded member in good standing`);
        continue;
      }
      await fileCcEntry(guild, member, 'None', newRankName);
      await new Promise((r) => setTimeout(r, 2000));
    }

    // Staff rank hold sweep (Dec 26, 2026): the filing path above
    // only meets staff on a rank change, but the hold must stand
    // for every staff holder, rank change or not - a hold wiped
    // from the panel, a staff rank changed by hand, a hold left
    // behind by someone who stopped being staff. One reconcile
    // over every recorded member settles all of it; the checklist
    // module only acts where a hold, a record, or a staff role
    // actually stands. A failure here never fails the sync.
    if (!dryRun) {
      try {
        const targets = [];
        for (const m of members.values()) {
          if (m.user.bot || !isRecordedMember(m.id)) continue;
          targets.push({ userId: m.id, staffRank: staffRankOf(m), oldRank: heldRankShortOf(m) || undefined, ownerHold: isOwner(m) });
        }
        if (targets.length) {
          const s = await reconcileStaffHolds(guild, targets);
          const moved = [...(s.filed || []), ...(s.retargeted || []), ...(s.released || [])];
          if (moved.length) console.log(`[seniority] staff rank holds reconciled: ${moved.length} change(s)`);
        }
      } catch (e) {
        console.error('[seniority] staff hold sweep failed:', e.message);
      }
    }

    if (updatedCount && !dryRun) console.log(`Seniority sync: updated ${updatedCount} member(s).`);
    return changes;
  } catch (err) {
    console.error('Seniority sync failed:', err.message);
    return changes;
  }
}

// ---- The per-person pass and the role-change trigger (Dec 26, 2026) --
// The daily sync above stays exactly as it is, as the backstop.
// This is the same set of decisions run for ONE person the
// moment a watched role changes on them, so a promotion or a
// staff change takes effect in seconds instead of up to a day:
// the staff rank hold is reconciled first (it follows the roles
// the person holds right now, staff or not), then the ladder
// treatment runs for a recorded member with the sync's own rules
// (add-first swap with rollback, the assigned mark, the
// staff-removal respect). Two things stay with the daily pass on
// purpose: rank-up stories (a hand role change is not a story
// event, and the daily pass tells it once for everyone) and the
// website publish (a whole-roster read the daily pass owns).
async function syncMemberSeniority(client, member, opts = {}) {
  try {
    if (!member || !member.guild || (member.user && member.user.bot)) return false;
    const guild = member.guild;
    const staffRank = staffRankOf(member);
    await reconcileStaffHolds(guild, [{ userId: member.id, staffRank, oldRank: heldRankShortOf(member) || undefined, ownerHold: isOwner(member) }])
      .catch((e) => console.error('[seniority] staff hold reconcile failed:', e.message));
    // The staff bundle rides the same pass (Dec 26, 2026): the
    // bundle module reads the person's live roles and the old
    // side of the change, grants or clears Doorman and CC Updater
    // behind the staff roles, and records hand removals as the
    // person's choice. Its roles are outside the watched set
    // below, so its own work can never re-fire this trigger.
    await reconcileStaffBundle(client, member, { oldMember: opts.oldMember || null })
      .catch((e) => console.error('[seniority] staff bundle reconcile failed:', e.message));
    const rec = store.getMembership(guild.id)[member.id];
    if (!rec || rec.standing !== 'member') return true;
    if (store.getSeniorityHolds(guild.id).has(member.id)) return true;
    const canary = process.env.AUDIT_CANARY_USER_ID;
    if (canary && member.id === canary) return true;
    const ranks = config.seniorityRanks || [];
    const now = Date.now();
    let months = tenure.accruedMs(tenure.getRecord(member.id), now) / MONTH_MS;
    if (months < 0) months = 0;
    const want = rankForMonths(months);
    if (!want) return true;
    const ladderIds = [...ranks].sort((a, b) => a.minMonths - b.minMonths).map((r) => r.roleId);
    const rankOrder = new Map(ladderIds.map((id, i) => [id, i]));
    let heldId = null;
    for (const id of ladderIds) {
      if (member.roles.cache.has(id)) heldId = id;
    }
    if (heldId !== null) {
      const heldNow = ranks.find((r) => r.roleId === heldId);
      try {
        store.markSeniorityAssigned(guild.id, { [member.id]: heldNow ? heldNow.name.split(' ')[0] : 'Unknown' });
      } catch (e) { console.error('[seniority] assigned-record write failed:', e.message); }
      if (rankOrder.get(heldId) >= rankOrder.get(want.roleId)) return true;
    } else if (store.getSeniorityAssigned(guild.id)[member.id]) {
      // Ranked before, holding nothing now: staff removed it.
      // The pass never re-assigns over a manual removal.
      return true;
    }
    const has = member.roles.cache.has(want.roleId);
    const heldRank = heldId ? ranks.find((r) => r.roleId === heldId) : null;
    const oldRankName = heldRank ? heldRank.name.split(' ')[0] : 'None';
    const newRankName = want.name.split(' ')[0];
    // The swap adds before it removes, and a failed remove rolls
    // the add back - the same shape as the sync (Dec 12, 2026),
    // so a failed attempt leaves the member exactly as they were
    // and the next pass retries from their real state.
    let roleOk = true;
    if (!has) {
      roleOk = await member.roles.add(want.roleId, 'Seniority pass (role change)').then(() => true)
        .catch((e) => { console.error('[seniority.js] Non-fatal error:', e.message); return false; });
    }
    if (roleOk) {
      const remove = ranks.map((r) => r.roleId).filter((id) => id !== want.roleId);
      if (remove.length) {
        roleOk = await member.roles.remove(remove, 'Seniority pass (role change)').then(() => true)
          .catch((e) => { console.error('[seniority.js] Non-fatal error:', e.message); return false; });
        if (!roleOk && !has) {
          await member.roles.remove(want.roleId, 'Seniority pass rollback')
            .catch((e) => console.error('[seniority.js] Non-fatal error:', e.message));
        }
      }
    }
    if (!roleOk) {
      try {
        if (client && client.user) {
          await require('../bot-health').alertHealth(client, 'seniority-role-fail',
            `Seniority pass could not change roles for <@${member.id}> (${newRankName}). Nothing was marked or filed for them; the next pass retries.`.slice(0, 500));
        }
      } catch { /* alerting must never reach the pass */ }
      return false;
    }
    try {
      store.markSeniorityAssigned(guild.id, { [member.id]: newRankName });
    } catch (e) { console.error('[seniority] assigned-record write failed:', e.message); }
    await fileCcEntry(guild, member, oldRankName, newRankName);
    console.log(`[seniority] role-change pass: ${member.id} ${oldRankName} -> ${newRankName}`);
    return true;
  } catch (err) {
    console.error('[seniority] per-member pass failed:', err.message);
    return false;
  }
}

// The watched set: the roles whose landing or leaving changes
// what the pass owes a person - the staff roles, the Member
// role, the Guest role. Seniority ladder roles are NOT watched:
// the pass itself changes those, so watching them would loop
// the trigger on its own work. The staff bundle roles (Doorman,
// CC Updater) are NOT watched either, for the same reason: the
// bundle grants and removes them inside this pass. Link landings need no watch: a
// hold entry renders the person's live link list, so a new alt
// is covered by the standing entry the moment it lands.
function watchedRoleIds() {
  const roles = config.roles || {};
  return new Set([...(roles.staff || []), roles.member, roles.guest].filter(Boolean));
}

function watchedRoleChanged(oldMember, newMember) {
  const watched = watchedRoleIds();
  if (!watched.size) return false;
  const oldCache = (oldMember && oldMember.roles && oldMember.roles.cache) || new Map();
  const newCache = (newMember && newMember.roles && newMember.roles.cache) || new Map();
  for (const id of watched) {
    const was = typeof oldCache.has === 'function' ? oldCache.has(id) : false;
    const is = typeof newCache.has === 'function' ? newCache.has(id) : false;
    if (was !== is) return true;
  }
  return false;
}

// Burst control, the role-watch shape: a per-person settle (a
// hand edit often lands as several role events in a row) folds a
// burst into one run; a watched change landing while a run is
// settling or running earns exactly one follow-up run, never a
// storm.
const TRIGGER_SETTLE_MS = 5000;
const triggerPending = new Map(); // userId -> { again, timer }

async function onSeniorityRoleChange(client, oldMember, newMember, opts = {}) {
  try {
    if (!client || !newMember || !newMember.id) return false;
    if (newMember.user && newMember.user.bot) return false;
    // The bundle observer rides the same event (Dec 26, 2026): a
    // hand removal of Doorman or CC Updater while the person stays
    // staff is recorded as their choice. The bundle roles stay
    // outside the watched set, so this can never loop the pass.
    try { observeStaffBundleChange(oldMember, newMember); } catch (e) { console.error('[seniority] staff bundle observe failed:', e.message); }
    if (!watchedRoleChanged(oldMember, newMember)) return false;
    const settleMs = typeof opts.settleMs === 'number' ? opts.settleMs : TRIGGER_SETTLE_MS;
    const existing = triggerPending.get(newMember.id);
    if (existing) { existing.again = true; return true; }
    const state = { again: false, timer: null };
    triggerPending.set(newMember.id, state);
    const launch = () => {
      state.timer = setTimeout(async () => {
        try {
          const guild = newMember.guild;
          const fresh = (guild && guild.members && guild.members.cache && typeof guild.members.cache.get === 'function'
            && guild.members.cache.get(newMember.id)) || newMember;
          await syncMemberSeniority(client, fresh, { oldMember });
        } catch (e) {
          console.error('[seniority] role-change pass failed:', e.message);
        }
        if (state.again) {
          state.again = false;
          launch();
        } else {
          triggerPending.delete(newMember.id);
        }
      }, settleMs);
      if (state.timer && typeof state.timer.unref === 'function') state.timer.unref();
    };
    launch();
    return true;
  } catch (err) {
    console.error('[seniority] role-change trigger failed:', err.message);
    return false;
  }
}

// One-time recorded-standing seed, run at startup ahead of the first
// sync: everyone the WOM list already calls a member, plus everyone
// holding a seniority rank role, starts out recorded as a member
// (src/membership.js does the write; it no-ops once records exist).
async function seedMembership(client) {
  try {
    const guild = client.guilds.cache.get(config.guildId);
    if (!guild) return 0;
    const members = await getMembers(guild);
    if (!members) return 0;
    const allRankIds = Object.values(RANK_IDS).filter(Boolean);
    const holders = [];
    for (const m of members.values()) {
      if (m.user.bot) continue;
      if (allRankIds.some((id) => m.roles.cache.has(id))) holders.push(m.id);
    }
    const seeded = membership.seedBackfill(guild.id, holders);
    if (seeded) console.log(`Membership: backfilled standing for ${seeded} member(s).`);
    return seeded;
  } catch (err) {
    console.error('Membership backfill failed:', err.message);
    return 0;
  }
}

// The current holds as one text block: the /seniority-hold list
// output, unchanged. Holds set before the stamp existed show no
// date. Used by the Owner Controls Seniority hold flow (the slash
// command was removed in the Dec 14, 2026 restructure).
async function holdsText(guild) {
  const records = store.getSeniorityHoldRecords(guild.id);
  const ids = Object.keys(records);
  if (!ids.length) return 'No seniority holds right now.';
  const lines = [];
  for (const id of ids) {
    let name = null;
    try {
      const m = await guild.members.fetch(id);
      name = m.displayName;
    } catch {
      try {
        const u = await guild.client.users.fetch(id);
        name = u.username;
      } catch { /* no name available: the mention fallback below still identifies them */ }
    }
    const rec = records[id];
    const at = rec && typeof rec === 'object' ? rec.at : null;
    const since = typeof at === 'number'
      ? `held since ${new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' })}`
      : 'no date recorded';
    lines.push(`- ${name || `<@${id}>`}: ${since}`);
  }
  return `Seniority holds (${ids.length}):\n${lines.join('\n')}`;
}

function setHold(guildId, userId, hold) {
  store.setSeniorityHold(guildId, userId, hold);
}

function isHeld(guildId, userId) {
  return !!store.getSeniorityHoldRecords(guildId)[userId];
}

function holdResultText(tag, hold) {
  return hold
    ? `${tag}'s seniority rank is now held. Sync will skip them.`
    : `${tag}'s seniority hold is released. Sync will resume.`;
}

// Tenure seed on approval (Stage 6: this is Seniority's
// subscription to application.decided, wired in src/events.js; it
// used to run inline inside recruit.js's decision flow). New
// members (not guests) start at the bottom of the tenure ladder:
// the bottom rank role lands, and the CC checklist gets the entry
// so staff set the in-game rank too, filed quiet like the sync's
// own filings. Every approval, guests included, also clears the
// seniority-assigned marker: a re-approval starts the ladder
// fresh, because a marker left over from a previous membership
// would make the sync treat the person as a staff removal and
// never rank them. Never throws: the decision has already landed.
async function seedOnApproval(guild, target, type) {
  if (!guild || !target) return;
  if (type !== 'guest') {
    const entry = bottomRankEntry();
    const heldRank = heldRankShortOf(target);
    if (entry) {
      await target.roles.add(entry.roleId, 'New member tenure rank')
        .catch((e) => console.error('[seniority] Non-fatal error:', e.message));
      // Filed quiet (Dec 22, 2026): the entry waits on the
      // checklist, nobody gets pinged for it.
      await addCcEntry(guild, target.id, heldRank || 'None', rankShortName(entry.name), undefined, { ping: false })
        .catch((e) => console.error('[seniority] Non-fatal error:', e.message));
    } else {
      console.error('[seniority] No bottom tenure rank in config; CC checklist entry skipped for', target.id);
    }
  }
  try {
    store.clearSeniorityAssigned(guild.id, target.id);
  } catch (e) {
    console.error('[seniority] Seniority marker clear failed:', e.message);
  }
}

// No slash commands: /seniority-hold moved to an Owner Controls
// button in the Dec 14, 2026 restructure; the hold store and the
// sync's skip logic are untouched.
const commands = [];

module.exports = { commands, syncSeniority, syncMemberSeniority, onSeniorityRoleChange, watchedRoleChanged, seedMembership, seedOnApproval, rankForMonths, RANK_ANNOUNCEMENTS, postRankUpStory, postPromotionDigest, holdsText, holdResultText, setHold, isHeld };
