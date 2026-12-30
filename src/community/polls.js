'use strict';

// Polls (rebuilt Dec 30, 2026, the owner's order: "Rebuild the bot
// poll with a Suggest button", drawn as a card like the rest of the
// house). The first /poll ran from Dec 2026's start until the owner
// removed it on Dec 10, 2026 (commit 8226e31); this rebuild reuses
// its shape where the shape still fits and brings the rest up to
// the current standards:
//
//   Creation keeps the old approval shape exactly: a member runs
//   /poll, the draft waits as a review post, and a staff Post tap
//   puts the poll live in the channel the creator ran it in (Deny
//   closes the draft and DMs the author). One pending draft per
//   member. The one move: the old code posted the review into
//   Staff-Chat (config.ccChecklist.staffChatId); the Dec 3, 2026
//   rule bars creating anything in Staff-Chat, so the review post
//   stands in Bot-Commands-Staff (config.staffControls
//   .parentChannelId), where the staff panels live.
//
//   Voting is multi-vote now (the old poll was one pick): a tap on
//   an option button toggles that option for the tapper, so a
//   member can back several options and change or remove a vote at
//   any tap. One vote record per member per option, held in
//   data/polls.json, so counts survive restarts.
//
//   Suggest is the new door: any voter taps Suggest on a live poll
//   and types one new option in a modal (the one typed field in the
//   surface: an option's words cannot be picked). The option joins
//   the poll at once, no staff approval. Duplicates fold case-
//   insensitively with whitespace collapsed and are refused to the
//   tapper only, with the reason.
//
//   The poll's face is a drawn card from the card service
//   (/api/cards/poll), the question, the options and their live
//   counts in the house treatment, with the buttons under it.
//   Closing (the creator or staff) turns the same post into the
//   final results card: buttons off, the winning option in the
//   gold winner treatment, a tie stated plainly as a tie.
//
// Component budget (Discord allows 5 action rows and 25 components
// on one message): one vote button per option at 5 per row, plus a
// last row holding Suggest and Close Poll. MAX_OPTIONS is 20, so a
// full poll is 4 vote rows (20 buttons) + 1 control row (2 buttons)
// = 5 rows, 22 components. Creation takes up to 10 starting
// options; Suggest fills the rest of the 20.
//
// Records written by the pre-removal /poll carry no version mark;
// they are history (the Dec 10, 2026 removal left the file standing
// on purpose) and every door here treats them as expired, so an old
// post's buttons can never wake the old single-vote shape.

const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  ModalBuilder,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const { atomicWrite } = require('../store');
const { isStaff, labelForTextInput, ZAMORAK_RED } = require('../utils');
const showoff = require('../cards/showoff');

const STATE_FILE = path.join(__dirname, '..', '..', 'data', 'polls.json');
const RECORD_VERSION = 2;
const MAX_OPTIONS = 20;
const MAX_START_OPTIONS = 10;
const MAX_QUESTION_CHARS = 200;
const MAX_OPTION_CHARS = 80; // the Discord button label limit

// --- state -------------------------------------------------------------------

function loadState() {
  // The bounty store's pattern (Stage 5): the strict read through
  // the backend in sqlite mode, the file otherwise. A missing store
  // is the first-run case; anything else throws, in every mode.
  const db = require('../db');
  if (db.backendMode() === 'sqlite') {
    const res = db.readStore('polls');
    return res.found && res.value && typeof res.value === 'object' ? res.value : {};
  }
  try {
    const raw = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (db.backendMode() === 'verify') db.verifyRead('polls', raw);
    return raw && typeof raw === 'object' ? raw : {};
  } catch (err) {
    if (err && err.code === 'ENOENT') return {};
    throw err;
  }
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  atomicWrite(STATE_FILE, state);
}

// Serializes state mutations (the bounty store's pattern): one
// load-mutate-save cycle runs to completion before the next starts,
// so two taps in the same moment can never load the same state and
// save over each other's changes.
let stateQueue = Promise.resolve();
function mutatePolls(fn) {
  const run = stateQueue.then(() => fn(loadState(), saveState));
  stateQueue = run.catch(() => {});
  return run;
}

function livePoll(state, pollId) {
  const poll = state[pollId];
  return poll && poll.v === RECORD_VERSION ? poll : null;
}

function findPendingPoll(state, authorId) {
  return Object.values(state).find(
    (p) => p && p.v === RECORD_VERSION && p.pending && !p.closed && p.authorId === authorId
  ) || null;
}

// --- words -------------------------------------------------------------------

// An option's cleaned form: trimmed, inner whitespace collapsed,
// capped at the button label limit. The fold is the dedupe key:
// case-insensitive over the cleaned form.
function cleanOption(text) {
  return String(text || '').trim().replace(/\s+/g, ' ').slice(0, MAX_OPTION_CHARS);
}
function foldOption(text) {
  return cleanOption(text).toLowerCase();
}

// --- counts ------------------------------------------------------------------

function countsFor(poll) {
  const counts = poll.options.map(() => 0);
  for (const picks of Object.values(poll.votes || {})) {
    if (!Array.isArray(picks)) continue;
    for (const i of picks) {
      if (Number.isInteger(i) && i >= 0 && i < counts.length) counts[i] += 1;
    }
  }
  return counts;
}

function voterCount(poll) {
  return Object.values(poll.votes || {}).filter((p) => Array.isArray(p) && p.length).length;
}

// The final standing: the counts, the most votes any option holds,
// and every option holding it. No votes at all means no winner.
function resultsFor(poll) {
  const counts = countsFor(poll);
  const top = counts.length ? Math.max(...counts) : 0;
  const winners = top > 0 ? counts.map((c, i) => (c === top ? i : -1)).filter((i) => i >= 0) : [];
  return { counts, top, winners, tie: winners.length > 1 };
}

// --- the card ----------------------------------------------------------------

function cardPayload(poll) {
  const counts = countsFor(poll);
  const totalVotes = counts.reduce((a, b) => a + b, 0);
  const voters = voterCount(poll);
  const res = poll.closed ? resultsFor(poll) : null;
  const rows = poll.options.map((label, i) => ({
    label,
    countText: `${counts[i]} · ${totalVotes ? Math.round((counts[i] / totalVotes) * 100) : 0}%`,
    pct: totalVotes ? Math.round((counts[i] / totalVotes) * 100) : 0,
    winner: !!(res && res.winners.includes(i)),
    tag: res && res.winners.length === 1 && res.winners[0] === i ? 'Winner' : null,
  }));
  let stateLine = null;
  let stateTone = 'dim';
  if (poll.pending) {
    stateLine = 'Waiting For Staff';
  } else if (poll.closed) {
    stateTone = 'gold';
    if (!res || !res.winners.length) stateLine = 'Final Results · No Votes Were Cast';
    else if (res.tie) stateLine = 'Final Results · It Is A Tie';
    else stateLine = 'Final Results';
  }
  return {
    question: poll.question,
    state: poll.pending ? 'review' : poll.closed ? 'closed' : 'open',
    byline: `Poll By ${poll.authorTag}`,
    stateLine,
    stateTone,
    rows,
    footLine: `${voters} Voter${voters === 1 ? '' : 's'} · ${totalVotes} Vote${totalVotes === 1 ? '' : 's'}`,
  };
}

async function renderPollCard(poll) {
  const png = await showoff.fetchCard('/poll', cardPayload(poll)).catch(() => null);
  return png ? [new AttachmentBuilder(png, { name: 'poll.png' })] : null;
}

// --- components ---------------------------------------------------------------

function pollRows(poll) {
  const rows = [];
  const btns = poll.options.map((opt, i) =>
    new ButtonBuilder()
      .setCustomId(`poll:vote:${poll.id}:${i}`)
      .setLabel(opt.slice(0, MAX_OPTION_CHARS))
      .setStyle(ButtonStyle.Secondary)
  );
  for (let i = 0; i < btns.length; i += 5) {
    rows.push(new ActionRowBuilder().addComponents(btns.slice(i, i + 5)));
  }
  rows.push(new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`poll:suggest:${poll.id}`)
      .setLabel('Suggest')
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`poll:close:${poll.id}`)
      .setLabel('Close Poll')
      .setStyle(ButtonStyle.Secondary)
  ));
  return rows;
}

function gateRow(poll) {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`poll:gate:${poll.id}:post`).setLabel('Post Poll').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`poll:gate:${poll.id}:deny`).setLabel('Deny').setStyle(ButtonStyle.Secondary)
  )];
}

// The live poll post: the drawn card with the buttons under it, and
// nothing else riding along (a payload built here that lands as an
// edit clears any old embeds and files itself).
function pollMessage(files, poll) {
  return {
    content: '',
    embeds: [],
    files,
    attachments: [],
    components: pollRows(poll),
    allowedMentions: { parse: [] },
  };
}

// The review post's fallback, used only when the card service is
// down at creation time: staff still see the exact draft they are
// approving. The live poll post itself never falls back (the gate's
// Post tap waits for the card service instead).
function reviewEmbed(poll) {
  return new EmbedBuilder()
    .setTitle(poll.question.slice(0, 256))
    .setDescription(
      poll.options.map((opt, i) => `${i + 1}. **${opt}**`).join('\n') +
        `\n\nPoll by ${poll.authorTag} for <#${poll.channelId}>`
    )
    .setColor(ZAMORAK_RED)
    .setFooter({ text: 'Staff: post it or deny it. It stays here until you do.' });
}

// The close fallback, used only when the card service is down at
// closing time: the poll still closes and its post still becomes
// the results, in plain embed words, rather than standing open with
// live buttons.
function resultsEmbed(poll) {
  const res = resultsFor(poll);
  const totalVotes = res.counts.reduce((a, b) => a + b, 0);
  const lines = poll.options.map((opt, i) => {
    const pct = totalVotes ? Math.round((res.counts[i] / totalVotes) * 100) : 0;
    const mark = res.winners.includes(i) ? ' 🏆' : '';
    return `${i + 1}. **${opt}** - ${res.counts[i]} vote${res.counts[i] === 1 ? '' : 's'} (${pct}%)${mark}`;
  });
  let head = 'Final Results';
  if (!res.winners.length) head = 'Final Results · No Votes Were Cast';
  else if (res.tie) head = 'Final Results · It Is A Tie';
  return new EmbedBuilder()
    .setTitle(poll.question.slice(0, 256))
    .setDescription(`${head}\n\n${lines.join('\n')}`)
    .setColor(ZAMORAK_RED)
    .setFooter({ text: `Poll by ${poll.authorTag} - closed` });
}

// --- creation -----------------------------------------------------------------

async function createPoll(interaction) {
  const question = interaction.options.getString('question');
  if (question.length > MAX_QUESTION_CHARS) {
    await interaction.reply({ content: 'Keep the question under 200 characters.', ephemeral: true });
    return;
  }
  const options = [];
  const seen = new Set();
  for (let i = 1; i <= MAX_START_OPTIONS; i++) {
    const raw = interaction.options.getString(`option${i}`);
    if (!raw) continue;
    const opt = cleanOption(raw);
    if (!opt) continue;
    const fold = foldOption(opt);
    if (seen.has(fold)) continue;
    seen.add(fold);
    options.push(opt);
  }
  if (options.length < 2) {
    await interaction.reply({ content: 'Give at least 2 different options.', ephemeral: true });
    return;
  }

  await interaction.deferReply({ ephemeral: true });
  const reviewChannelId = config.staffControls && config.staffControls.parentChannelId;
  const reviewChannel = reviewChannelId
    ? interaction.guild.channels.cache.get(reviewChannelId) ||
      (await interaction.guild.channels.fetch(reviewChannelId).catch(() => null))
    : null;
  if (!reviewChannel) {
    await interaction.editReply({ content: 'Staff review channel is not set up. Tell staff.' });
    return;
  }

  const poll = {
    v: RECORD_VERSION,
    id: crypto.randomBytes(8).toString('hex'),
    question,
    options,
    votes: {},
    authorTag: interaction.user.tag,
    authorId: interaction.user.id,
    channelId: interaction.channelId,
    messageId: null,
    reviewChannelId,
    reviewMessageId: null,
    createdAt: Date.now(),
    closed: false,
    closedAt: null,
    pending: true,
  };
  // One pending draft per user. Checked and saved with no await
  // between (inside the one mutation queue), so two quick /poll
  // runs cannot both slip through.
  const blocked = await mutatePolls((state, save) => {
    if (findPendingPoll(state, interaction.user.id)) return true;
    state[poll.id] = poll;
    save(state);
    return false;
  });
  if (blocked) {
    await interaction.editReply({
      content: 'You already have a poll waiting for staff review. Wait for a decision before sending another.',
    });
    return;
  }

  const files = await renderPollCard(poll);
  const review = await reviewChannel.send(
    files
      ? { content: '', embeds: [], files, attachments: [], components: gateRow(poll), allowedMentions: { parse: [] } }
      : { embeds: [reviewEmbed(poll)], components: gateRow(poll), allowedMentions: { parse: [] } }
  ).catch(() => null);
  if (!review) {
    await mutatePolls((state, save) => { delete state[poll.id]; save(state); });
    await interaction.editReply({ content: 'Could not send that poll to staff. Try again in a bit.' });
    return;
  }
  await mutatePolls((state, save) => {
    const saved = livePoll(state, poll.id);
    if (saved) { saved.reviewMessageId = review.id; save(state); }
  });
  await interaction.editReply({
    content: 'Poll sent to staff for approval. It posts in this channel if they approve it.',
  });
}

// --- the staff gate -------------------------------------------------------------

async function handleGate(interaction, pollId, action) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'Only staff can approve polls.', ephemeral: true });
    return;
  }
  const poll = await mutatePolls((state) => livePoll(state, pollId));
  if (!poll || !poll.pending) {
    await interaction.reply({ content: 'That poll draft is already handled.', ephemeral: true });
    return;
  }
  if (action === 'deny') {
    await mutatePolls((state, save) => {
      const saved = livePoll(state, pollId);
      if (saved) { saved.closed = true; saved.pending = false; saved.denied = true; save(state); }
    });
    await interaction.update({
      content: `Denied by ${interaction.user.tag}.`,
      embeds: [], files: [], attachments: [], components: [],
    });
    // Tell the author - they were told it posts if approved, so a
    // denial should not be silence (approved DM, ruling 2026-11-21).
    // A failed DM (closed DMs, left the server) is not an error.
    if (poll.authorId) {
      const author = await interaction.client.users.fetch(poll.authorId).catch(() => null);
      if (author) {
        await author.send(`Your poll "${poll.question}" was not posted. Staff reviewed it and passed this time.`).catch(() => {});
      }
    }
    return;
  }
  if (poll.closed) {
    await interaction.update({ content: 'The author closed that poll, so it is not posting.', embeds: [], files: [], attachments: [], components: [] });
    return;
  }
  const channel = interaction.guild.channels.cache.get(poll.channelId) ||
    (await interaction.guild.channels.fetch(poll.channelId).catch(() => null));
  if (!channel) {
    await interaction.reply({ content: 'That channel is gone, so the poll cannot post.', ephemeral: true });
    return;
  }
  // The live post is the drawn card or nothing: while the card
  // service is down the draft stays waiting rather than posting in
  // a lesser face.
  const files = await renderPollCard(poll);
  if (!files) {
    await interaction.reply({ content: 'The card service is down right now. The poll is still waiting for approval.', ephemeral: true });
    return;
  }
  // Claim the draft synchronously before the send, so two staff
  // clicking Post in the same moment can't both pass the pending
  // check and post it.
  const claimed = await mutatePolls((state, save) => {
    const saved = livePoll(state, pollId);
    if (!saved || !saved.pending) return false;
    saved.pending = false;
    save(state);
    return true;
  });
  if (!claimed) {
    await interaction.reply({ content: 'That poll draft is already handled.', ephemeral: true });
    return;
  }
  const msg = await channel.send(pollMessage(files, poll)).catch(() => null);
  if (!msg) {
    // Send failed: hand the draft back so staff can approve it again.
    await mutatePolls((state, save) => {
      const saved = livePoll(state, pollId);
      if (saved) { saved.pending = true; save(state); }
    });
    await interaction.reply({ content: 'Could not post that poll. It is still waiting for approval.', ephemeral: true });
    return;
  }
  await mutatePolls((state, save) => {
    const saved = livePoll(state, pollId);
    if (saved) { saved.messageId = msg.id; save(state); }
  });
  await interaction.update({
    content: `Posted in <#${poll.channelId}> by ${interaction.user.tag}.`,
    embeds: [], files: [], attachments: [], components: [],
  });
}

// --- voting ---------------------------------------------------------------------

async function handleVote(interaction, pollId, idx) {
  const poll = await mutatePolls((state) => livePoll(state, pollId));
  if (!poll) {
    await interaction.reply({ content: 'This poll has expired.', ephemeral: true });
    return;
  }
  if (poll.pending) {
    await interaction.reply({ content: 'This poll is still waiting on staff approval.', ephemeral: true });
    return;
  }
  if (poll.closed) {
    await interaction.reply({ content: 'This poll is closed.', ephemeral: true });
    return;
  }
  if (!Number.isInteger(idx) || idx < 0 || idx >= poll.options.length) {
    await interaction.reply({ content: 'That is not a valid choice.', ephemeral: true });
    return;
  }
  const userId = interaction.user.id;
  const updated = await mutatePolls((state, save) => {
    const saved = livePoll(state, pollId);
    if (!saved || saved.pending || saved.closed) return null;
    const picks = new Set(Array.isArray(saved.votes[userId]) ? saved.votes[userId] : []);
    if (picks.has(idx)) picks.delete(idx); else picks.add(idx);
    if (picks.size) saved.votes[userId] = [...picks].sort((a, b) => a - b);
    else delete saved.votes[userId];
    save(state);
    return saved;
  });
  if (!updated) {
    await interaction.reply({ content: 'This poll is closed.', ephemeral: true });
    return;
  }
  const files = await renderPollCard(updated);
  if (!files) {
    // The vote stands in the store; only the picture could not
    // refresh. Say so to the tapper instead of failing in silence.
    console.error(`[polls] card render failed on a vote for poll ${pollId}; the vote was saved`);
    await interaction.reply({ content: 'Your vote is counted. The card could not refresh just now.', ephemeral: true });
    return;
  }
  await interaction.update(pollMessage(files, updated));
  // Buttons are shared, so the card cannot show a voter their own
  // picks; the tapper gets them here, where only they can see.
  const mine = (updated.votes[userId] || []).map((i) => updated.options[i]);
  await interaction.followUp({
    content: mine.length ? `Your votes: ${mine.join(' · ')}` : 'You have no votes on this poll.',
    ephemeral: true,
  }).catch(() => {});
}

// --- suggest ----------------------------------------------------------------------

function buildSuggestModal(poll) {
  const input = new TextInputBuilder()
    .setCustomId('option')
    .setLabel('New Option')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(MAX_OPTION_CHARS)
    .setPlaceholder('Type the option to add');
  return new ModalBuilder()
    .setCustomId(`poll:suggest:${poll.id}`)
    .setTitle('Suggest An Option')
    .addLabelComponents(labelForTextInput(input));
}

async function handleSuggestButton(interaction, pollId) {
  const poll = await mutatePolls((state) => livePoll(state, pollId));
  if (!poll) {
    await interaction.reply({ content: 'This poll has expired.', ephemeral: true });
    return;
  }
  if (poll.pending) {
    await interaction.reply({ content: 'This poll is still waiting on staff approval.', ephemeral: true });
    return;
  }
  if (poll.closed) {
    await interaction.reply({ content: 'This poll is closed.', ephemeral: true });
    return;
  }
  if (poll.options.length >= MAX_OPTIONS) {
    await interaction.reply({ content: `This poll already has ${MAX_OPTIONS} options, the most a poll post can hold.`, ephemeral: true });
    return;
  }
  await interaction.showModal(buildSuggestModal(poll));
}

async function handlePollModal(interaction) {
  // customId: poll:suggest:<pollId>
  const pollId = interaction.customId.split(':')[2];
  const raw = interaction.fields.getTextInputValue('option');
  await interaction.deferReply({ ephemeral: true });
  const option = cleanOption(raw);
  if (!option) {
    await interaction.editReply({ content: 'That option came through blank.' });
    return;
  }
  const outcome = await mutatePolls((state, save) => {
    const saved = livePoll(state, pollId);
    if (!saved) return { kind: 'gone' };
    if (saved.pending) return { kind: 'pending' };
    if (saved.closed) return { kind: 'closed' };
    if (saved.options.some((o) => foldOption(o) === foldOption(option))) return { kind: 'duplicate' };
    if (saved.options.length >= MAX_OPTIONS) return { kind: 'full' };
    saved.options.push(option);
    save(state);
    return { kind: 'added', poll: saved };
  });
  if (outcome.kind === 'gone') { await interaction.editReply({ content: 'This poll has expired.' }); return; }
  if (outcome.kind === 'pending') { await interaction.editReply({ content: 'This poll is still waiting on staff approval.' }); return; }
  if (outcome.kind === 'closed') { await interaction.editReply({ content: 'This poll is closed.' }); return; }
  if (outcome.kind === 'duplicate') { await interaction.editReply({ content: 'That option is already on the poll.' }); return; }
  if (outcome.kind === 'full') { await interaction.editReply({ content: `This poll already has ${MAX_OPTIONS} options, the most a poll post can hold.` }); return; }

  const poll = outcome.poll;
  const files = await renderPollCard(poll);
  let refreshed = false;
  if (files && poll.channelId && poll.messageId) {
    const channel = interaction.guild.channels.cache.get(poll.channelId) ||
      (await interaction.guild.channels.fetch(poll.channelId).catch(() => null));
    const msg = channel ? await channel.messages.fetch(poll.messageId).catch(() => null) : null;
    if (msg) refreshed = !!(await msg.edit(pollMessage(files, poll)).catch(() => null));
  }
  if (!refreshed) {
    console.error(`[polls] poll post refresh failed after a suggestion on poll ${pollId}; the option was saved`);
    await interaction.editReply({ content: 'Your option was added, but the poll post could not be refreshed just now.' });
    return;
  }
  await interaction.editReply({ content: 'Added. It is on the poll now.' });
}

// --- close -------------------------------------------------------------------------

async function handleClose(interaction, pollId) {
  const poll = await mutatePolls((state) => livePoll(state, pollId));
  if (!poll) {
    await interaction.reply({ content: 'This poll has expired.', ephemeral: true });
    return;
  }
  if (poll.pending) {
    await interaction.reply({ content: 'This poll is still waiting on staff approval.', ephemeral: true });
    return;
  }
  if (poll.closed) {
    await interaction.reply({ content: 'This poll is already closed.', ephemeral: true });
    return;
  }
  if (poll.authorId !== interaction.user.id && !isStaff(interaction)) {
    await interaction.reply({ content: 'Only the poll author or staff can close this poll.', ephemeral: true });
    return;
  }
  const closed = await mutatePolls((state, save) => {
    const saved = livePoll(state, pollId);
    if (!saved || saved.closed) return null;
    saved.closed = true;
    saved.closedAt = Date.now();
    save(state);
    return saved;
  });
  if (!closed) {
    await interaction.reply({ content: 'This poll is already closed.', ephemeral: true });
    return;
  }
  const files = await renderPollCard(closed);
  if (files) {
    await interaction.update({
      content: '', embeds: [], files, attachments: [], components: [],
      allowedMentions: { parse: [] },
    });
  } else {
    console.error(`[polls] card render failed at close for poll ${pollId}; the results went up as an embed`);
    await interaction.update({
      content: '', embeds: [resultsEmbed(closed)], files: [], attachments: [], components: [],
      allowedMentions: { parse: [] },
    });
  }
  const voters = voterCount(closed);
  await interaction.followUp({
    content: `Closed **${closed.question}** with ${voters} voter${voters === 1 ? '' : 's'}.`,
    ephemeral: true,
  }).catch(() => {});
}

// --- routing -------------------------------------------------------------------------

async function handlePollButton(interaction) {
  // customId: poll:vote:<pollId>:<optionIdx> | poll:suggest:<pollId>
  // | poll:close:<pollId> | poll:gate:<pollId>:<post|deny>
  const parts = interaction.customId.split(':');
  if (parts[1] === 'gate') return handleGate(interaction, parts[2], parts[3]);
  if (parts[1] === 'close') return handleClose(interaction, parts[2]);
  if (parts[1] === 'suggest') return handleSuggestButton(interaction, parts[2]);
  if (parts[1] === 'vote') return handleVote(interaction, parts[2], parseInt(parts[3], 10));
  return undefined;
}

const commands = [
  {
    data: (() => {
      const b = new SlashCommandBuilder()
        .setName('poll')
        .setDescription('Start a poll for the clan to vote on (staff approve it first)');
      b.addStringOption((o) => o.setName('question').setDescription('The question').setRequired(true).setMaxLength(MAX_QUESTION_CHARS));
      for (let i = 1; i <= MAX_START_OPTIONS; i++) {
        b.addStringOption((o) => o.setName(`option${i}`).setDescription(`Option ${i}`).setRequired(i <= 2).setMaxLength(MAX_OPTION_CHARS));
      }
      return b;
    })(),
    run: createPoll,
  },
];

module.exports = {
  commands,
  handlePollButton,
  handlePollModal,
  _internals: {
    STATE_FILE,
    MAX_OPTIONS,
    MAX_START_OPTIONS,
    cleanOption,
    foldOption,
    countsFor,
    voterCount,
    resultsFor,
    cardPayload,
    pollRows,
    gateRow,
    loadState,
    mutatePolls,
    livePoll,
    findPendingPoll,
  },
};
