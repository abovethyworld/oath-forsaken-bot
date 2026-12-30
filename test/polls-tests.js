// Tests for the rebuilt /poll (src/community/polls.js, Dec 30,
// 2026): the registration, the option cleaning and dedupe fold,
// the legacy-record refusal at every door, the multi-vote counts
// and results, the embed shaping (live-text rows, block bars,
// footer state), the component budget at the option cap, the
// embed size at the cap, counts staying true under concurrent
// toggles, the gate's deny-after-post refusal, a suggestion whose
// post was deleted, and the full handler flow (create -> staff
// gate -> vote -> suggest -> close) against fake interactions.
// Run with: node test/polls-tests.js
// Stubs only: the store lives in memory. No Discord, no card
// service, no real data/ reads or writes.
const assert = require('node:assert');
const path = require('node:path');
const { Collection } = require('discord.js');

// In-memory store in place of the data/ files, installed before
// the module under test loads (the bounty-controls tests' shape).
const files = new Map();
const clone = (v) => JSON.parse(JSON.stringify(v));
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
require.cache[storePath].exports = {
  ...realStore,
  loadJsonSafe: (file, fallback, validate) => {
    if (!files.has(file)) return fallback();
    const data = clone(files.get(file));
    if (validate && !validate(data)) return fallback();
    return data;
  },
  loadJsonPlain: (file, fallback) => (files.has(file) ? clone(files.get(file)) : fallback),
  atomicWrite: (file, data) => { files.set(file, clone(data)); },
};
const dbPath = require.resolve('../src/db');
require('../src/db');
require.cache[dbPath].exports = {
  backendMode: () => 'sqlite',
  readStore: (name) => {
    const file = path.join(__dirname, '..', 'data', `${name}.json`);
    return files.has(file) ? { found: true, value: clone(files.get(file)) } : { found: false, value: null };
  },
  storeUpdatedAt: () => 1,
  verifyRead: () => {},
};

const polls = require('../src/community/polls');
const config = require('../src/config');
const I = polls._internals;
const STATE_FILE = I.STATE_FILE;
const REVIEW_CHANNEL_ID = config.staffControls.parentChannelId;
const ORIGIN_CHANNEL_ID = 'origin-channel';
const HOUSE_RED = 0x6B0E0E;
const GOLD = 0xE6CC80;

let passed = 0;
function ok(name) { passed += 1; console.log(`ok ${passed} - ${name}`); }

function memberFake(staff) {
  return {
    roles: { cache: new Collection() },
    permissions: { has: () => !!staff },
  };
}

function channelFake(id) {
  return {
    id,
    sent: [],
    async send(payload) { const msg = { id: `${id}-msg-${this.sent.length + 1}`, payload }; this.sent.push(msg); return msg; },
    messages: {
      async fetch(mid) {
        const msg = channelFake.edited.get(mid);
        if (!msg) throw new Error('unknown message');
        return msg;
      },
    },
  };
}
channelFake.edited = new Map();

function guildFake(channels) {
  const cache = new Collection(channels.map((c) => [c.id, c]));
  return { channels: { cache, fetch: async (id) => cache.get(id) || null } };
}

function interactionFake({ userId = 'user-1', tag = 'userone', staff = false, channelId = ORIGIN_CHANNEL_ID, guild, options = {}, customId = null, fieldValue = null }) {
  const calls = { replies: [], edits: [], updates: [], followUps: [], modals: [], dms: [] };
  const ix = {
    user: { id: userId, tag },
    member: memberFake(staff),
    channelId,
    guild,
    customId,
    options: { getString: (name) => (name in options ? options[name] : null) },
    fields: { getTextInputValue: () => fieldValue },
    client: { users: { fetch: async (id) => ({ id, send: async (text) => { calls.dms.push(text); } }) } },
    calls,
    async reply(p) { calls.replies.push(p); ix.replied = true; },
    async deferReply() { ix.deferred = true; },
    async editReply(p) { calls.edits.push(p); },
    async update(p) { calls.updates.push(p); },
    async followUp(p) { calls.followUps.push(p); },
    async showModal(m) { calls.modals.push(m); },
  };
  return ix;
}

function storedPolls() {
  return files.get(STATE_FILE) || {};
}

function embedOf(payload) {
  assert.ok(payload && Array.isArray(payload.embeds) && payload.embeds.length === 1, 'the payload carries exactly one embed');
  return payload.embeds[0].data;
}

async function main() {
  // ---- registration -----------------------------------------------------------
  {
    assert.strictEqual(polls.commands.length, 1);
    const json = polls.commands[0].data.toJSON();
    assert.strictEqual(json.name, 'poll');
    const opts = json.options || [];
    assert.strictEqual(opts.length, 11, 'question plus ten option fields');
    assert.strictEqual(opts[0].name, 'question');
    assert.strictEqual(opts[0].required, true);
    assert.strictEqual(opts[1].required, true, 'option1 required');
    assert.strictEqual(opts[2].required, true, 'option2 required');
    assert.strictEqual(opts[3].required, false, 'option3 optional');
    assert.strictEqual(opts[10].name, 'option10');
    ok('/poll registers once: question plus option1..option10, two options required');
  }

  // ---- option words -------------------------------------------------------------
  {
    assert.strictEqual(I.cleanOption('  Lethal   Company  '), 'Lethal Company');
    assert.strictEqual(I.cleanOption('x'.repeat(120)).length, 80);
    assert.strictEqual(I.foldOption('PEAK'), I.foldOption(' peak '));
    assert.strictEqual(I.foldOption('R.E.P.O.'), 'r.e.p.o.');
    ok('options clean to trimmed, collapsed, 80 chars; the fold ignores case and spacing');
  }

  // ---- counts and results -----------------------------------------------------------
  {
    const poll = { options: ['A', 'B', 'C'], votes: { u1: [0, 1], u2: [0], u3: [1, 2], u4: [] } };
    assert.deepStrictEqual(I.countsFor(poll), [2, 2, 1]);
    assert.strictEqual(I.voterCount(poll), 3, 'an empty pick list is not a voter');
    const res = I.resultsFor(poll);
    assert.strictEqual(res.top, 2);
    assert.deepStrictEqual(res.winners, [0, 1]);
    assert.strictEqual(res.tie, true);
    const clear = I.resultsFor({ options: ['A', 'B'], votes: { u1: [1], u2: [1], u3: [0] } });
    assert.deepStrictEqual(clear.winners, [1]);
    assert.strictEqual(clear.tie, false);
    const none = I.resultsFor({ options: ['A', 'B'], votes: {} });
    assert.deepStrictEqual(none.winners, [], 'no votes means no winner');
    ok('multi-vote counts, voter count, winner, tie and no-vote results all read right');
  }

  // ---- the embed face -------------------------------------------------------------------
  {
    assert.strictEqual(I.barText(0), '░'.repeat(12));
    assert.strictEqual(I.barText(100), '█'.repeat(12));
    assert.strictEqual(I.barText(50), '█'.repeat(6) + '░'.repeat(6));
    const base = { question: 'Q?', authorTag: 'userone', pending: false, closed: false, options: ['PEAK', 'R.E.P.O.'], votes: { u1: [0], u2: [0, 1] } };
    const open = I.pollEmbed(base).data;
    assert.strictEqual(open.title, 'Q?');
    assert.strictEqual(open.color, HOUSE_RED, 'an open poll wears the house red sidebar');
    assert.strictEqual(open.description,
      '**PEAK**\n`████████░░░░` | 67% (2)\n\n**R.E.P.O.**\n`████░░░░░░░░` | 33% (1)');
    assert.strictEqual(open.footer.text, 'Poll By userone · 2 Voters · Open');
    const fresh = I.pollEmbed({ ...base, votes: {} }).data;
    assert.ok(fresh.description.includes('`░░░░░░░░░░░░` | 0% (0)'), 'zero votes: empty bars, zero counts');
    assert.strictEqual(fresh.footer.text, 'Poll By userone · 0 Voters · Open');
    const closed = I.pollEmbed({ ...base, closed: true }).data;
    assert.strictEqual(closed.color, GOLD, 'the closed results take the gold sidebar');
    assert.ok(closed.description.startsWith('**PEAK** 🏆'), 'the winning row carries the trophy');
    assert.strictEqual(closed.footer.text, 'Poll By userone · 2 Voters · Final Results');
    const tied = I.pollEmbed({ ...base, closed: true, votes: { u1: [0], u2: [1] } }).data;
    assert.strictEqual(tied.footer.text, 'Poll By userone · 2 Voters · Final Results · It Is A Tie');
    assert.strictEqual((tied.description.match(/🏆/g) || []).length, 2, 'a tie trophies both rows');
    const none = I.pollEmbed({ ...base, closed: true, votes: {} }).data;
    assert.strictEqual(none.footer.text, 'Poll By userone · 0 Voters · Final Results · No Votes Were Cast');
    assert.ok(!none.description.includes('🏆'));
    const review = I.pollEmbed({ ...base, pending: true, votes: {} }).data;
    assert.strictEqual(review.color, HOUSE_RED);
    assert.strictEqual(review.footer.text, 'Poll By userone · 0 Voters · Waiting For Staff');
    ok('the embed shapes open, zero-vote, review, winner, tie and no-vote states in live text');
  }

  // ---- embed size at the cap --------------------------------------------------------------
  {
    const long = 'L'.repeat(80);
    const poll = {
      question: 'Q'.repeat(200), authorTag: 'userone', pending: false, closed: false,
      options: Array.from({ length: I.MAX_OPTIONS }, (_, i) => `${long.slice(0, 76)} ${i}`.slice(0, 80)),
      votes: { u1: [0], u2: [0] },
    };
    const e = I.pollEmbed(poll).data;
    assert.ok(e.description.length <= 4096, `description ${e.description.length} inside the 4096 limit`);
    const total = (e.title || '').length + e.description.length + (e.footer.text || '').length;
    assert.ok(total <= 6000, `embed total ${total} inside the 6000 limit, no compromise at the cap`);
    const rows = I.pollRows({ id: 'p80', options: [long, 'B'] });
    const label = rows[0].components[0].data.label;
    assert.strictEqual(label, long, 'an 80-character option stands whole on its button');
    ok('at the cap the embed fits Discord\u2019s limits whole, and an 80-char option fits its button');
  }

  // ---- component budget ------------------------------------------------------------------
  {
    const full = { id: 'p1', options: Array.from({ length: I.MAX_OPTIONS }, (_, i) => `Option ${i + 1}`) };
    const rows = I.pollRows(full);
    assert.strictEqual(rows.length, 5, 'a full poll is five rows');
    const total = rows.reduce((n, r) => n + r.components.length, 0);
    assert.strictEqual(total, 22, '20 vote buttons plus Suggest and Close Poll');
    assert.ok(total <= 25 && rows.length <= 5, 'inside the Discord limits');
    const small = I.pollRows({ id: 'p2', options: ['A', 'B'] });
    assert.strictEqual(small.length, 2);
    const kinds = small.flatMap((r) => r.components.map((c) => c.data.custom_id));
    assert.ok(kinds.includes('poll:suggest:p2') && kinds.includes('poll:close:p2'));
    const labels = small.flatMap((r) => r.components.map((c) => c.data.label));
    assert.ok(labels.includes('A') && labels.includes('B'), 'vote buttons carry the option names themselves');
    const all = [...rows, ...small].flatMap((r) => r.components);
    assert.ok(all.every((c) => c.data.style === 2), 'every poll button is grey (Secondary)');
    ok('the layout holds the 25-component budget at the 20-option cap; all buttons grey, named for their options');
  }

  // ---- the full flow ----------------------------------------------------------------------
  const reviewChannel = channelFake(REVIEW_CHANNEL_ID);
  const originChannel = channelFake(ORIGIN_CHANNEL_ID);
  const guild = guildFake([reviewChannel, originChannel]);

  let pollId;
  {
    const ix = interactionFake({ guild, options: { question: 'What game tonight?', option1: 'PEAK', option2: 'R.E.P.O.', option3: ' peak ' } });
    await polls.commands[0].run(ix);
    const all = Object.values(storedPolls());
    assert.strictEqual(all.length, 1, 'the folded duplicate starting option is dropped, one draft saved');
    const poll = all[0];
    pollId = poll.id;
    assert.deepStrictEqual(poll.options, ['PEAK', 'R.E.P.O.']);
    assert.strictEqual(poll.pending, true);
    assert.strictEqual(reviewChannel.sent.length, 1, 'the review post went to the staff channel');
    const reviewPayload = reviewChannel.sent[0].payload;
    const reviewEmbed = embedOf(reviewPayload);
    assert.ok(reviewEmbed.footer.text.includes('Waiting For Staff'), 'the review post is the poll embed in its waiting state');
    assert.deepStrictEqual(reviewPayload.components[0].components.map((c) => c.data.custom_id), [`poll:gate:${pollId}:post`, `poll:gate:${pollId}:deny`]);
    assert.ok(ix.calls.edits.at(-1).content.includes('sent to staff for approval'));
    ok('create: the draft waits as an embed review post with Post Poll and Deny');
  }
  {
    const ix = interactionFake({ guild, options: { question: 'Another?', option1: 'A', option2: 'B' } });
    await polls.commands[0].run(ix);
    assert.strictEqual(Object.keys(storedPolls()).length, 1, 'no second draft while one waits');
    assert.ok(ix.calls.edits.at(-1).content.includes('already have a poll waiting'));
    const thin = interactionFake({ guild, userId: 'user-2', options: { question: 'Thin?', option1: 'Same', option2: ' same ' } });
    await polls.commands[0].run(thin);
    assert.ok(thin.calls.replies.at(-1).content.includes('at least 2 different options'));
    ok('create: one pending draft per member; fewer than 2 different options refused');
  }
  {
    const notStaff = interactionFake({ guild, userId: 'user-9', customId: `poll:gate:${pollId}:post` });
    await polls.handlePollButton(notStaff);
    assert.ok(notStaff.calls.replies.at(-1).content.includes('Only staff can approve'));
    assert.strictEqual(storedPolls()[pollId].pending, true);
    const staff = interactionFake({ guild, userId: 'staff-1', tag: 'staffone', staff: true, customId: `poll:gate:${pollId}:post` });
    await polls.handlePollButton(staff);
    const poll = storedPolls()[pollId];
    assert.strictEqual(poll.pending, false);
    assert.strictEqual(originChannel.sent.length, 1, 'the poll posted in the channel it was created in');
    assert.strictEqual(poll.messageId, originChannel.sent[0].id);
    const post = originChannel.sent[0].payload;
    const postEmbed = embedOf(post);
    assert.ok(postEmbed.footer.text.endsWith('· Open'), 'the live post is the open embed');
    assert.strictEqual(post.components.length, 2, 'embed plus vote row and control row');
    assert.ok(staff.calls.updates.at(-1).content.includes('Posted in'));
    ok('gate: a member tap is refused; a staff Post tap puts the poll live');
  }
  {
    // A Deny tap that lands after the poll already posted must do
    // nothing: the record stays live, no denial, no author DM.
    const late = interactionFake({ guild, userId: 'staff-1', tag: 'staffone', staff: true, customId: `poll:gate:${pollId}:deny` });
    await polls.handlePollButton(late);
    const poll = storedPolls()[pollId];
    assert.ok(late.calls.replies.at(-1).content.includes('already handled'));
    assert.strictEqual(poll.closed, false, 'a late deny does not close a standing poll on the record');
    assert.strictEqual(poll.denied, undefined);
    assert.strictEqual(late.calls.dms.length, 0, 'a late deny sends no DM');
    ok('gate: a deny that lands after the post is refused and changes nothing');
  }
  {
    // A second poll, denied at the gate: the author hears about it.
    const ix = interactionFake({ guild, userId: 'user-2', tag: 'usertwo', options: { question: 'Deny me?', option1: 'A', option2: 'B' } });
    await polls.commands[0].run(ix);
    const draft = Object.values(storedPolls()).find((p) => p.question === 'Deny me?');
    const staff = interactionFake({ guild, userId: 'staff-1', tag: 'staffone', staff: true, customId: `poll:gate:${draft.id}:deny` });
    await polls.handlePollButton(staff);
    const saved = storedPolls()[draft.id];
    assert.ok(saved.closed && saved.denied && !saved.pending);
    assert.strictEqual(originChannel.sent.length, 1, 'a denied poll never posts');
    assert.strictEqual(staff.calls.dms.length, 1, 'the author is told by DM');
    assert.ok(staff.calls.dms[0].includes('was not posted'));
    ok('gate: Deny closes the draft, it never posts, and the author is told');
  }

  async function vote(userId, idx, target = pollId) {
    const ix = interactionFake({ guild, userId, customId: `poll:vote:${target}:${idx}` });
    await polls.handlePollButton(ix);
    return ix;
  }
  {
    let ix = await vote('user-1', 0);
    assert.deepStrictEqual(storedPolls()[pollId].votes, { 'user-1': [0] });
    const upd = embedOf(ix.calls.updates.at(-1));
    assert.ok(upd.description.includes('100% (1)'), 'the vote re-posts the embed with the new counts');
    assert.ok(ix.calls.followUps.at(-1).content.includes('PEAK'));
    ix = await vote('user-1', 1);
    assert.deepStrictEqual(storedPolls()[pollId].votes['user-1'], [0, 1], 'a second option adds, never replaces');
    ix = await vote('user-1', 0);
    assert.deepStrictEqual(storedPolls()[pollId].votes['user-1'], [1], 'tapping a picked option removes it');
    assert.ok(ix.calls.followUps.at(-1).content.includes('R.E.P.O.'));
    ix = await vote('user-1', 1);
    assert.deepStrictEqual(storedPolls()[pollId].votes, {}, 'removing the last pick clears the record');
    assert.ok(ix.calls.followUps.at(-1).content.includes('no votes'));
    const bad = await vote('user-1', 7);
    assert.ok(bad.calls.replies.at(-1).content.includes('not a valid choice'));
    ok('vote: taps toggle per option, several picks stand at once, picks read back to the tapper');
  }
  {
    // Counts stay true when two voters tap at the same time:
    // interleaved toggles through the real handlers, settled
    // through the one mutation queue, then one more render reads
    // the store back exactly.
    const ix = interactionFake({ guild, userId: 'user-3', tag: 'userthree', options: { question: 'Race?', option1: 'A', option2: 'B' } });
    await polls.commands[0].run(ix);
    const race = Object.values(storedPolls()).find((p) => p.question === 'Race?');
    const staff = interactionFake({ guild, userId: 'staff-1', tag: 'staffone', staff: true, customId: `poll:gate:${race.id}:post` });
    await polls.handlePollButton(staff);
    await Promise.all([
      vote('user-a', 0, race.id), vote('user-a', 0, race.id), vote('user-a', 1, race.id),
      vote('user-b', 0, race.id), vote('user-b', 1, race.id), vote('user-b', 1, race.id),
    ]);
    assert.deepStrictEqual(storedPolls()[race.id].votes, { 'user-a': [1], 'user-b': [0] },
      'paired toggles net out, single taps stand, nothing is lost or doubled');
    assert.deepStrictEqual(I.countsFor(storedPolls()[race.id]), [1, 1]);
    const settle = await vote('user-a', 1, race.id);
    const shown = embedOf(settle.calls.updates.at(-1));
    assert.strictEqual(shown.description, I.pollEmbed(storedPolls()[race.id]).data.description,
      'the next render after the race reads the store exactly');
    await vote('user-a', 1, race.id);
    ok('vote: concurrent toggles from two voters settle to the true counts');
  }

  {
    const openIx = interactionFake({ guild, userId: 'user-2', customId: `poll:suggest:${pollId}` });
    await polls.handlePollButton(openIx);
    assert.strictEqual(openIx.calls.modals.length, 1, 'Suggest opens the modal');
    const modal = openIx.calls.modals[0].toJSON();
    assert.strictEqual(modal.custom_id, `poll:suggest:${pollId}`);
    // The standing post the modal submit refreshes: register the
    // fake message the edit lands on.
    const pollMsg = { id: storedPolls()[pollId].messageId, edits: [], async edit(p) { this.edits.push(p); return this; } };
    channelFake.edited.set(pollMsg.id, pollMsg);
    const submit = interactionFake({ guild, userId: 'user-2', customId: `poll:suggest:${pollId}`, fieldValue: '  Lethal   Company ' });
    await polls.handlePollModal(submit);
    assert.deepStrictEqual(storedPolls()[pollId].options, ['PEAK', 'R.E.P.O.', 'Lethal Company']);
    assert.strictEqual(pollMsg.edits.length, 1, 'the poll post was refreshed in place');
    assert.strictEqual(pollMsg.edits[0].components.length, 2, 'three vote buttons still fit one row plus the control row');
    assert.ok(embedOf(pollMsg.edits[0]).description.includes('**Lethal Company**'), 'the refreshed embed carries the new row');
    assert.ok(submit.calls.edits.at(-1).content.includes('Added'));
    const dupe = interactionFake({ guild, userId: 'user-3', customId: `poll:suggest:${pollId}`, fieldValue: 'lethal company' });
    await polls.handlePollModal(dupe);
    assert.ok(dupe.calls.edits.at(-1).content.includes('already on the poll'));
    assert.strictEqual(storedPolls()[pollId].options.length, 3, 'a folded duplicate adds nothing');
    ok('suggest: the typed option joins at once; a case-folded duplicate is refused to the tapper only');
  }
  {
    // The poll post was deleted after the poll went live: the
    // suggestion still lands on the record and the tapper is
    // told the post could not be refreshed, never an error.
    channelFake.edited.delete(storedPolls()[pollId].messageId);
    const ghost = interactionFake({ guild, userId: 'user-2', customId: `poll:suggest:${pollId}`, fieldValue: 'Ghost Option' });
    await polls.handlePollModal(ghost);
    assert.ok(storedPolls()[pollId].options.includes('Ghost Option'), 'the option stands on the record');
    assert.ok(ghost.calls.edits.at(-1).content.includes('could not be refreshed'), 'the tapper hears the post is gone, softly');
    const pollMsg = { id: storedPolls()[pollId].messageId, edits: [], async edit(p) { this.edits.push(p); return this; } };
    channelFake.edited.set(pollMsg.id, pollMsg);
    ok('suggest: a deleted poll post fails soft - the option lands, the tapper is told');
  }
  {
    // Fill the poll to the cap through the same door, then one more.
    let n = storedPolls()[pollId].options.length;
    for (; n < I.MAX_OPTIONS; n++) {
      const ix = interactionFake({ guild, userId: 'user-2', customId: `poll:suggest:${pollId}`, fieldValue: `Filler ${n + 1}` });
      await polls.handlePollModal(ix);
    }
    assert.strictEqual(storedPolls()[pollId].options.length, I.MAX_OPTIONS);
    const over = interactionFake({ guild, userId: 'user-2', customId: `poll:suggest:${pollId}`, fieldValue: 'One Too Many' });
    await polls.handlePollModal(over);
    assert.ok(over.calls.edits.at(-1).content.includes('the most a poll post can hold'));
    const btn = interactionFake({ guild, userId: 'user-2', customId: `poll:suggest:${pollId}` });
    await polls.handlePollButton(btn);
    assert.ok(btn.calls.replies.at(-1).content.includes('the most a poll post can hold'), 'a full poll refuses before the modal opens');
    ok('suggest: the 20-option cap refuses at the modal and at the button');
  }
  {
    const stranger = interactionFake({ guild, userId: 'user-9', customId: `poll:close:${pollId}` });
    await polls.handlePollButton(stranger);
    assert.ok(stranger.calls.replies.at(-1).content.includes('Only the poll author or staff'));
    assert.strictEqual(storedPolls()[pollId].closed, false);
    await vote('user-1', 0);
    await vote('user-2', 0);
    await vote('user-2', 1);
    const author = interactionFake({ guild, userId: 'user-1', customId: `poll:close:${pollId}` });
    await polls.handlePollButton(author);
    const poll = storedPolls()[pollId];
    assert.strictEqual(poll.closed, true);
    const update = author.calls.updates.at(-1);
    assert.deepStrictEqual(update.components, [], 'closing strips the buttons');
    const results = embedOf(update);
    assert.strictEqual(results.color, GOLD, 'closing posts the gold results embed');
    assert.ok(results.footer.text.endsWith('· Final Results'));
    assert.ok(results.description.includes('**PEAK** 🏆'), 'the winner is called out on its row');
    const again = interactionFake({ guild, userId: 'user-1', customId: `poll:close:${pollId}` });
    await polls.handlePollButton(again);
    assert.ok(again.calls.replies.at(-1).content.includes('already closed'));
    const lateVote = await vote('user-3', 1);
    assert.ok(lateVote.calls.replies.at(-1).content.includes('closed'));
    ok('close: author or staff only; the post becomes the results embed, buttons off');
  }

  // ---- legacy records at every door ---------------------------------------------------------
  {
    const legacy = { id: 'old1', question: 'Old?', options: ['A', 'B'], votes: { u: 0 }, pending: false, closed: false, authorId: 'user-1', channelId: ORIGIN_CHANNEL_ID };
    files.set(STATE_FILE, { ...storedPolls(), old1: legacy });
    assert.strictEqual(I.livePoll(storedPolls(), 'old1'), null, 'no version mark reads as expired');
    assert.strictEqual(I.findPendingPoll({ old1: { ...legacy, pending: true } }, 'user-1'), null);
    const v = await vote('user-1', 0, 'old1');
    assert.ok(v.calls.replies.at(-1).content.includes('expired'), 'vote door refuses a legacy record');
    const s = interactionFake({ guild, userId: 'user-1', customId: 'poll:suggest:old1' });
    await polls.handlePollButton(s);
    assert.ok(s.calls.replies.at(-1).content.includes('expired'), 'suggest door refuses a legacy record');
    const m = interactionFake({ guild, userId: 'user-1', customId: 'poll:suggest:old1', fieldValue: 'New' });
    await polls.handlePollModal(m);
    assert.ok(m.calls.edits.at(-1).content.includes('expired'), 'suggest modal door refuses a legacy record');
    const c = interactionFake({ guild, userId: 'user-1', customId: 'poll:close:old1' });
    await polls.handlePollButton(c);
    assert.ok(c.calls.replies.at(-1).content.includes('expired'), 'close door refuses a legacy record');
    const g = interactionFake({ guild, userId: 'staff-1', tag: 'staffone', staff: true, customId: 'poll:gate:old1:post' });
    await polls.handlePollButton(g);
    assert.ok(g.calls.replies.at(-1).content.includes('already handled'), 'gate door refuses a legacy record');
    assert.deepStrictEqual(storedPolls().old1, legacy, 'the legacy record itself is never touched');
    ok('legacy records (no version mark) read as expired at every door, history untouched');
  }

  console.log(`\n${passed} poll tests passed`);
}

main().catch((err) => { console.error(err); process.exit(1); });
