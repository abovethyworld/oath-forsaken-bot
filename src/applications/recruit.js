// Recruitment applications — two tracks: member and guest. The panel has
// two buttons (Join as Member, Join as Guest); the member track ends as
// type iron or main once the Ironman / Main tap is made, so thread
// titles and stats keep the three types. Both tracks pick Ironman or
// Main first (buttons, before any typing); Ironman then picks a kind of
// iron. Old Apply as Ironman / Apply as Main buttons still route. Applicants then fill
// a modal (RSN, nickname, how they heard). On submit the bot checks every
// RSN and the application is sent at once with the names as typed (no
// Wise Old Man gate; a background check files unknown names on the WOM
// Sync panel). The flow opens a forum
// post in the applications forum titled "<Type> App from <username>" with
// the answers, so staff can discuss in the thread. Approve / Deny buttons
// live on the post's starter message.
// Approve: a member gets Member + their label (Iron Sworn/Unbound) +
// Initiate seniority + a CC checklist entry; a guest gets Guest + the
// label (no Member, Initiate or checklist entry). Both get The Forsaken.
// Iron Sworn and Unbound are labels and grant nothing.
// Approval also pre-links the typed RSNs and their stated types,
// renames the post to "... - Approved", and locks it.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ContainerBuilder,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  SeparatorBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const config = require('../config');
const store = require('../store');
const events = require('../events');
const { buildInitiateWelcome, buildGuestWelcome, buildApprovalNextSteps, labelForTextInput, isStaff, safeRoleAdd, getPingRole, ZAMORAK_RED, deleteThreadNotification, safeFetchResult, DAY_MS, HOUR_MS, isCardStyle } = require('../utils');
const { recordFor, seedRecord, setRecord } = require('../panel-store');
const { getStats } = require('../cards/wom');
const { isOpenApplication } = require('./application-open');
const { setStatedBadge, syncModeRoles, BADGES } = require('../teams');
const { addRsn, setActiveRsn, verifiedOwnerOf, otherLinkHolderOf } = require('../rsn-links');

// The test-account door, read lazily the way needs-attention.js
// reads it (the conversations engine owns the one read of the
// canary ID; a load-time require here could circle). A test
// account's application pings nobody, ever (Dec 26, 2026).
let isTestAccountDoor = null;
function isTestAccount(userId) {
  if (!isTestAccountDoor) {
    try { isTestAccountDoor = require('../conversations/conversations').isTestAccount; } catch { isTestAccountDoor = () => false; }
  }
  return isTestAccountDoor(userId);
}

// In-progress decision locks: userId -> true. Prevents double-decision races
// when two staff click approve/deny on the same application simultaneously.
const decisionLocks = new Set();

// In-progress submit locks: prevents double-submit race on modal submission.
const submitLocks = new Set();

function accountAgeDays(user) {
  return Math.floor((Date.now() - user.createdAt.getTime()) / DAY_MS);
}

// ─── Application pre-link (Nov 5, 2026; type pick moved up front
// Nov 6, 2026) ──────────────────────────────────────────────────────
// Pending flow state: userId -> staged application. The stage starts
// at the panel button tap ('pick': the account type buttons shown
// before the form) and is dropped when the form is submitted, which
// persists the typed names and badge pick into the stored application
// answers, the record approval reads. In-memory only: if the bot
// restarts mid-flow the applicant simply reapplies.
const pendingApps = new Map();
const PENDING_TTL_MS = 15 * 60 * 1000;

function setPending(userId, state) {
  pendingApps.set(userId, { ...state, expiresAt: Date.now() + PENDING_TTL_MS });
}

function getPending(userId) {
  const p = pendingApps.get(userId);
  if (!p) return null;
  if (Date.now() > p.expiresAt) {
    pendingApps.delete(userId);
    return null;
  }
  return p;
}

// The shared RSN shape rule (src/membership.js, Dec 15, 2026):
// underscores and hyphens are legal in RuneScape names.
const { RSN_SHAPE } = require('../membership');
const layouts = require('../layouts');

// Parse the username(s) answer the way the approval nickname code
// does (commas and slashes), deduped case-insensitively, capped at 5.
function parseRsnList(raw) {
  const seen = new Set();
  const out = [];
  for (const piece of String(raw || '').split(/[,/]/)) {
    const name = piece.trim().replace(/\s+/g, ' ');
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
    if (out.length >= 5) break;
  }
  return out;
}

// Check every name on Wise Old Man. Returns found names (with the
// canonical spelling WOM holds), dropped names with a reason, and
// whether any lookup failed outright. A failed lookup never blocks
// the application: the name goes forward unverified and approval
// retries the check. statsFn is injectable for the smoke sim.
async function checkApplicationRsns(names, statsFn = getStats) {
  const found = [];
  const dropped = [];
  let lookupFailed = false;
  for (const typed of names) {
    if (!RSN_SHAPE.test(typed)) {
      dropped.push({ typed, reason: 'invalid' });
      continue;
    }
    let stats = null;
    try {
      stats = await statsFn(typed);
    } catch {
      stats = null;
    }
    if (stats && stats.notFound) {
      dropped.push({ typed, reason: 'notFound' });
      continue;
    }
    if (!stats) {
      lookupFailed = true;
      found.push({ typed, canonical: typed, verified: false });
      continue;
    }
    found.push({ typed, canonical: stats.displayName || stats.username || typed, verified: true });
  }
  return { found, dropped, lookupFailed };
}

function linkStateFieldText(linkState, droppedCount) {
  if (linkState === 'failsafe') return 'Fail safe: name not on Wise Old Man after two tries - let through unchecked';
  if (linkState === 'unchecked') return 'Unchecked: Wise Old Man unreachable at submit';
  if (linkState === 'partial') return `Partial: ${droppedCount} name(s) dropped at check`;
  return 'Links on approval';
}

// The staff ping for a young account at join (index.js GuildMemberAdd
// posts it to the staff log). Returns null when the account is at or
// past the 30 day mark. Pure and exported for the smoke checks.
function youngAccountFlag(user, nowMs = Date.now()) {
  const ageDays = Math.floor((nowMs - user.createdAt.getTime()) / DAY_MS);
  if (ageDays >= 30) return null;
  return {
    ageDays,
    text: `New account flagged: <@${user.id}> (${user.tag}). Discord account is ${ageDays} days old, under the 30 day mark. Flagged at join.`,
  };
}

function appTypes() {
  return config.recruit?.types || {};
}

// ─── Account type picks (Nov 6, 2026) ───────────────────────────────
// The type is picked with buttons BEFORE the form opens, and one pick
// covers every name in the application. 'auto' is the "Not sure" pick:
// it stores no badge, and approval resolves the type from Wise Old Man
// (the pre-Nov 6 AUTO semantics; group badges stay manual-only because
// Wise Old Man cannot tell a group iron from a main). Multiple types
// for alts are parked by the owner and are not built here.
const MODE_EMOJIS = (config.recruit && config.recruit.modeEmojis) || {};
const MODE_PICKS = [
  { id: 'ironman', label: 'Ironman', emoji: { id: MODE_EMOJIS.ironman, name: 'standard_iron' } },
  { id: 'hc', label: 'Hardcore Ironman', emoji: { id: MODE_EMOJIS.hc, name: 'hardcore_iron' } },
  { id: 'ult', label: 'Ultimate Ironman', emoji: { id: MODE_EMOJIS.ult, name: 'ultimate_iron' } },
  { id: 'gim', label: 'Group Ironman', emoji: { id: MODE_EMOJIS.gim, name: 'group_iron' } },
  { id: 'ugim', label: 'Unranked Group Ironman', emoji: { id: MODE_EMOJIS.ugim, name: 'unranked_iron' } },
  { id: 'hcgim', label: 'Hardcore Group Ironman', emoji: { id: MODE_EMOJIS.hcgim, name: 'hc_group_iron' } },
];

function buildModePick() {
  const rows = [new ActionRowBuilder(), new ActionRowBuilder()];
  MODE_PICKS.forEach((pick, i) => {
    const btn = new ButtonBuilder()
      .setCustomId(`apply:pick:${pick.id}`)
      .setLabel(pick.label)
      .setStyle(ButtonStyle.Secondary)
      .setEmoji(pick.emoji);
    rows[i < 3 ? 0 : 1].addComponents(btn);
  });
  rows[1].addComponents(
    new ButtonBuilder().setCustomId('apply:pick:auto').setLabel('Not sure').setStyle(ButtonStyle.Secondary)
  );
  return { content: 'What kind of iron are you?', components: rows };
}

function buildGuestKindPick() {
  const rc = config.recruit || {};
  const ironBtn = new ButtonBuilder()
    .setCustomId('apply:pickkind:ironman')
    .setLabel('Ironman')
    .setStyle(ButtonStyle.Secondary);
  if (rc.ironEmojiId) ironBtn.setEmoji({ id: rc.ironEmojiId, name: 'ironsworn' });
  const mainBtn = new ButtonBuilder()
    .setCustomId('apply:pickkind:main')
    .setLabel('Main')
    .setStyle(ButtonStyle.Secondary);
  if (rc.mainEmojiId) mainBtn.setEmoji({ id: rc.mainEmojiId, name: 'unbound' });
  return {
    content: 'What game mode do you play?',
    components: [new ActionRowBuilder().addComponents(ironBtn, mainBtn)],
  };
}

// The two pick screens as the apply flow shows them: through the
// layout store (src/layouts). Become a Member (tickets.js) re-points
// the raw builders' ids and applies its own surfaces. The mode pick
// can replace the kind pick in place, so both pin the style.
function modePickPayload() {
  return layouts.applyLayout('Application — Mode Pick', buildModePick(), { editsInPlace: true });
}
function guestKindPayload() {
  return layouts.applyLayout('Application — Guest Kind Pick', buildGuestKindPick(), { editsInPlace: true });
}

// The Ironman / Main tap, as 'iron' or 'main'. Member-track types
// carry it in the type itself; a guest carries it on the staged pick
// and it must survive to approval so the label (Iron Sworn / Unbound)
// can be granted. Null when no tap was staged (legacy guest panel).
function gameModeOf(type, staged) {
  if (type === 'iron' || type === 'main') return type;
  return staged && (staged.gameMode === 'iron' || staged.gameMode === 'main') ? staged.gameMode : null;
}

// The badge an application's names are stored with on submit. Main
// applications are main by definition. A typed application carries the
// pick like any other. Old stored 'unchecked' / 'failsafe' states keep
// no badge: the type pick never applied to those unverified names.
// Anything else is the up-front pick (null for "Not sure"), or null
// when no pick was staged (a panel posted before this flow shipped).
function recordBadgeFor(p) {
  if (p.linkState === 'unchecked' || p.linkState === 'failsafe') return null;
  if (p.type === 'main') return 'main';
  return p.badgePicked ? p.badge ?? null : null;
}

// The form modal (RSN, nickname, how heard) for an application type.
function buildFormModal(type, totalBracket) {
  const t = appTypes()[type];
  // customId: apply:modal:<type>:<bracket|none>  (keep under 100 chars)
  const modal = new ModalBuilder()
    .setCustomId(`apply:modal:${type}:${totalBracket || 'none'}`)
    .setTitle(`${t.label} Application`);
  for (const q of t.questions || []) {
    const input = new TextInputBuilder()
      .setCustomId(q.id)
      .setLabel(q.label)
      .setStyle(q.style === 'paragraph' ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setRequired(!!q.required)
      .setMaxLength(q.style === 'paragraph' ? 500 : 100);
    if (q.placeholder) input.setPlaceholder(q.placeholder);
    modal.addLabelComponents(labelForTextInput(input));
  }
  return modal;
}

// (member-join application channels removed 2026-10-11;
// users apply via the #apply-here panel — no join hook needed)

// ─── The Apply-Here panel (card style, Surface 11) ──────────────────
// The panel's words, single source: ruled word for word by the
// owner, Nov 28, 2026. The Member entry carries the Initiate emoji
// (the owner's pick, Nov 28, 2026); the Guest entry keeps its crown.
// buildPanelEmbed keeps the classic shape as the words' source (and
// for the title scan below); panelPayload reads its title and
// description back so the two forms can never drift.
const HOUSE_RED = 0xA31621;
const PANEL_TITLE = '⛧ Clan Application ⛧';

function buildPanelEmbed() {
  return new EmbedBuilder()
    .setTitle(PANEL_TITLE)
    .setDescription(
      `<:initiate:${config.recruit?.memberEmojiId}> **Member** - As a member you have access to our full Discord, WOM comps and a personalized profile on our website, and you're an official member in our CC.\n\n` +
        `<:guest:${config.recruit?.guestEmojiId}> **Guest** - As a guest you have access to our Discord, you can view our website, and you can guest in our CC.`
    )
    .setColor(ZAMORAK_RED);
}

function panelButtons() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('apply:type:member').setLabel('Join as Member').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId('apply:type:guest').setLabel('Join as Guest').setStyle(ButtonStyle.Danger)
  );
}

function panelPayload() {
  const json = buildPanelEmbed().toJSON();
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${json.title}`));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(json.description));
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(panelButtons());
  return { flags: MessageFlags.IsComponentsV2, components: [container] };
}

// A standing panel post carries the title either as its embed title
// (pre-style) or inside its container text (converted).
function carriesPanelTitle(message) {
  if ((message.embeds || []).some((e) => e.title === PANEL_TITLE)) return true;
  try {
    return JSON.stringify((message && message.components) || []).includes('Clan Application');
  } catch {
    return false;
  }
}

// Find the standing panel post when the record cannot point at it:
// the panel-messages record for this panel stood missing live (the
// Dec 24, 2026 health check's one paperwork gap), so the refresh
// resolves the post from the channel itself and seeds the record,
// the way the Repost panels door always did. Null when unreadable.
async function findPanelPost(channel, authorId) {
  try {
    const msgs = await channel.messages.fetch({ limit: 25 });
    if (!msgs) return null;
    for (const m of msgs.values()) {
      if (authorId && m.author && m.author.id !== authorId) continue;
      if (carriesPanelTitle(m)) return m;
    }
  } catch { /* unreadable channel: no panel found */ }
  return null;
}

// Posts the application panel to a channel, or refreshes the
// standing one. Used by setupApplications and by the Owner Controls
// Repost panels flow (repostApplicationPanel below) for the
// #apply-here channel. A converted post edits in place; a pre-style
// post is replaced once (Discord sets the new style at creation,
// never by edit): the new post goes up, the record repoints to it,
// a pin carries, and only then is the old post deleted. A transient
// fetch error on the recorded post posts nothing, so a refresh can
// never duplicate the panel.
async function postApplicationPanel(channel) {
  try {
    const key = `applications:${channel.id}`;
    // The owner's stored layout (src/layouts) posts in place of the
    // built-in panel when one stands and passes the payload check.
    const payload = layouts.applyPanelLayout('Apply-Here', panelPayload());
    let existing = null;
    const rec = recordFor(key);
    if (rec && rec.channelId === channel.id && rec.messageId) {
      const res = await safeFetchResult(channel.messages.fetch(rec.messageId), 'recruit panel fetch');
      if (res.error && !res.gone) return null;
      if (res.value) existing = res.value;
    }
    if (!existing) {
      const authorId = channel.client && channel.client.user ? channel.client.user.id : null;
      existing = await findPanelPost(channel, authorId);
      if (existing) seedRecord(key, channel.id, existing.id);
    }
    if (existing && isCardStyle(existing)) {
      await existing.edit(payload);
      return existing;
    }
    if (existing) {
      const sent = await channel.send(payload).catch(() => null);
      if (!sent) return null;
      setRecord(key, channel.id, sent.id);
      if (existing.pinned) await sent.pin().catch(() => {});
      await existing.delete().catch(() => {});
      return sent;
    }
    const sent = await channel.send(payload).catch(() => null);
    if (sent) setRecord(key, channel.id, sent.id);
    return sent;
  } catch (e) {
    console.error("[recruit.js] Non-fatal error:", e.message);
    return null;
  }
}

// Repost-panels door (Dec 14, 2026): refresh the application panel
// in its home channel (#apply-here, config.channels.applyHere).
// postApplicationPanel resolves the standing post itself now (the
// record first, then the channel scan with the record seeded), so
// the refresh edits it in place instead of posting a duplicate.
async function repostApplicationPanel(guild) {
  const channelId = config.channels && config.channels.applyHere;
  if (!channelId || !guild) return false;
  const channel = guild.channels.cache.get(channelId)
    || await guild.channels.fetch(channelId).catch(() => null);
  if (!channel) return false;
  await postApplicationPanel(channel);
  return true;
}

async function setupApplications(interaction) {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
    await interaction.reply({ content: 'Staff only.', ephemeral: true });
    return;
  }
  await interaction.deferReply({ ephemeral: true });
  const channel = interaction.channel;
  await postApplicationPanel(channel);
  await interaction.editReply(`Application panel posted/refreshed in ${channel}.`);
}

async function showApplicationModal(interaction, type, totalBracket) {
  const t = appTypes()[type];
  if (!t) return;
  await interaction.showModal(buildFormModal(type, totalBracket));
}

async function handleModalSubmit(interaction) {
  // customId: apply:modal:<type>:<bracket|none> OR apply:denyreasonmodal:<userId>:<type>:<bracket>
  const parts = interaction.customId.split(':');
  if (parts[0] !== 'apply') return;

  // Deny-with-reason modal from staff
  if (parts[1] === 'denyreasonmodal') {
    return handleDenyReasonSubmit(interaction);
  }

  if (parts[1] !== 'modal') return;

  // Prevent multiple submissions (in-memory lock for race between check and write)
  const submitKey = `submit:${interaction.user.id}`;
  if (submitLocks.has(submitKey)) {
    await interaction.reply({ content: 'Your application is already being submitted.', ephemeral: true }).catch(() => {});
    return;
  }
  submitLocks.add(submitKey);
  try {
  // Prevent multiple submissions
  if (store.isApplicationSubmitted(interaction.guildId, interaction.user.id)) {
    await interaction.reply({ content: 'You already have an application in. Staff will get to it.', ephemeral: true }).catch((e) => console.error("[recruit.js] Non-fatal error:", e.message));
    return;
  }

  const [, , type, bracket] = parts;
  const types = appTypes();
  const t = types[type];
  if (!t) return;

  const answers = {};
  for (const q of t.questions || []) {
    answers[q.id] = interaction.fields.getTextInputValue(q.id);
  }

  // The account type pick was staged at the panel tap, before this
  // form opened. A missing stage (a panel posted before this flow
  // shipped, or an expired pick) leaves the badge unset for staff.
  const staged = getPending(interaction.user.id);
  const badgePicked = type !== 'main' && !!staged && staged.stage === 'pick' && staged.type === type && !!staged.badgePicked;
  const pickedBadge = badgePicked ? staged.badge ?? null : null;
  const gameMode = gameModeOf(type, staged && staged.stage === 'pick' && staged.type === type ? staged : null);

  await interaction.deferReply({ ephemeral: true });

  const rc = config.recruit;
  const forum = interaction.guild.channels.cache.get(rc.applicationsChannelId);
  if (!forum || forum.type !== ChannelType.GuildForum) {
    await interaction.editReply('Applications are not open right now. Tell staff.');
    return;
  }

  // No Wise Old Man gate: the application goes out now with the names
  // exactly as typed. The record keeps linkState 'typed'; approval
  // looks the names up then. The name check runs after the send, off
  // the applicant's path (checkNamesInBackground).
  const names = parseRsnList(answers.rsn);
  const p = {
    userId: interaction.user.id,
    guildId: interaction.guildId,
    type,
    bracket: bracket || 'none',
    answers,
    badge: pickedBadge,
    badgePicked,
    gameMode,
    found: names.map((name) => ({ typed: name, canonical: name, verified: false })),
    dropped: [],
    linkState: 'typed',
  };
  const badge = recordBadgeFor(p);
  const record = {
    ...answers,
    gameMode,
    rsn: names.join(', '),
    prelink: {
      names: names.map((name) => ({ name, badge })),
      linkState: 'typed',
      dropped: [],
    },
  };
  p.record = record;
  store.setApplicationAnswers(interaction.guildId, interaction.user.id, record);
  pendingApps.delete(interaction.user.id);
  const sent = await finalizeApplication(interaction, p);
  if (sent) {
    checkNamesInBackground(interaction.client, interaction.user.id, answers.rsn, names).catch((e) =>
      console.error('[recruit.js] Non-fatal error:', e.message)
    );
  }
  } finally {
    submitLocks.delete(submitKey);
  }
}

// Background name check, after the application is sent. Names dropped
// as notFound or invalid become ONE WOM Sync panel case for the
// applicant (the panel pings only the owner). lookupFailed names count
// as nothing, and nothing dropped files nothing. Never throws.
async function checkNamesInBackground(client, userId, typed, names, statsFn) {
  try {
    if (!names.length) return false;
    const check = await checkApplicationRsns(names, statsFn);
    if (!check.dropped.length) return false;
    const { addApplicantNameCase } = require('../wom-sync/wom-sync-alerts');
    return await addApplicantNameCase(client, {
      userId,
      typed: String(typed || ''),
      names: check.dropped.map((d) => d.typed),
    });
  } catch (e) {
    console.error('[recruit] background name check failed:', e.message);
    return false;
  }
}

// Ironman / Main tap, before the form (both tracks). Ironman leads to
// the kind-of-iron pick screen; Main completes the pick and opens the
// form modal. On the member track the tap sets the type to iron or
// main (so thread titles and stats are unchanged); a guest stays type
// guest and keeps the tap as gameMode for the label at approval.
async function handleGuestKindPick(interaction, pick) {
  const p = getPending(interaction.user.id);
  // A member-track tap rewrites p.type to iron / main before the modal
  // opens, so the original track is kept in p.track. A re-tap after the
  // applicant dismissed the form is the same step and must reopen it.
  const track = p && p.track ? p.track : p && p.type;
  const sameStep = !!p && (p.type === track || (track === 'member' && (p.type === 'iron' || p.type === 'main')));
  if (!p || p.stage !== 'pick' || (track !== 'guest' && track !== 'member') || !sameStep) {
    await interaction.reply({ content: 'That step timed out. Start again from the application panel.', ephemeral: true }).catch(() => {});
    return;
  }
  if (pick !== 'ironman' && pick !== 'main') return;
  p.track = track;
  p.gameMode = pick === 'ironman' ? 'iron' : 'main';
  if (track === 'member') p.type = p.gameMode;
  if (pick === 'ironman') {
    p.pickStage = 'flavour';
    setPending(interaction.user.id, p);
    await interaction.update(modePickPayload()).catch((e) => console.error("[recruit.js] Non-fatal error:", e.message));
    return;
  }
  p.badge = 'main';
  p.badgePicked = true;
  setPending(interaction.user.id, p);
  await showApplicationModal(interaction, p.type, null);
}

// Kind-of-iron pick, before the form (iron applications directly,
// guests after the Ironman kind pick). The pick interaction itself
// opens the form modal, which Discord allows from a button click.
async function handleModePick(interaction, pick) {
  const p = getPending(interaction.user.id);
  if (!p || p.stage !== 'pick' || (p.type !== 'iron' && p.type !== 'guest')) {
    await interaction.reply({ content: 'That step timed out. Start again from the application panel.', ephemeral: true }).catch(() => {});
    return;
  }
  const badge = pick === 'auto' ? null : pick;
  if (badge !== null && !BADGES.some((b) => b.id === badge)) return;
  p.badge = badge;
  p.badgePicked = true;
  setPending(interaction.user.id, p);
  await showApplicationModal(interaction, p.type, null);
}

// The review card's words, single source: buildReviewEmbed keeps
// the classic shape (the answer lines, the User / Account age /
// Link state fields, the house red sidebar — the orange under-30
// flip is gone); reviewCardPayload reads its words back into the
// card style so the two forms can never drift. The classic post's
// embed timestamp becomes a small subtext line at the foot of the
// frame, the Event Calendar's shape (Surface 10).
function buildReviewEmbed({ userTag, userId, typeLabel, questions, answers, ageDays, ageOk, minAgeDays, linkState, droppedCount }) {
  const lines = [`**Application type:** ${typeLabel}`];
  for (const q of questions || []) {
    // Truncate answers to prevent embed overflow (description limit 4096)
    const answer = String((answers || {})[q.id] || '').slice(0, 500);
    lines.push(`**${q.label}:** ${answer}`);
  }
  return new EmbedBuilder()
    .setTitle(`Application - ${userTag}`)
    .setDescription(lines.join('\n').slice(0, 4000))
    .addFields(
      {
        name: 'User',
        value: `<@${userId}> (${userTag})`,
      },
      {
        name: 'Account age',
        value: ageOk ? `✅ ${ageDays} days (meets ${minAgeDays}-day minimum)` : `⚠️ **${ageDays} days** - under the ${minAgeDays}-day minimum`,
      },
      {
        name: 'Link state',
        value: linkStateFieldText(linkState, droppedCount),
      }
    )
    .setColor(ZAMORAK_RED)
    .setTimestamp();
}

function reviewButtons(userId, type, bracket) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`apply:approve:${userId}:${type}:${bracket || 'none'}`).setLabel('Accept').setStyle(ButtonStyle.Danger).setEmoji('✅'),
    new ButtonBuilder().setCustomId(`apply:denyreason:${userId}:${type}:${bracket || 'none'}`).setLabel('Deny With Reason').setStyle(ButtonStyle.Secondary).setEmoji('📝'),
    new ButtonBuilder().setCustomId(`apply:deny:${userId}:${type}:${bracket || 'none'}`).setLabel('Deny').setStyle(ButtonStyle.Danger).setEmoji('✖️')
  );
}

// The review card goes out through the layout store (src/layouts,
// "Application Review Card"), its slots read back off the same
// embed the built card shows. The pack template's one question
// line carries every answer line ([Question] the first label,
// [Answer] its answer and every line after it, so the text reads
// exactly as the built card's). It pictures an account that meets
// the age minimum, so an under-age account keeps the built card
// and its warning. The decision stamp (stampedCardPayload) edits
// whatever card was posted, stored or built, in its own style.
function reviewCardSlots(json, userId, type, bracket) {
  const field = (name) => ((json.fields || []).find((f) => f && f.name === name) || {}).value;
  const lines = String(json.description || '').split('\n');
  const slots = {
    'Member name': String(json.title || '').replace(/^Application - /, ''),
    'Application type': type,
    'User ID': String(userId),
    'Link state': field('Link state'),
    Bracket: bracket || 'none',
  };
  const ageDays = /(\d+) days/.exec(String(field('Account age') || ''));
  if (ageDays) slots.Count = Number(ageDays[1]);
  // The type's display label stands in the card's words; the routing
  // key ([Application type], filled above) stays in the button ids.
  const typeLine = /^\*\*Application type:\*\* ?(.+)$/.exec(lines[0] || '');
  if (typeLine) slots['Application type label'] = typeLine[1].trim();
  const minDays = /(\d+)-day minimum/.exec(String(field('Account age') || ''));
  if (minDays) slots['Minimum days'] = Number(minDays[1]);
  const first = /^\*\*(.+?):\*\* ?([\s\S]*)$/.exec(lines[1] || '');
  if (first) {
    slots.Question = first[1];
    slots.Answer = [first[2], ...lines.slice(2)].join('\n');
  }
  const ms = json.timestamp ? new Date(json.timestamp).getTime() : NaN;
  if (Number.isFinite(ms)) slots.Timestamp = Math.floor(ms / 1000);
  for (const k of Object.keys(slots)) if (slots[k] === undefined) delete slots[k];
  return slots;
}

function reviewCardPayload(embed, userId, type, bracket) {
  const built = builtReviewCardPayload(embed, userId, type, bracket);
  const json = embed.toJSON();
  if (String(((json.fields || []).find((f) => f && f.name === 'Account age') || {}).value || '').startsWith('⚠️')) return built;
  return layouts.applyLayout('Application Review Card', built, {
    // Stamped in place on the decision.
    editsInPlace: true,
    slots: reviewCardSlots(json, userId, type, bracket),
  });
}

function builtReviewCardPayload(embed, userId, type, bracket) {
  const json = embed.toJSON();
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${json.title}`));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(json.description));
  for (const f of json.fields || []) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`**${f.name}**\n${f.value}`));
  }
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(reviewButtons(userId, type, bracket));
  if (json.timestamp) {
    const unix = Math.floor(new Date(json.timestamp).getTime() / 1000);
    if (Number.isFinite(unix)) {
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# <t:${unix}:R>`));
    }
  }
  return { flags: MessageFlags.IsComponentsV2, components: [container] };
}

// The decision stamp, in whichever style the starter stands in.
// A converted starter keeps its words as container text: the
// verdict fields land as labelled blocks where the divider stood,
// the decision buttons come off, and the submit-time line stays at
// the foot. A pre-style starter (an application submitted before
// the card-style deploy and decided after) is stamped the classic
// way, so no standing card is stranded by the conversion.
function stampedCardPayload(componentsJson, fields) {
  const raw = Array.isArray(componentsJson) ? componentsJson[0] : null;
  if (!raw || typeof raw !== 'object') return null;
  const container = JSON.parse(JSON.stringify(raw));
  let comps = (container.components || []).filter((c) => c && c.type !== 1);
  const verdict = (fields || []).map((f) => ({ type: 10, content: `**${f.name}**\n${f.value}` }));
  const sepIdx = comps.findIndex((c) => c.type === 14);
  if (sepIdx >= 0) comps.splice(sepIdx, 0, ...verdict);
  else comps.push(...verdict);
  while (comps.length && comps[comps.length - 1].type === 14) comps.pop();
  container.components = comps;
  return { flags: MessageFlags.IsComponentsV2, components: [container] };
}

async function stampStarterCard(starter, fields) {
  if (!starter) return;
  if (starter.embeds && starter.embeds.length > 0) {
    const updated = EmbedBuilder.from(starter.embeds[0]);
    for (const f of fields || []) updated.addFields(f);
    await starter.edit({ embeds: [updated], components: [] });
    return;
  }
  const json = typeof starter.toJSON === 'function' ? (starter.toJSON() || {}).components : starter.components;
  const payload = stampedCardPayload(json, fields);
  if (payload) await starter.edit(payload);
}

// Final step of the flow: the forum thread staff review, carrying the
// same card as before plus the Link state field.
async function finalizeApplication(interaction, p) {
  const t = appTypes()[p.type] || {};
  const guild = interaction.guild;
  const rc = config.recruit;
  const forum = guild.channels.cache.get(rc.applicationsChannelId);
  if (!forum || forum.type !== ChannelType.GuildForum) {
    await interaction.editReply({ content: 'Applications are not open right now. Tell staff.', components: [] }).catch(() => {});
    return false;
  }

  const ageDays = accountAgeDays(interaction.user);
  const ageOk = ageDays >= (rc.minAccountAgeDays || 30);
  const embed = buildReviewEmbed({
    userTag: interaction.user.tag,
    userId: interaction.user.id,
    typeLabel: t.label,
    questions: t.questions || [],
    answers: p.answers,
    ageDays,
    ageOk,
    minAgeDays: rc.minAccountAgeDays,
    linkState: p.linkState,
    droppedCount: p.dropped.length,
  });
  const payload = reviewCardPayload(embed, interaction.user.id, p.type, p.bracket);

  // Anti-spoof: user ID is unspoofable, username alone can impersonate staff
  const threadName = `${t.label} App from ${interaction.user.username} [${interaction.user.id}]`;
  const thread = await forum.threads
    .create({
      name: threadName.slice(0, 100),
      message: payload,
      reason: `Application from ${interaction.user.tag}`,
    })
    .catch(() => null);

  if (thread) {
    // Forum posts have no deletable thread notification (the post IS
    // the thread); the helper's guards make this a safe no-op there,
    // called so every thread site follows the same rule.
    await deleteThreadNotification(forum, thread);
    // Mark this application as submitted as soon as the thread exists,
    // before the card renders, so a second Confirm tap or a fresh panel
    // start during the render cannot open a duplicate thread.
    store.setApplicationSubmitted(interaction.guildId, interaction.user.id);
    // Stamp the thread on the record (Dec 9, 2026): if a second
    // thread for this applicant ever appears, the decision handlers
    // can tell the live one from the stale one instead of both
    // threads silently sharing one answers record.
    store.setApplicationChannel(interaction.guildId, interaction.user.id, thread.id);
    // Auto-mark (Dec 22, 2026): a fresh application post carries the
    // forum's New tag; the decision swaps it when it completes.
    // Never throws, never blocks the application.
    await require('./app-tags').applyApplicationTag(thread, 'new');
    // Staff ping on new applications: the Doorman role mention
    // notifies whoever holds door duty (the first staff role is
    // the fallback when no ping role is configured). A test
    // account's application posts the same line with no ping at
    // all (Dec 26, 2026): the words stand, nobody is notified.
    const pingRoleId = config.tickets.applyPingRoleId || config.roles.staff[0];
    await thread.send({
      content: `<@&${pingRoleId}> New ${t.label} application from ${interaction.user}.`,
      allowedMentions: isTestAccount(interaction.user.id)
        ? { parse: [] }
        : { users: [interaction.user.id], roles: [pingRoleId] },
    }).catch((e) => console.error("[recruit.js] Non-fatal error:", e.message));
    // Skills card in the thread as soon as the application lands
    // (Nov 28, 2026: at submit, not on approval). Silent on
    // any failure; must never block the application.
    try {
      const cardRsn = p.answers && p.answers.rsn ? String(p.answers.rsn).split(/[,/]/)[0].trim() : '';
      if (cardRsn) {
        const cardFile = await require('../cards/showoff').skillsCardAttachment(cardRsn);
        if (cardFile) {
          await thread.send({ files: [cardFile], allowedMentions: { parse: [] } });
        } else {
          console.log(`[recruit.js] Skills card skipped for ${interaction.user.id}: no card`);
        }
      }
    } catch (e) {
      console.log(`[recruit.js] Skills card skipped for ${interaction.user.id}: ${e.message}`);
    }
    // PvM card right after the skills card (Nov 28, 2026):
    // top 5 bosses and the six raid boxes for the same RSN.
    // Silent on any failure; must never block the application.
    try {
      const cardRsn = p.answers && p.answers.rsn ? String(p.answers.rsn).split(/[,/]/)[0].trim() : '';
      if (cardRsn) {
        const pvmFile = await require('../cards/showoff').pvmCardAttachment(cardRsn);
        if (pvmFile) {
          await thread.send({ files: [pvmFile], allowedMentions: { parse: [] } });
        } else {
          console.log(`[recruit.js] PvM card skipped for ${interaction.user.id}: no card`);
        }
      }
    } catch (e) {
      console.log(`[recruit.js] PvM card skipped for ${interaction.user.id}: ${e.message}`);
    }
    await interaction.editReply({ content: 'Application sent. Staff will review it.', components: [] }).catch((e) => console.error("[recruit.js] Non-fatal error:", e.message));
  } else {
    await interaction.editReply({ content: 'Could not open your application thread. Tell staff.', components: [] }).catch((e) => console.error("[recruit.js] Non-fatal error:", e.message));
  }
  return !!thread;
}

// isStaff imported from utils.js

// B16: the decision is recorded in applications.json (per thread, under a
// reserved "__decided" key in the guild's record) and checked there before
// acting. The thread-name check stays as a backup signal only. The record
// is per thread, not per applicant: the application record itself is
// cleared on a decision so the member can reapply (ruling 2026-11-21).
// The whole store moves through the store door now (Stage 4):
// getApplicationsData has this reader's exact policy (a missing
// file reads as empty, anything else throws).
function readAppsData() {
  return store.getApplicationsData();
}

function isThreadDecided(guildId, thread) {
  if (!thread || !thread.isThread()) return false;
  try {
    const data = readAppsData();
    if (data[guildId] && data[guildId].__decided && data[guildId].__decided[thread.id]) return true;
  } catch (err) {
    console.error('[recruit] decision record unreadable, using the thread name only:', err.message);
  }
  return / - (Approved|Denied)/.test(thread.name);
}

function markThreadDecided(guildId, thread, decision, byId) {
  if (!thread || !thread.isThread()) return;
  try {
    const data = readAppsData();
    data[guildId] ??= {};
    data[guildId].__decided ??= {};
    data[guildId].__decided[thread.id] = { decision, by: byId, at: Date.now() };
    store.saveApplicationsData(data);
  } catch (err) {
    console.error('[recruit] could not record the decision:', err.message);
  }
}

// Mark a decision as fully completed (Dec 9, 2026): the startup
// recovery treats any decided mark without this flag as a decision
// the bot died in the middle of, and re-opens it for staff.
function markThreadDecisionDone(guildId, thread) {
  if (!thread || !thread.isThread()) return;
  let decision = null;
  try {
    const data = readAppsData();
    const mark = data[guildId] && data[guildId].__decided && data[guildId].__decided[thread.id];
    if (!mark) return;
    mark.done = true;
    decision = mark.decision;
    store.saveApplicationsData(data);
  } catch (err) {
    console.error('[recruit] could not complete the decision mark:', err.message);
  }
  // Auto-mark (Dec 22, 2026): every decision path completes here, so
  // this is the one place the forum tag swaps to match the verdict
  // (approve -> Approved, deny -> Denied; superseded has no tag).
  // Fire-and-forget: the helper never throws and never blocks.
  if (decision) require('./app-tags').applyApplicationTag(thread, decision);
}

// Two threads, one record (Dec 9, 2026): an application record now
// carries the thread it was submitted in. A decision attempted from
// any OTHER thread for the same applicant is a stale duplicate:
// close that thread as superseded and point staff at the live one,
// without touching the record, the stats, or the applicant. (Before
// tonight both threads decided against the same answers record and
// the loser stranded it - another /reset-application rescue.)
// Returns true when this thread was superseded. Never throws.
async function supersedeStaleThread(interaction, thread, userId) {
  try {
    const app = store.getApplicationFull(interaction.guildId, userId);
    if (!app || !app.channelId || !thread || typeof thread.isThread !== 'function' || !thread.isThread()) return false;
    if (app.channelId === thread.id) return false;
    markThreadDecided(interaction.guildId, thread, 'superseded', interaction.user.id);
    markThreadDecisionDone(interaction.guildId, thread);
    const base = thread.name.replace(/ - (Approved|Denied|Superseded)$/, '');
    await thread.setName(`${base} - Superseded`.slice(0, 100)).catch((e) => console.error('[recruit.js] Non-fatal error:', e.message));
    await thread.setLocked(true).catch((e) => console.error('[recruit.js] Non-fatal error:', e.message));
    await thread.setArchived(true).catch((e) => console.error('[recruit.js] Non-fatal error:', e.message));
    await interaction.editReply(`This thread is a duplicate. The live application for <@${userId}> is in <#${app.channelId}> - decide it there. This thread is closed.`);
    return true;
  } catch (err) {
    console.error('[recruit] stale-thread check failed:', err.message);
    return false;
  }
}

// Startup recovery (Dec 9, 2026): a decision marks its thread BEFORE
// doing the work, so a crash mid-decision used to strand the
// application - thread marked decided, no roles, no standing, the
// record still submitted, re-apply blocked. That stranding was one
// of the things /reset-application existed to rescue. Now the mark
// carries a completion flag; at startup, any mark without it whose
// thread never got its verdict name is cleared and staff are told
// in the thread to decide again. Returns the count recovered.
async function recoverIncompleteDecisions(client) {
  try {
    if (!client) return 0;
    const guildId = config.guildId;
    const data = readAppsData();
    const decided = (data[guildId] && data[guildId].__decided) || {};
    let recovered = 0;
    for (const [threadId, mark] of Object.entries(decided)) {
      if (!mark || mark.done === true) continue;
      const thread = await client.channels.fetch(threadId).catch(() => null);
      if (!thread || typeof thread.isThread !== 'function' || !thread.isThread()) continue;
      if (/ - (Approved|Denied)/.test(thread.name)) continue; // the verdict landed; only the flag is missing
      clearThreadDecided(guildId, thread);
      await thread.send('The decision on this application did not finish before the bot restarted, so it has not been recorded. Use the buttons on the application above to decide it again.').catch(() => {});
      recovered++;
    }
    if (recovered) console.log(`[recruit] recovered ${recovered} incomplete application decision(s)`);
    return recovered;
  } catch (err) {
    console.error('[recruit] decision recovery failed:', err.message);
    return 0;
  }
}

// An applicant who leaves the server (Dec 9, 2026): their open
// application closes itself - record removed (so a later rejoin can
// apply fresh), the WOM applicant case cleared, and the thread
// stamped Denied (left) and closed. Approved members keep their
// record on leave (Become a Member reads it); the leaver cleanup's
// day-7 close drops it if they never come back. Never throws.
async function handleApplicantLeave(client, member) {
  try {
    if (!member || !member.id) return false;
    const guildId = (member.guild && member.guild.id) || config.guildId;
    const app = store.getApplicationFull(guildId, member.id);
    // The one open-application rule (src/applications/application-open.js): a
    // decided application is not open, even when the person holds
    // no membership record (an approved Friend of the Clan).
    const openCtx = {
      standing: store.getMembership(guildId) || {},
      decidedThreads: store.getDecidedThreads(guildId),
      decisions: store.getApplicationStats(guildId),
    };
    if (!isOpenApplication(member.id, app, openCtx)) return false;
    store.removeApplication(guildId, member.id);
    // The applicant case clear is a member.left subscriber now
    // (Dec 23, 2026, fix-all round 2): this departure announces
    // the event and src/events.js runs the clear.
    await events.emit('member.left', { client, guild: member.guild || null, userId: member.id, via: 'leave' });
    if (app.channelId && client) {
      const thread = await client.channels.fetch(app.channelId).catch(() => null);
      if (thread && typeof thread.isThread === 'function' && thread.isThread()) {
        markThreadDecided(guildId, thread, 'deny', null);
        markThreadDecisionDone(guildId, thread);
        const base = thread.name.replace(/ - (Approved|Denied)$/, '');
        await thread.setName(`${base} - Denied (left)`.slice(0, 100)).catch(() => {});
        await thread.setLocked(true).catch(() => {});
        await thread.setArchived(true).catch(() => {});
      }
    }
    console.log(`[recruit] open application closed for departed applicant ${member.id}`);
    return true;
  } catch (err) {
    console.error('[recruit] applicant leave handling failed:', err.message);
    return false;
  }
}

// Undo markThreadDecided when the decision work threw, so staff can
// retry from the buttons.
function clearThreadDecided(guildId, thread) {
  if (!thread || !thread.isThread()) return;
  try {
    const data = readAppsData();
    if (data[guildId] && data[guildId].__decided && data[guildId].__decided[thread.id]) {
      delete data[guildId].__decided[thread.id];
      store.saveApplicationsData(data);
    }
  } catch (err) {
    console.error('[recruit] could not clear the decision mark:', err.message);
  }
}

// Clears the mark and tells staff in the thread reply that the
// decision failed, after a throw that came after the mark.
async function reportDecisionFailure(interaction, thread, err) {
  console.error('[recruit] decision failed, mark cleared:', err && err.message);
  clearThreadDecided(interaction.guildId, thread);
  await interaction.editReply('That decision failed before it finished, so it has not been recorded. Use the buttons to try again.').catch((e) => console.error('[recruit.js] Non-fatal error:', e.message));
}

async function handleDenyReasonPrompt(interaction) {
  // customId: apply:denyreason:<userId>:<type>:<bracket>
  const [, , userId, type, bracket] = interaction.customId.split(':');
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'Staff only.', ephemeral: true });
    return;
  }
  // Same guards as handleDecision: don't even open the modal when another
  // staff member is deciding this application or it was already decided.
  if (decisionLocks.has(`decision:${userId}`)) {
    await interaction.reply({ content: 'Someone else is already handling this application.', ephemeral: true });
    return;
  }
  const thread = interaction.channel;
  if (isThreadDecided(interaction.guildId, thread)) {
    await interaction.reply({ content: 'This application was already decided.', ephemeral: true });
    return;
  }
  const modal = new ModalBuilder()
    .setCustomId(`apply:denyreasonmodal:${userId}:${type}:${bracket || 'none'}`)
    .setTitle('Deny with Reason');
  modal.addLabelComponents(
    labelForTextInput(
      new TextInputBuilder()
        .setCustomId('reason')
        .setLabel('Reason for denial')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMaxLength(500)
    )
  );
  await interaction.showModal(modal);
}

async function handleDenyReasonSubmit(interaction) {
  // customId: apply:denyreasonmodal:<userId>:<type>:<bracket>
  const [, , userId, type, bracket] = interaction.customId.split(':');
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'Staff only.', ephemeral: true });
    return;
  }
  // Same race + idempotency guards as handleDecision: a deny-with-reason
  // submitted after another staff member already decided must do nothing.
  const lockKey = `decision:${userId}`;
  if (decisionLocks.has(lockKey)) {
    await interaction.reply({ content: 'Someone else is already handling this application.', ephemeral: true });
    return;
  }
  const thread = interaction.channel;
  if (isThreadDecided(interaction.guildId, thread)) {
    await interaction.reply({ content: 'This application was already decided.', ephemeral: true });
    return;
  }
  decisionLocks.add(lockKey);
  let marked = false;
  try {
  const reason = interaction.fields.getTextInputValue('reason');
  // Reuse handleDecision by faking a deny interaction customId, then add reason
  await interaction.deferReply({ ephemeral: true });
  if (await supersedeStaleThread(interaction, thread, userId)) return;
  markThreadDecided(interaction.guildId, thread, 'deny', interaction.user.id);
  marked = true;
  const guild = interaction.guild;
  const target = await guild.members.fetch(userId).catch(() => null);
  const types = appTypes();
  const t = types[type] || {};

  if (thread && thread.isThread()) {
    const base = thread.name.replace(/ - (Approved|Denied)$/, '');
    await thread.setName(`${base} - Denied`.slice(0, 100)).catch((e) => console.error("[recruit.js] Non-fatal error:", e.message));
    try {
      const starter = await thread.fetchStarterMessage().catch(() => null);
      if (starter) {
        await stampStarterCard(starter, [
          { name: 'Denied', value: `by ${interaction.user.tag}` },
          { name: 'Reason', value: reason },
        ]).catch((e) => console.error("[recruit.js] Non-fatal error:", e.message));
      }
    } catch {}
    await thread.setLocked(true).catch((e) => console.error("[recruit.js] Non-fatal error:", e.message));
    await thread.setArchived(true).catch((e) => console.error("[recruit.js] Non-fatal error:", e.message));
  }

  // DM the applicant with the reason. A failed DM is told to the
  // deciding staff member (fix pass): it used to vanish into the
  // log, so staff believed the applicant had been told when they
  // had not (closed DMs, or they already left).
  let dmFailed = false;
  if (target) {
    await target.send(`Your **${t.label || type}** application to **${guild.name}** was denied.\n\nReason: ${reason}`)
      .catch((e) => { console.error("[recruit.js] Non-fatal error:", e.message); dmFailed = true; });
  }

  // Record for the Apply stats button (same as handleDecision)
  const appData = store.getApplicationFull(interaction.guildId, userId);
  store.recordApplicationDecision(interaction.guildId, {
    userId,
    type: type || 'unknown',
    decision: 'deny',
    decidedBy: interaction.user.id,
    submittedAt: appData?.submittedAt || null,
  });

  // Same reapply rule as a plain deny (ruling 2026-11-21): clear the
  // application record so the submitted flag does not strand them.
  store.removeApplication(guild.id, userId);
  // Announce the decision (Stage 6): the WOM applicant case clear
  // runs as a subscriber in src/events.js.
  await events.emit('application.decided', {
    client: interaction.client, guild, userId, type, decision: 'deny', target,
  });
  markThreadDecisionDone(interaction.guildId, thread);

  await interaction.editReply(dmFailed
    ? `Denied <@${userId}> with reason. The reason DM could not be delivered (their DMs are closed, or they have left).`
    : `Denied <@${userId}> with reason.`);
  } catch (err) {
    if (!marked) throw err;
    await reportDecisionFailure(interaction, thread, err);
  } finally {
    decisionLocks.delete(lockKey);
  }
}

// Approval pre-link: link the application's confirmed names and set
// their stated types. A name verified to another member is skipped,
// never stolen. An application stored as typed (current flow) or
// unchecked / failsafe (older ones) gets a fresh lookup per name here. Failures
// are collected, logged, and reported to staff in the thread; they
// never fail the approval itself.
async function runApprovalPrelink(client, target, appAnswers) {
  const result = { attempted: false, linked: [], failed: [] };
  const pre = appAnswers && appAnswers.prelink;
  if (!pre || !Array.isArray(pre.names) || !pre.names.length) return result;
  result.attempted = true;
  const userId = target.id;
  const fail = (rsn, reason) => {
    console.error(`[recruit-prelink] link failed for ${userId}: ${rsn} (${reason})`);
    result.failed.push({ rsn, reason });
  };
  for (const item of pre.names) {
    const rsn = item.name;
    try {
      if (pre.linkState === 'typed' || pre.linkState === 'unchecked' || pre.linkState === 'failsafe') {
        const stats = await getStats(rsn).catch(() => null);
        if (!stats || stats.notFound) {
          fail(rsn, stats && stats.notFound ? 'not found on Wise Old Man' : 'Could not reach Wise Old Man');
          continue;
        }
      }
      const owner = verifiedOwnerOf(rsn);
      if (owner && owner !== userId) {
        fail(rsn, 'verified to another member');
        continue;
      }
      // Any other holder counts too (fix pass): the check used to
      // stop at verified ownership, so a name another member had
      // plain-linked since this application was submitted landed on
      // both lists. A claimed name is claimed, verified or not.
      const holder = otherLinkHolderOf(rsn, userId);
      if (holder) {
        fail(rsn, 'already linked to another member');
        continue;
      }
      addRsn(userId, rsn);
      if (item.badge) setStatedBadge(userId, rsn, item.badge);
      result.linked.push(rsn);
    } catch (e) {
      console.error(`[recruit-prelink] link write failed for ${userId}: ${rsn} (${e.message})`);
      result.failed.push({ rsn, reason: 'link write failed' });
    }
  }
  if (result.linked.length) {
    // The primary name is the first one the applicant listed.
    setActiveRsn(userId, pre.names[0].name);
    if (pre.names.some((n) => n.badge)) {
      await syncModeRoles(client, userId).catch((e) => console.error('[recruit-prelink] mode role sync failed:', e.message));
    }
  }
  return result;
}

// Who gets pinged on a decision log post: no role, on any decision.
// The post names the decided-on member and who decided, and the
// member's own mention is the only one. Member approvals used to lead
// with the Inquisitor role from config.tickets.acceptPingRoleId
// (owner ruling, Dec 17, 2026: ping them when new members get
// accepted); the owner reversed that ruling on Dec 28, 2026 after his
// own approval pinged the role in Joins-And-Leaves, and the ping, the
// config key, and its reader came out together. Guest approvals and
// denials never pinged a role.
function decisionLogPayload({ decision, type, label, userId, decidedByTag }) {
  const text = `Application **${decision}d** (${label || type}): <@${userId}> by ${decidedByTag}`;
  // A test account's decision posts the same line with no ping
  // (Dec 26, 2026): not even the account itself.
  if (isTestAccount(userId)) return { content: text, allowedMentions: { parse: [] } };
  return { content: text, allowedMentions: { users: [userId] } };
}

// The server nickname an approval sets, from the applicant's own
// answers: "Nickname [First RSN]", capped at Discord's 32 chars
// with the bracket kept whole. Owner rule (Dec 26, 2026): when the
// chosen name is just the RSN (case aside), the nickname is the
// RSN alone, spelled as the RSN answer gives it, no brackets.
// Returns null when either answer is missing or blank.
function approvalNickname(nicknameAnswer, rsnAnswer) {
  const nick = String(nicknameAnswer || '').trim();
  const firstRsn = String(rsnAnswer || '').split(/[,/]/)[0].trim();
  if (!nick || !firstRsn) return null;
  if (nick.toLowerCase() === firstRsn.toLowerCase()) return firstRsn;
  const rsnPart = ` [${firstRsn}]`;
  return nick.length + rsnPart.length > 32
    ? nick.slice(0, 32 - rsnPart.length).trimEnd() + rsnPart
    : nick + rsnPart;
}

async function handleDecision(interaction) {
  // customId: apply:approve:<userId>:<type>:<bracket> or apply:deny:<userId>:<type>:<bracket>
  const [, decision, userId, type, bracket] = interaction.customId.split(':');
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'Staff only.', ephemeral: true });
    return;
  }

  // Race guard: if another staff is already deciding this application, bail.
  // Prevents double role-assignment when two staff click within the same second.
  const lockKey = `decision:${userId}`;
  if (decisionLocks.has(lockKey)) {
    await interaction.reply({ content: 'Someone else is already handling this application.', ephemeral: true });
    return;
  }
  // Idempotency: if the thread was already decided (e.g. bot restarted mid-decision),
  // don't process again. The verdict is in the thread name.
  const thread = interaction.channel;
  if (isThreadDecided(interaction.guildId, thread)) {
    await interaction.reply({ content: 'This application was already decided.', ephemeral: true });
    return;
  }
  decisionLocks.add(lockKey);
  let marked = false;
  try {
  await interaction.deferReply({ ephemeral: true });
  if (await supersedeStaleThread(interaction, thread, userId)) return;
  markThreadDecided(interaction.guildId, thread, decision === 'approve' ? 'approve' : 'deny', interaction.user.id);
  marked = true;
  const types = appTypes();
  const t = types[type] || {};
  const guild = interaction.guild;
  const target = await guild.members.fetch(userId).catch(() => null);

  // If the applicant left the server, warn staff instead of silently doing nothing
  if (decision === 'approve' && !target) {
    // Self-healing (Dec 9, 2026): this branch used to return with
    // the thread marked 'approve', no stats row, and the
    // application record still submitted - the applicant was
    // stranded (could not re-apply on rejoin) until someone ran
    // /reset-application. An approval for someone who is gone IS a
    // denial: re-mark it, record it, clear the record and the WOM
    // applicant case, exactly like a deny.
    markThreadDecided(interaction.guildId, thread, 'deny', interaction.user.id);
    const leftAppData = store.getApplicationFull(interaction.guildId, userId);
    store.recordApplicationDecision(interaction.guildId, {
      userId,
      type: type || 'unknown',
      decision: 'deny',
      decidedBy: interaction.user.id,
      submittedAt: leftAppData?.submittedAt || null,
    });
    store.removeApplication(guild.id, userId);
    // Announced as the denial it is (Stage 6): the WOM applicant
    // case clear runs as a subscriber in src/events.js.
    await events.emit('application.decided', {
      client: interaction.client, guild, userId, type, decision: 'deny', target: null,
    });
    markThreadDecisionDone(interaction.guildId, thread);
    await interaction.editReply(`⚠️ <@${userId}> has left the server. Cannot assign roles. Thread renamed to Denied.`);
    // Still rename the thread so it's not stuck
    if (thread && thread.isThread()) {
      const base = thread.name.replace(/ - (Approved|Denied)$/, '');
      await thread.setName(`${base} - Denied (left)`.slice(0, 100)).catch((e) => console.error('[recruit.js] Non-fatal error:', e.message));
      await thread.setLocked(true).catch((e) => console.error('[recruit.js] Non-fatal error:', e.message));
      await thread.setArchived(true).catch((e) => console.error('[recruit.js] Non-fatal error:', e.message));
    }
    return;
  }

  if (decision === 'approve' && target) {
    // Roles model (Nov 28, 2026): Member and Guest carry standing and
    // access; Iron Sworn / Unbound are labels that grant nothing.
    //  - member track (type iron / main): Member + the label of the type.
    //  - guest track: Guest + the label of the Ironman / Main tap kept
    //    on the application record (none when no tap was recorded).
    const appAnswers = store.getApplicationAnswers(guild.id, userId);
    if (type === 'guest') {
      if (t.roleId) await target.roles.add(t.roleId).catch((e) => console.error("[recruit.js] Non-fatal error:", e.message));
      const mode = appAnswers && appAnswers.gameMode;
      const labelId = mode === 'iron' ? config.roles?.iron : mode === 'main' ? config.roles?.main : null;
      if (labelId) await target.roles.add(labelId, 'Guest label from application pick').catch((e) => console.error("[recruit.js] Non-fatal error:", e.message));
    } else {
      if (config.roles?.member) await target.roles.add(config.roles.member).catch((e) => console.error("[recruit.js] Non-fatal error:", e.message));
      if (t.roleId) await target.roles.add(t.roleId).catch((e) => console.error("[recruit.js] Non-fatal error:", e.message));
    }
    // The Forsaken (the everyone-ping role): every approval, guest or
    // member.
    try {
      const pingRole = getPingRole(guild);
      if (pingRole && !target.roles.cache.has(pingRole.id)) {
        await target.roles.add(pingRole, 'Everyone-ping role on approval');
      }
    } catch (e) {
      console.error('[recruit.js] Ping role assign failed:', e.message);
    }
    // The approval's downstream effects (tenure seed + CC filing,
    // marker removal, departed clear, comp roster refresh) are no
    // longer run inline here: they are subscriptions to
    // application.decided, announced at the end of this decision
    // and wired in src/events.js (Stage 6).
    // Record the decision (ruling Nov 6, 2026): approval is what makes
    // someone a member or a guest, and this record is what the
    // seniority sync and the website read. Denials record nothing.
    try {
      store.setMembershipStanding(guild.id, userId, type === 'guest' ? 'guest' : 'member', 'approval');
    } catch (e) {
      console.error('[recruit.js] Membership record failed:', e.message);
    }
    // Auto-nickname: "Nickname [RSN]" (all 3 application types).
    // Owner rule (Dec 26, 2026): when the chosen name is just the
    // RSN, the nickname is the RSN alone, no brackets.
    if (appAnswers && appAnswers.nickname && appAnswers.rsn) {
      const newNick = approvalNickname(appAnswers.nickname, appAnswers.rsn);
      if (newNick) {
        await target.setNickname(newNick, 'Auto-nickname on approval').catch((e) => console.error("[recruit.js] Non-fatal error:", e.message));
      }
    }
    // Pre-link the confirmed names before the welcome, so the
    // welcome and the staff notice can say plainly what is done
    // and what still needs a hand.
    const prelink = await runApprovalPrelink(interaction.client, target, appAnswers);
    if (prelink.failed.length && thread && thread.isThread()) {
      for (const f of prelink.failed) {
        await thread.send(`Link failed for <@${userId}>. Name given: ${f.rsn}. Reason: ${f.reason}. Approval still went through.`).catch((e) => console.error('[recruit-prelink] staff notice failed:', e.message));
      }
    }
    // Skills card: posted in the thread at submit time, not here
    // (Nov 28, 2026 - staff see it while they decide).

    // The #general welcome below is the greeting on approval. One
    // approval DM rides with it (Dec 25, 2026, fix-everything
    // batch): the "what happens next" message, built only from the
    // welcome's own step lines (utils.buildApprovalNextSteps),
    // sent once, below, through the same guard as the welcome.

    // Public welcome in #general - plain text (finalized 2026-10-13)
    // Guest gets the guest welcome; iron/main get the Initiate announcement.
    // Guest-to-member promotions do not come through here: the Become a
    // Member button (tickets.js) promotes and posts its own welcome.
    const linkedNames = prelink.attempted && !prelink.failed.length ? prelink.linked : null;
    const generalChan = guild.channels.cache.get(config.recruit?.generalChannelId || config.channels?.general);
    if (generalChan) {
      // Fire-time guard (fix pass): the batch report claimed this
      // welcome was guarded and the code did not do it. An applicant
      // who left mid-approval (after the member fetch above) gets
      // no public welcome - the shared guard re-reads their state
      // at post time, same as the checklist entry.
      const act = await require('../actionable').isActionable(guild, { userId }).catch(() => ({ ok: true }));
      if (!act.ok) {
        console.log(`[recruit] welcome skipped for ${userId} (${act.reason})`);
      } else {
        let welcomeMsg;
        if (type === 'guest') {
          welcomeMsg = buildGuestWelcome(target.id, linkedNames);
        } else {
          welcomeMsg = buildInitiateWelcome(target.id, linkedNames);
        }
        // A test account's welcome still posts; it just pings
        // nobody (Dec 26, 2026), not even the account itself.
        await generalChan.send({ content: welcomeMsg, allowedMentions: isTestAccount(userId) ? { parse: [] } : { parse: ['users'] } }).catch((e) => console.error("[recruit.js] Non-fatal error:", e.message));
        // The new member's own copy of the first steps, once, at
        // approval. A closed DM never blocks the approval: the
        // public welcome above already carries the same lines.
        const nextSteps = buildApprovalNextSteps(target.id, linkedNames, type === 'guest');
        if (nextSteps && target.user && typeof target.user.send === 'function') {
          await target.user.send({ content: nextSteps, allowedMentions: { parse: [] } })
            .catch((e) => console.error('[recruit.js] approval next-steps DM failed:', e.message));
        }
      }
    }
  } else if (target) {
    // Simple deny: no DM sent (2026-10-13)
  }

  // Rename the post: "<Type> App from <user> - Approved"
  // and stamp "Approved/Denied by <staff>" on the original post.
  if (thread && thread.isThread()) {
    const base = thread.name.replace(/ - (Approved|Denied)$/, '');
    const verdict = decision === 'approve' ? 'Approved' : 'Denied';
    await thread.setName(`${base} - ${verdict}`.slice(0, 100)).catch((e) => console.error("[recruit.js] Non-fatal error:", e.message));

    // Edit the starter message to show who decided, and remove the
    // approve/deny buttons so it can't be decided twice.
    try {
      const starter = await thread.fetchStarterMessage().catch(() => null);
      if (starter) {
        await stampStarterCard(starter, [{
          name: verdict,
          value: `by ${interaction.user.tag}`,
        }]).catch((e) => console.error("[recruit.js] Non-fatal error:", e.message));
      }
    } catch {}

    await thread.setLocked(true).catch((e) => console.error("[recruit.js] Non-fatal error:", e.message));
    await thread.setArchived(true).catch((e) => console.error("[recruit.js] Non-fatal error:", e.message));
  }

  await interaction.editReply(decision === 'approve' ? `Approved <@${userId}> as ${t.label || type}.` : `Denied <@${userId}>.`);

  const log = guild.channels.cache.get(config.tickets.logChannelId);
  if (log) {
    await log.send(decisionLogPayload({ decision, type, label: t.label, userId, decidedByTag: interaction.user.tag })).catch((e) => console.error("[recruit.js] Non-fatal error:", e.message));
  }

  // Record for the Apply stats button
  const appData = store.getApplicationFull(interaction.guildId, userId);
  store.recordApplicationDecision(interaction.guildId, {
    userId,
    type: type || 'unknown',
    decision,
    decidedBy: interaction.user.id,
    submittedAt: appData?.submittedAt || null,
  });

  // A denied applicant can apply again (ruling 2026-11-21): clear the
  // application record so the submitted flag does not strand them on
  // "You already have an application in." Approvals keep the record;
  // the member role blocks re-applying anyway.
  if (decision === 'deny') {
    store.removeApplication(guild.id, userId);
  }
  // Announce the decision (Stage 6): the subscribers in
  // src/events.js run the downstream effects - tenure seed and CC
  // filing, marker removal, departed clear and comp roster
  // refresh on an approval; the WOM applicant case clear on a
  // denial (the case closes with the application, Dec 9, 2026).
  await events.emit('application.decided', {
    client: interaction.client, guild, userId, type, decision, target,
  });
  // The decision fully landed: stamp the completion flag so the
  // startup recovery never re-opens this thread (Dec 9, 2026).
  markThreadDecisionDone(interaction.guildId, thread);
  } catch (err) {
    if (!marked) throw err;
    await reportDecisionFailure(interaction, thread, err);
  } finally {
    decisionLocks.delete(lockKey);
  }
}

async function handleApplyButton(interaction) {
  // customId: apply:type:<type> | apply:approve:... | apply:deny:...
  const parts = interaction.customId.split(':');
  const action = parts[1];
  if (action === 'type') {
    // Prevent members and staff from applying (IDs from config, not names —
    // name lookups break silently on rename)
    const types = appTypes();
    // Member, Friend of the Clan and staff block. Guest holders block
    // too but get their own line. Iron Sworn / Unbound are labels
    // (guests hold them) and no longer block.
    const memberRoleIds = [
      config.roles?.member,
      config.roles?.friend,
      ...(config.roles?.staff || []),
    ].filter(Boolean);
    const member = interaction.member;
    const hasBlockedRole = member.roles.cache.some((r) => memberRoleIds.includes(r.id)) || isStaff(interaction);
    if (hasBlockedRole) {
      await interaction.reply({ content: 'You are already a member of the clan.', ephemeral: true }).catch((e) => console.error("[recruit.js] Non-fatal error:", e.message));
      return;
    }
    if (config.roles?.guest && member.roles.cache.has(config.roles.guest)) {
      await interaction.reply({ content: `You already have the Guest role. To join the clan, press Become a Member in <#${config.tickets?.panelChannelId}>.`, ephemeral: true }).catch((e) => console.error("[recruit.js] Non-fatal error:", e.message));
      return;
    }
    // Prevent starting a second application
    if (store.isApplicationSubmitted(interaction.guildId, interaction.user.id)) {
      await interaction.reply({ content: 'You already have an application in. Staff will get to it.', ephemeral: true }).catch((e) => console.error("[recruit.js] Non-fatal error:", e.message));
      return;
    }
    const type = parts[2];
    // The panel's two buttons (member, guest) both stage the pick and
    // show the Ironman / Main tap; the form modal opens from the pick
    // tap itself. The old Apply as Main button (an old panel copy may
    // still be up) goes straight to the form, and the old Apply as
    // Ironman button goes straight to the kind-of-iron screen.
    if (type === 'main') return showApplicationModal(interaction, type, null);
    if (type !== 'iron' && type !== 'guest' && type !== 'member') return;
    setPending(interaction.user.id, {
      userId: interaction.user.id,
      guildId: interaction.guildId,
      type,
      bracket: 'none',
      stage: 'pick',
      pickStage: type === 'iron' ? 'flavour' : 'kind',
      badge: null,
      badgePicked: false,
    });
    await interaction.reply({
      ...(type === 'iron' ? modePickPayload() : guestKindPayload()),
      ephemeral: true,
    }).catch((e) => console.error("[recruit.js] Non-fatal error:", e.message));
    return;
  }
  if (action === 'pickkind') return handleGuestKindPick(interaction, parts[2]);
  if (action === 'pick') return handleModePick(interaction, parts[2]);
  if (action === 'approve' || action === 'deny') return handleDecision(interaction);
  if (action === 'denyreason') return handleDenyReasonPrompt(interaction);
}

const { SlashCommandBuilder, PermissionFlagsBits: PFB } = require('discord.js');

const commands = [
  // /setup-applications was retired Dec 10, 2026 (command cleanup):
  // the panel posts through the single /setup command now, which
  // dispatches to setupApplications (exported below for that).
  // /reset-application was retired Dec 9, 2026 (owner ruling: "make
  // it where we never need the command"). Everything it rescued now
  // self-heals: an open application closes itself when the
  // applicant leaves (handleApplicantLeave) or is denied (record +
  // WOM case cleared in the decision handlers), an approval for
  // someone who already left resolves as a denial instead of
  // stranding the record, a duplicate thread is superseded against
  // the record's stamped thread, and a decision the bot died
  // mid-way through is re-opened at startup
  // (recoverIncompleteDecisions). Boot re-registers the whole guild
  // command set, so dropping it here deregisters it.
];

// The application stats embed, used by the Owner Controls panel button. Returns null when there were no decisions in the window.
function buildApplyStatsEmbed(guildId, days) {
  const since = Date.now() - days * 24 * 3600 * 1000;
  const stats = store.getApplicationStats(guildId, since);

  if (stats.length === 0) return null;

  const approved = stats.filter((s) => s.decision === 'approve').length;
  const denied = stats.filter((s) => s.decision === 'deny').length;
  const rate = Math.round((approved / stats.length) * 100);

  const byType = {};
  for (const s of stats) {
    byType[s.type] = byType[s.type] || { approve: 0, deny: 0 };
    byType[s.type][s.decision === 'approve' ? 'approve' : 'deny']++;
  }
  const typeLines = Object.entries(byType)
    .map(([t, v]) => `  ${t}: ${v.approve} approved, ${v.deny} denied`)
    .join('\n');

  // Average time from submit to decision
  const withTimes = stats.filter((s) => s.submittedAt && s.decidedAt);
  let avgTime = 'n/a';
  if (withTimes.length) {
    const avgMs = withTimes.reduce((sum, s) => sum + (s.decidedAt - s.submittedAt), 0) / withTimes.length;
    const hours = Math.round(avgMs / HOUR_MS);
    avgTime = hours < 1 ? '<1 hour' : `${hours} hour${hours === 1 ? '' : 's'}`;
  }

  const { EmbedBuilder } = require('discord.js');
  const { ZAMORAK_RED } = require('../utils');
  const embed = new EmbedBuilder()
    .setTitle(`⛧ Application Stats - last ${days} days ⛧`)
    .setDescription(
      `**${stats.length}** decisions: **${approved}** approved, **${denied}** denied (${rate}% approval)\n\n` +
      `By type:\n${typeLines}\n\n` +
      `Avg time to decision: **${avgTime}**`
    )
    .setColor(ZAMORAK_RED);

  return embed;
}

// The Application Stats answer in the new card style (Surface 15 of
// the card-style run; Surfaces 2 and 11 left this private reply for
// its own call): one house-red container, the title as the heading,
// the stats words as container text, word for word. The words come
// from buildApplyStatsEmbed, the single source, read back as JSON so
// the two forms can never drift. Returns null when the embed does.
function buildApplyStatsPayload(guildId, days) {
  const embed = buildApplyStatsEmbed(guildId, days);
  if (!embed) return null;
  const json = embed.toJSON();
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${json.title}`));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(json.description));
  return {
    flags: MessageFlags.IsComponentsV2,
    embeds: [],
    components: [container],
  };
}

module.exports = {
  handleApplyButton,
  handleModalSubmit,
  commands,
  setupApplications,
  postApplicationPanel,
  buildPanelEmbed,
  panelPayload,
  buildReviewEmbed,
  reviewCardPayload,
  stampedCardPayload,
  stampStarterCard,
  repostApplicationPanel,
  buildApplyStatsEmbed,
  approvalNickname,
  buildApplyStatsPayload,
  handleApplicantLeave,
  recoverIncompleteDecisions,
  // Exported for the smoke checks and the local flow sim.
  parseRsnList,
  checkApplicationRsns,
  checkNamesInBackground,
  linkStateFieldText,
  modePickPayload,
  guestKindPayload,
  buildModePick,
  buildGuestKindPick,
  recordBadgeFor,
  gameModeOf,
  buildFormModal,
  runApprovalPrelink,
  youngAccountFlag,
  accountAgeDays,
  pendingApps,
  decisionLogPayload,
};
