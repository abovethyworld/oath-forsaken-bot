// Comp Week in a Box (BOT-3): one staff panel that walks a comp week
// as a checklist, staging each step for a person to confirm - the
// #voting poll, the Wise Old Man comp creation, and the announcement
// draft. the owner's ruling, Dec 19, 2026: "Panel stages it, a person
// confirms each step."
//
// Built Dec 21, 2026 as a DRAFT on the owner's word: it lives on the
// draft/comp-week-box branch and does not ship until he rules.
//
// The panel sits in a "Comp Week" thread under the Bot-Commands-Staff
// channel (config.staffControls.parentChannelId), in the same thread
// pattern as the other staff panels. Never Staff-Chat.
//
// Steps and their rules:
//  - Poll: stages the comp type's poll(s) for #voting from the past
//    polls on record (below). A staff confirm posts them. The panel
//    itself never pings anyone, on any step.
//  - Create: prepares the Wise Old Man comp from the calendar entry
//    (type, the poll winner's metric, Friday 10:00 AM ET to Friday
//    10:00 AM ET) under the standard name pattern ("Oath Forsaken
//    SOTW Slayer", "Oath Forsaken LT BOTW Barrows"). A staff confirm
//    creates it. The group verification code is read at that moment
//    only from the bot's environment (WOM_GROUP_VERIFICATION_CODE);
//    it is never written to a file, a log, or the panel. Unset, the
//    step refuses plainly and the week stays staged. Nothing is ever
//    deleted on Wise Old Man by any step.
//  - Announce: stages the announcement as a draft in the panel
//    thread, in the owner's format, for him to copy and post himself.
//    The panel never posts the announcement anywhere else.
//  - Guard: at every confirm, the calendar is re-read; if the next
//    comp's type or dates no longer match the staged week, the step
//    refuses in place and says why.
const fs = require('node:fs');
const path = require('node:path');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
} = require('discord.js');
const config = require('./config');
const store = require('./store');
const { atomicWrite } = require('./store');
const { ZAMORAK_RED, isStaff, safeFetchResult, deleteThreadNotification } = require('./utils');
const compReminders = require('./comp-reminders');

const TAG = '[comp-week]';
const PANEL_THREAD_NAME = 'Comp Week';
const STATE_FILE = path.join(__dirname, '..', 'data', 'comp-week.json');
const NO_PINGS = { parse: [] };
const WEEK_MS = 7 * 24 * 3600 * 1000;

const TEXT = {
  title: '⛧ Comp Week ⛧',
  staffOnly: 'That button is for staff only.',
  noWeek: 'No comp week is coming up on the calendar.',
  pollStep: 'Poll',
  createStep: 'Wise Old Man comp',
  announceStep: 'Announcement draft',
  staged: 'Staged',
  done: 'Done',
  refused: 'Refused',
  waiting: 'Waiting',
  pollNone: 'No poll for this comp type.',
  sotwPollRefusal: 'No poll choices are on record for Skill of the Week. The running comp (Slayer, Dec 18, 2026) was picked directly, with no poll, and no excluded-skills list has been supplied. This step needs the choice list ruled before it can stage.',
  envRefusal: 'The Wise Old Man group verification code is not set on the bot (WOM_GROUP_VERIFICATION_CODE). The comp was not created. The week stays staged.',
  pollOpenRefusal: 'The poll is still open. The comp is made once the winner lands.',
  guardRefusal: (why) => `This step no longer matches the calendar: ${why}. Nothing was done.`,
  typeMismatch: (a, b) => `the staged week is ${a}, the calendar now shows ${b}`,
  dateMismatch: (a, b) => `the staged start is ${a}, the calendar now shows ${b}`,
  createdLine: (title) => `Created on Wise Old Man: ${title}`,
  pollPosted: 'Poll posted to #voting.',
  draftPosted: 'The announcement draft is posted below, in this thread. It goes nowhere else.',
  liveLine: (title, timeLeft) => `Live now: ${title} · ${timeLeft}`,
  winnerLine: (title, winner) => `Filed by the champions sweep: ${title} - won by ${winner}`,
};

// ---- The calendar read ------------------------------------------------
// The same normaliser the comp reminders use: Google Calendar items
// in, comp events ({ name, start, startYmd, weekday }) out.
const compEvents = compReminders._internals.compEvents;

// The next comp the panel stages: the first calendar comp whose week
// has not ended yet (a running week keeps its staged state; a future
// week stages fresh).
function nextComp(events, now = Date.now()) {
  const comps = compEvents(events);
  for (const c of comps) {
    if (c.start.getTime() + WEEK_MS > now) return c;
  }
  return null;
}

const TYPE_SHORT = { 'Boss of the Week': 'BOTW', 'Skill of the Week': 'SOTW', 'Raid of the Week': 'ROTW' };

// ---- Polls on record ----------------------------------------------------
// Boss of the Week, Dec 8, 2026 (the past polls on record for this
// clan): two polls, Low Tier and High Tier, 24 hours. The winners of
// the posted polls were Barrows (LT) and the Zulrah comp (HT).
// Raid of the Week: the clan's four raid surfaces.
// Skill of the Week: no choices on record - see TEXT.sotwPollRefusal.
const POLL_SETS = {
  'Boss of the Week': [
    { tier: 'LT', question: 'Low Tier: what should this week\'s Boss of the Week be?', choices: ['Barrows', 'Brutus', 'Hueycoatl', 'Wildy Six'] },
    { tier: 'HT', question: 'High Tier: what should this week\'s Boss of the Week be?', choices: ['Zulrah', 'Alchemical Hydra', 'All of GWD', 'Yama'] },
  ],
  'Raid of the Week': [
    { tier: null, question: 'What should this week\'s Raid of the Week be?', choices: ['Chambers of Xeric', 'Theatre of Blood', 'Tombs of Amascut', 'The Fractured Archive'] },
  ],
  'Skill of the Week': null,
};

// Poll choice -> Wise Old Man metric(s) and the name the comp carries.
// Combined choices (Wildy Six, All of GWD) ride the multi-boss shape
// Wise Old Man has in beta: the payload carries the full metric list.
const CHOICE_METRICS = {
  Barrows: { metrics: ['barrows_chests'], label: 'Barrows' },
  Brutus: { metrics: ['brutus'], label: 'Brutus' },
  Hueycoatl: { metrics: ['hueycoatl'], label: 'Hueycoatl' },
  'Wildy Six': { metrics: ['artio', 'spindel', 'calvarion', 'callisto', 'venenatis', 'vetion'], label: 'Wildy Six' },
  Zulrah: { metrics: ['zulrah'], label: 'Zulrah' },
  'Alchemical Hydra': { metrics: ['alchemical_hydra'], label: 'Alchemical Hydra' },
  'All of GWD': { metrics: ['commander_zilyana', 'kril_tsutsaroth', 'general_graardor', 'kreearra', 'nex'], label: 'All of GWD' },
  Yama: { metrics: ['yama'], label: 'Yama' },
  'Chambers of Xeric': { metrics: ['chambers_of_xeric'], label: 'Chambers of Xeric' },
  'Theatre of Blood': { metrics: ['theatre_of_blood'], label: 'Theatre of Blood' },
  'Tombs of Amascut': { metrics: ['tombs_of_amascut'], label: 'Tombs of Amascut' },
  'The Fractured Archive': { metrics: ['the_fractured_archive'], label: 'The Fractured Archive' },
};

// ---- Week staging (pure) -------------------------------------------------

function emptySteps() {
  return {
    poll: { state: 'staged' },
    create: { state: 'staged' },
    announce: { state: 'staged' },
  };
}

// Stage a week from a calendar comp event. The poll step for Skill
// of the Week stages refused, with the reason on the panel (above).
function stageWeek(comp) {
  const steps = emptySteps();
  if (!POLL_SETS[comp.name]) {
    steps.poll = { state: 'refused', reason: TEXT.sotwPollRefusal };
    steps.create = { state: 'refused', reason: TEXT.pollNone + ' ' + TEXT.sotwPollRefusal };
  }
  return {
    key: comp.startYmd,
    name: comp.name,
    short: TYPE_SHORT[comp.name] || comp.name,
    startISO: comp.start.toISOString(),
    startYmd: comp.startYmd,
    steps,
  };
}

// The guard: does a fresh calendar read still show the staged week?
// Returns { ok: true } or { ok: false, reason }.
function guardCheck(week, events, now = Date.now()) {
  const fresh = nextComp(events, now);
  if (!fresh) return { ok: false, reason: TEXT.typeMismatch(week.name, 'no comp') };
  if (fresh.name !== week.name) return { ok: false, reason: TEXT.typeMismatch(week.name, fresh.name) };
  if (fresh.startYmd !== week.startYmd) return { ok: false, reason: TEXT.dateMismatch(week.startYmd, fresh.startYmd) };
  return { ok: true };
}

// Prepare the Wise Old Man comp for one poll winner. tier is 'LT' /
// 'HT' for Boss of the Week, null otherwise.
function prepareCreation(week, { tier = null, choice } = {}) {
  const entry = CHOICE_METRICS[choice];
  if (!entry) return { ok: false, reason: `No Wise Old Man metric is mapped for "${choice}".` };
  const startsAt = new Date(week.startISO);
  const endsAt = new Date(startsAt.getTime() + WEEK_MS);
  const title = `Oath Forsaken ${tier ? `${tier} ` : ''}${week.short} ${entry.label}`;
  return {
    ok: true,
    title,
    metrics: entry.metrics,
    startsAt: startsAt.toISOString(),
    endsAt: endsAt.toISOString(),
  };
}

// Create the comp on Wise Old Man. The verification code is read
// from the environment at this moment only and passed straight to
// the API call; it is never stored. Unset: a plain refusal and
// nothing is created. fetch is injectable for tests.
async function createCompOnWom(prepared, { env = process.env, fetchFn = fetch, groupId = config.womGroupId } = {}) {
  const verificationCode = env.WOM_GROUP_VERIFICATION_CODE;
  if (!verificationCode) return { refused: TEXT.envRefusal };
  const payload = {
    title: prepared.title,
    startsAt: prepared.startsAt,
    endsAt: prepared.endsAt,
    groupId: Number(groupId),
    verificationCode,
  };
  if (prepared.metrics.length === 1) payload.metric = prepared.metrics[0];
  else payload.metrics = prepared.metrics;
  const res = await fetchFn('https://api.wiseoldman.net/v2/competitions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body || !body.competition) {
    return { refused: `Wise Old Man refused the creation (${res.status}). Nothing was created.` };
  }
  return { created: { id: body.competition.id, title: body.competition.title || prepared.title } };
}

// ---- The announcement draft (pure) ---------------------------------------
// the owner's format: bold headers, Discord timestamps, no "EVENT DATES"
// header. The draft is posted only inside the panel thread, for
// the owner to copy. It is never posted anywhere else by any step.
function announcementDraft(week, prepared) {
  const start = Math.floor(new Date(prepared.startsAt).getTime() / 1000);
  const end = Math.floor(new Date(prepared.endsAt).getTime() / 1000);
  return [
    `# **${prepared.title.toUpperCase()}**`,
    '',
    `Forsaken, the next clan comp is set. **${prepared.title}** runs from <t:${start}:F> to <t:${end}:F>.`,
    '',
    '## **How it counts**',
    '',
    'Every gain on the comp metric counts from the start. Link your RSN with /profile if you have not, so your name is on the board from the first hour.',
    '',
    '## **Where to watch it**',
    '',
    'Run /comp in the server to see the top 3 and your own place while it runs.',
    '',
    'Good luck, Forsaken.',
  ].join('\n');
}

// ---- Panel state ----------------------------------------------------------

function loadState() {
  return store.loadJsonSafe(STATE_FILE, () => ({}), (v) => !!v && typeof v === 'object' && !Array.isArray(v)) || {};
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  atomicWrite(STATE_FILE, {
    threadId: state.threadId || null,
    messageId: state.messageId || null,
    channelId: state.channelId || null,
    week: state.week || null,
  });
}

// ---- Panel thread (the reminder panel's pattern) ---------------------------

async function needChannel(client, id, label) {
  const ch = await client.channels.fetch(id).catch(() => null);
  if (!ch) console.error(`${TAG} ${label} channel ${id} could not be fetched`);
  return ch;
}

async function findPanelThread(client, state) {
  const parentId = (config.staffControls && config.staffControls.parentChannelId)
    || (config.compReminders && config.compReminders.channelId);
  if (state.threadId) {
    let existing = null;
    let fetchErr = null;
    try { existing = await client.channels.fetch(state.threadId); } catch (err) { fetchErr = err; }
    if (!existing && fetchErr && fetchErr.code !== 10003 && fetchErr.code !== 10008) {
      console.error(`${TAG} panel thread fetch failed (transient), stored ids kept:`, fetchErr.message);
      return null;
    }
    if (existing && parentId && existing.parentId !== parentId) existing = null;
    if (existing) return existing;
    state.threadId = null;
    state.messageId = null;
  }
  const parent = parentId ? await needChannel(client, parentId, 'comp week panel parent') : null;
  if (!parent || !parent.threads) return null;
  let found = null;
  try {
    const active = await parent.threads.fetchActive();
    found = [...active.threads.values()].find((t) => t.name === PANEL_THREAD_NAME) || null;
  } catch { /* fall through to archived */ }
  if (!found) {
    try {
      const archived = await parent.threads.fetchArchived({ limit: 100 });
      found = [...archived.threads.values()].find((t) => t.name === PANEL_THREAD_NAME) || null;
    } catch { /* fall through to create */ }
  }
  if (!found) {
    try {
      found = await parent.threads.create({
        name: PANEL_THREAD_NAME,
        autoArchiveDuration: 10080,
        type: ChannelType.PublicThread,
        reason: 'Comp Week panel',
      });
      await deleteThreadNotification(parent, found);
    } catch (err) {
      console.error(`${TAG} could not create the Comp Week thread:`, err.message);
      return null;
    }
  }
  if (found.archived) { try { await found.setArchived(false); } catch { /* the next pass retries */ } }
  state.threadId = found.id;
  return found;
}

// ---- Panel rendering --------------------------------------------------------

function stepLine(label, step) {
  if (!step) return `**${label}:** ${TEXT.staged}`;
  if (step.state === 'done') return `**${label}:** ${TEXT.done}${step.note ? ` - ${step.note}` : ''}`;
  if (step.state === 'refused') return `**${label}:** ${TEXT.refused} - ${step.reason || ''}`;
  return `**${label}:** ${TEXT.staged}${step.note ? ` - ${step.note}` : ''}`;
}

function panelPayload(state, extras = {}) {
  const week = state.week;
  const lines = [];
  if (!week) {
    lines.push(TEXT.noWeek);
  } else {
    const start = Math.floor(new Date(week.startISO).getTime() / 1000);
    lines.push(`**Next comp:** ${week.name} - starts <t:${start}:F>`);
    lines.push('');
    lines.push(stepLine(TEXT.pollStep, week.steps.poll));
    lines.push(stepLine(TEXT.createStep, week.steps.create));
    lines.push(stepLine(TEXT.announceStep, week.steps.announce));
    if (extras.liveLine) lines.push('', extras.liveLine);
    if (extras.winnerLine) lines.push('', extras.winnerLine);
  }
  const embed = new EmbedBuilder()
    .setTitle(TEXT.title)
    .setColor(ZAMORAK_RED)
    .setDescription(lines.join('\n'));
  const btn = (id, label, disabled) => new ButtonBuilder()
    .setCustomId(id).setLabel(label).setStyle(ButtonStyle.Primary).setDisabled(!!disabled);
  const steps = week ? week.steps : null;
  const row = new ActionRowBuilder().addComponents(
    btn('compweek:poll', TEXT.pollStep, !steps || steps.poll.state !== 'staged'),
    btn('compweek:create', TEXT.createStep, !steps || steps.create.state !== 'staged'),
    btn('compweek:announce', TEXT.announceStep, !steps || steps.announce.state !== 'staged'),
    new ButtonBuilder().setCustomId('compweek:refresh').setLabel('Refresh').setStyle(ButtonStyle.Secondary),
  );
  return { embeds: [embed], components: [row], allowedMentions: NO_PINGS };
}

// Stage (or re-stage) the week the calendar currently shows and
// render the panel. A week whose key matches the stored one keeps
// its step states; a new week stages fresh.
async function refreshCompWeekPanel(client, deps = {}) {
  const fetchEvents = deps.fetchEvents || require('./event-calendar').fetchEvents;
  const events = await fetchEvents().catch(() => null);
  const now = typeof deps.now === 'number' ? deps.now : Date.now();
  const state = loadState();
  const comp = events ? nextComp(events, now) : null;
  if (comp && (!state.week || state.week.key !== comp.startYmd)) {
    state.week = stageWeek(comp);
  }
  if (!comp && state.week && new Date(state.week.startISO).getTime() + WEEK_MS <= now) {
    state.week = null;
  }
  const thread = await findPanelThread(client, state);
  if (!thread) { saveState(state); return false; }
  const extras = {};
  if (state.week && state.week.steps.create.state === 'done') {
    try {
      const hub = require('./comp-hub');
      const data = await hub.gatherCardData(null, {});
      if (data && data.status === 'running' && data.title) extras.liveLine = TEXT.liveLine(data.title, data.timeLeft || '');
      const winners = hub.readPastWinners({});
      const titles = Array.isArray(state.week.steps.create.comps)
        ? state.week.steps.create.comps.map((c) => c.title) : [];
      const mine = winners && winners.find((w) => titles.includes(w.title));
      if (mine) extras.winnerLine = TEXT.winnerLine(mine.title, mine.winner);
    } catch { /* status lines are a bonus; the checklist is the panel */ }
  }
  const payload = panelPayload(state, extras);
  let msg = null;
  if (state.messageId) {
    const res = await safeFetchResult(thread.messages.fetch(state.messageId), 'comp week panel');
    if (res && res.value) msg = res.value;
    if (!msg) state.messageId = null;
  }
  if (msg) await msg.edit(payload).catch(() => null);
  else {
    msg = await thread.send(payload).catch(() => null);
    if (msg) state.messageId = msg.id;
  }
  state.channelId = thread.id;
  saveState(state);
  return !!msg;
}

// ---- Poll reading -------------------------------------------------------------
// The winner of a closed Discord poll: the answer with the most
// votes once the poll is finalised. Null while it is still open or
// on a tie (the panel then refuses the create step until it lands).
function pollWinner(message) {
  const poll = message && message.poll;
  if (!poll || !poll.resultsFinalized) return null;
  let best = null;
  for (const answer of poll.answers.values()) {
    if (!best || (answer.voteCount || 0) > (best.voteCount || 0)) best = answer;
  }
  if (!best) return null;
  const tied = [...poll.answers.values()].filter((a) => (a.voteCount || 0) === (best.voteCount || 0));
  return tied.length === 1 ? best.text : null;
}

// ---- Buttons --------------------------------------------------------------------

async function handleCompWeekButton(interaction, deps = {}) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: TEXT.staffOnly, ephemeral: true });
    return;
  }
  const [, action] = interaction.customId.split(':');
  const state = loadState();
  const week = state.week;

  if (action === 'refresh') {
    await interaction.deferUpdate().catch(() => {});
    await refreshCompWeekPanel(interaction.client, deps);
    return;
  }
  if (!week) {
    await interaction.reply({ content: TEXT.noWeek, ephemeral: true });
    return;
  }

  const fetchEvents = deps.fetchEvents || require('./event-calendar').fetchEvents;
  const events = await fetchEvents().catch(() => null);
  const guard = events ? guardCheck(week, events, deps.now) : { ok: false, reason: 'the calendar could not be read' };

  if (action === 'poll') {
    if (!guard.ok) {
      week.steps.poll = { state: 'refused', reason: TEXT.guardRefusal(guard.reason) };
      saveState(state);
      await interaction.reply({ content: TEXT.guardRefusal(guard.reason), ephemeral: true });
      await refreshCompWeekPanel(interaction.client, deps);
      return;
    }
    const sets = POLL_SETS[week.name];
    if (!sets) {
      week.steps.poll = { state: 'refused', reason: TEXT.sotwPollRefusal };
      saveState(state);
      await interaction.reply({ content: TEXT.sotwPollRefusal, ephemeral: true });
      await refreshCompWeekPanel(interaction.client, deps);
      return;
    }
    const voting = await interaction.client.channels.fetch(config.channels.voting).catch(() => null);
    if (!voting) {
      await interaction.reply({ content: 'The #voting channel could not be reached. Nothing was posted.', ephemeral: true });
      return;
    }
    const posted = [];
    for (const set of sets) {
      const msg = await voting.send({
        poll: {
          question: { text: set.question },
          answers: set.choices.map((c) => ({ text: c })),
          duration: 24,
          allowMultiselect: false,
        },
        allowedMentions: NO_PINGS,
      });
      posted.push({ tier: set.tier, messageId: msg.id, channelId: voting.id });
    }
    week.steps.poll = { state: 'done', note: TEXT.pollPosted, polls: posted };
    saveState(state);
    await interaction.reply({ content: TEXT.pollPosted, ephemeral: true });
    await refreshCompWeekPanel(interaction.client, deps);
    return;
  }

  if (action === 'create') {
    if (!guard.ok) {
      week.steps.create = { state: 'refused', reason: TEXT.guardRefusal(guard.reason) };
      saveState(state);
      await interaction.reply({ content: TEXT.guardRefusal(guard.reason), ephemeral: true });
      await refreshCompWeekPanel(interaction.client, deps);
      return;
    }
    const pollStep = week.steps.poll;
    if (pollStep.state !== 'done' || !Array.isArray(pollStep.polls) || !pollStep.polls.length) {
      await interaction.reply({ content: TEXT.pollOpenRefusal, ephemeral: true });
      return;
    }
    await interaction.deferReply({ ephemeral: true });
    const created = [];
    for (const p of pollStep.polls) {
      const channel = await interaction.client.channels.fetch(p.channelId).catch(() => null);
      const msg = channel ? await channel.messages.fetch(p.messageId).catch(() => null) : null;
      const winner = pollWinner(msg);
      if (!winner) {
        await interaction.editReply(TEXT.pollOpenRefusal);
        return;
      }
      const prepared = prepareCreation(week, { tier: p.tier, choice: winner });
      if (!prepared.ok) {
        week.steps.create = { state: 'refused', reason: prepared.reason };
        saveState(state);
        await interaction.editReply(prepared.reason);
        await refreshCompWeekPanel(interaction.client, deps);
        return;
      }
      const res = await createCompOnWom(prepared);
      if (res.refused) {
        week.steps.create = { state: 'refused', reason: res.refused };
        saveState(state);
        await interaction.editReply(res.refused);
        await refreshCompWeekPanel(interaction.client, deps);
        return;
      }
      created.push(res.created);
    }
    week.steps.create = {
      state: 'done',
      note: created.map((c) => TEXT.createdLine(c.title)).join(' '),
      title: created.map((c) => c.title).join(' / '),
      comps: created,
    };
    saveState(state);
    await interaction.editReply(week.steps.create.note);
    await refreshCompWeekPanel(interaction.client, deps);
    return;
  }

  if (action === 'announce') {
    const createStep = week.steps.create;
    const preparedList = [];
    if (createStep.state === 'done' && Array.isArray(createStep.comps)) {
      for (const c of createStep.comps) {
        preparedList.push({ title: c.title, startsAt: week.startISO, endsAt: new Date(new Date(week.startISO).getTime() + WEEK_MS).toISOString() });
      }
    }
    if (!preparedList.length) {
      await interaction.reply({ content: 'The announcement stages once the Wise Old Man comp is created.', ephemeral: true });
      return;
    }
    const thread = await interaction.client.channels.fetch(state.threadId).catch(() => null);
    if (!thread) {
      await interaction.reply({ content: 'The panel thread could not be reached. No draft was posted.', ephemeral: true });
      return;
    }
    for (const prepared of preparedList) {
      await thread.send({ content: announcementDraft(week, prepared), allowedMentions: NO_PINGS });
    }
    week.steps.announce = { state: 'done', note: TEXT.draftPosted };
    saveState(state);
    await interaction.reply({ content: TEXT.draftPosted, ephemeral: true });
    await refreshCompWeekPanel(interaction.client, deps);
  }
}

const commands = [];

module.exports = {
  commands,
  TEXT,
  POLL_SETS,
  CHOICE_METRICS,
  STATE_FILE,
  nextComp,
  stageWeek,
  guardCheck,
  prepareCreation,
  createCompOnWom,
  announcementDraft,
  pollWinner,
  panelPayload,
  loadState,
  saveState,
  refreshCompWeekPanel,
  handleCompWeekButton,
};
