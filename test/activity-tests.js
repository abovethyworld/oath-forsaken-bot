// Tests for member activity (Dec 11, 2026): src/cards/activity.js counting
// engine (messages, voice sessions, buckets, ranks, rollup, backfill
// merge), the card render, the /activity payload and its buttons, and
// the index/buttons/commands wiring. Run with:
//   node test/activity-tests.js
// Engine tests drive the exported internals with injected clocks; the
// Discord adapters get plain stub objects. No network, no real data/
// (the suite runner sandboxes the tree).
const assert = require('node:assert');

const config = require('../src/config');
const activity = require('../src/cards/activity');
const T = activity._test;

const NOW = Date.UTC(2026, 11, 11, 15, 0, 0); // Dec 11, 2026 15:00 UTC
const H = 3600 * 1000;
const D = 24 * H;
const U1 = '111111111111111111';
const U2 = '222222222222222222';
const U3 = '333333333333333333';
const CH_A = 'aaaaaaaaaaaaaaaaaa'.replace(/a/g, '1');
const CH_B = '222222222222222222';
const CH_C = '333333333333333333';

function fresh(now = NOW) {
  // wipe(), not reset()+ensureLoaded(): reset reloads data/activity.json
  // from disk, and a previous direct (non-sandbox) run of this file left
  // a fixture message in the standing copy's data dir, which then leaked
  // into the counts (the phantom 4th message, Dec 16, 2026). wipe starts
  // from a pristine in-memory store; startedAt is stamped to `now`
  // because the backfill merge reads cc.startedAt as its floor.
  T.wipe();
  T.raw().startedAt = now;
  T.raw().cc.startedAt = now;
}

async function run() {
  // ---- Message counting through the Discord adapter -----------------
  {
    fresh();
    const msg = (author, channelId, guildId = config.guildId) => ({
      guild: { id: guildId }, author, channelId,
    });
    activity.onMessage(msg({ id: U1, bot: false }, CH_A));
    activity.onMessage(msg({ id: U1, bot: false }, CH_A));
    activity.onMessage(msg({ id: U1, bot: false }, CH_B)); // a thread id counts the same way
    activity.onMessage(msg({ id: U2, bot: true }, CH_A)); // bots never count
    activity.onMessage(msg({ id: U2, bot: false }, CH_A, '999999999999999999')); // other guilds never count
    activity.onMessage(null);
    const w = T.windowTotals(U1, 24, NOW + 1000);
    assert.strictEqual(w.m, 3, 'three human messages counted');
    assert.strictEqual(w.mc[CH_A], 2);
    assert.strictEqual(w.mc[CH_B], 1);
    assert.strictEqual(T.windowTotals(U2, 24, NOW + 1000).m, 0, 'bot + foreign guild messages ignored');
  }

  // ---- Window sums ---------------------------------------------------
  {
    fresh();
    T.recordMessage(U1, CH_A, NOW - 1 * H);
    T.recordMessage(U1, CH_A, NOW - 25 * H);
    T.recordMessage(U1, CH_A, NOW - 8 * D);
    T.recordMessage(U1, CH_A, NOW - 40 * D);
    assert.strictEqual(T.windowTotals(U1, 24, NOW).m, 1, '1d window');
    assert.strictEqual(T.windowTotals(U1, 7 * 24, NOW).m, 2, '7d window');
    assert.strictEqual(T.windowTotals(U1, 28 * 24, NOW).m, 3, '28d window');
  }

  // ---- Voice sessions: join/leave, switch, hour split ----------------
  {
    fresh();
    const t0 = NOW - 90 * 60000; // 13:30
    T.onVoiceTransition(U1, null, CH_A, t0);
    T.onVoiceTransition(U1, CH_A, null, t0 + 30 * 60000);
    let w = T.windowTotals(U1, 24, NOW);
    assert.strictEqual(Math.round(w.v), 1800, 'a 30-minute session counts 1800s');
    assert.strictEqual(Math.round(w.vc[CH_A]), 1800);

    // Channel switch closes the old session and opens the new one.
    T.onVoiceTransition(U1, null, CH_A, t0);
    T.onVoiceTransition(U1, CH_A, CH_B, t0 + 10 * 60000);
    T.onVoiceTransition(U1, CH_B, null, t0 + 25 * 60000);
    w = T.windowTotals(U1, 24, NOW);
    assert.strictEqual(Math.round(w.vc[CH_A]), 1800 + 600, 'switch: old channel keeps its 10 minutes');
    assert.strictEqual(Math.round(w.vc[CH_B]), 900, 'switch: new channel gets its 15 minutes');

    // A session crossing an hour boundary splits across both buckets.
    const h50 = Date.UTC(2026, 11, 11, 14, 50, 0);
    T.onVoiceTransition(U2, null, CH_A, h50);
    T.onVoiceTransition(U2, CH_A, null, h50 + 20 * 60000);
    const raw = T.raw();
    const b14 = (raw.hours[T.hourKey(h50)] || {})[U2];
    const b15 = (raw.hours[T.hourKey(h50 + H)] || {})[U2];
    assert.strictEqual(Math.round(b14.v[CH_A]), 600, '600s in the 14:00 bucket');
    assert.strictEqual(Math.round(b15.v[CH_A]), 600, '600s in the 15:00 bucket');
  }

  // ---- Voice: mute toggles, duplicate joins, stray leaves, the tick --
  {
    fresh();
    const t0 = NOW - 60 * 60000;
    T.onVoiceTransition(U1, null, CH_A, t0);
    T.onVoiceTransition(U1, CH_A, CH_A, t0 + 5 * 60000); // mute toggle: same channel, no reset
    T.onVoiceTransition(U1, null, CH_A, t0 + 6 * 60000); // duplicate join event: no double session
    T.tickVoice(t0 + 20 * 60000); // the 60s tick accrues but keeps the session open
    assert.strictEqual(Math.round(T.windowTotals(U1, 24, NOW).v), 1200, 'tick accrued 20 minutes');
    T.onVoiceTransition(U1, CH_A, null, t0 + 30 * 60000);
    assert.strictEqual(Math.round(T.windowTotals(U1, 24, NOW).v), 1800, 'leave adds the remaining 10');
    T.onVoiceTransition(U1, CH_A, null, t0 + 40 * 60000); // stray leave: no session, no-op
    assert.strictEqual(Math.round(T.windowTotals(U1, 24, NOW).v), 1800, 'stray leave changes nothing');
    assert.strictEqual(T.sessions.size, 0, 'no sessions leak');
  }

  // ---- Voice: AFK exclusion through the Discord adapter --------------
  {
    fresh();
    const guild = { id: config.guildId, afkChannelId: CH_C };
    const state = (channelId) => ({
      channelId, guild, member: { id: U1, user: { bot: false } },
    });
    activity.onVoiceStateUpdate(state(null), state(CH_A)); // join real channel
    assert.strictEqual(T.sessions.size, 1, 'session opens on join');
    activity.onVoiceStateUpdate(state(CH_A), state(CH_C)); // moved to AFK: session closes
    assert.strictEqual(T.sessions.size, 0, 'AFK channel holds no session');
    activity.onVoiceStateUpdate(state(CH_C), state(null)); // leaving AFK: nothing to close
    activity.onVoiceStateUpdate(state(null), state(CH_C)); // joining AFK directly: no session
    assert.strictEqual(T.sessions.size, 0, 'AFK joins never open a session');
    const botState = (channelId) => ({
      channelId, guild, member: { id: U2, user: { bot: true } },
    });
    activity.onVoiceStateUpdate(botState(null), botState(CH_A));
    assert.strictEqual(T.sessions.size, 0, 'bots never open sessions');
  }

  // ---- Ranks -----------------------------------------------------------
  {
    fresh();
    for (let i = 0; i < 10; i++) T.recordMessage(U1, CH_A, NOW);
    for (let i = 0; i < 30; i++) T.recordMessage(U2, CH_A, NOW);
    for (let i = 0; i < 30; i++) T.recordMessage(U3, CH_A, NOW);
    assert.strictEqual(T.rankOf(U2, 'm'), 1);
    assert.strictEqual(T.rankOf(U3, 'm'), 1, 'ties share the better rank');
    assert.strictEqual(T.rankOf(U1, 'm'), 3);
    assert.strictEqual(T.rankOf(U1, 'v'), null, 'no voice total: no rank');
    assert.strictEqual(T.rankOf('999999999999999999', 'm'), null, 'unknown member: no rank');
    T.accrueVoice(U1, CH_A, NOW - H, 3600);
    assert.strictEqual(T.rankOf(U1, 'v'), 1);
  }

  // ---- Daily series ----------------------------------------------------
  {
    fresh();
    T.recordMessage(U1, CH_A, NOW); // today
    T.recordMessage(U1, CH_A, NOW - 2 * D);
    T.recordMessage(U1, CH_A, NOW - 2 * D);
    const s = T.dailySeries(U1, 7, NOW);
    assert.strictEqual(s.length, 7);
    assert.strictEqual(s[6].m, 1, 'today is the last point');
    assert.strictEqual(s[4].m, 2, 'two days ago lands in its own slot');
    assert.strictEqual(s[0].m, 0);
  }

  // ---- Rollup: old hourly buckets fold into days, totals unmoved -------
  {
    fresh();
    const old = NOW - 40 * D;
    T.recordMessage(U1, CH_A, old);
    T.recordMessage(U1, CH_A, old);
    T.accrueVoice(U1, CH_B, old, 720);
    const before = { ...T.raw().totals[U1] };
    assert.strictEqual(T.rollup(NOW), true, 'rollup reports a change');
    const raw = T.raw();
    assert.strictEqual(raw.hours[T.hourKey(old)], undefined, 'old bucket pruned');
    const day = raw.days[T.dayKey(old)][U1];
    assert.strictEqual(day.m, 2, 'daily rollup keeps the message count');
    assert.strictEqual(Math.round(day.v), 720, 'daily rollup keeps the voice seconds');
    assert.strictEqual(day.mc[CH_A], 2);
    assert.deepStrictEqual(raw.totals[U1], before, 'totals never move in a rollup');
    assert.strictEqual(T.rollup(NOW), false, 'second rollup is a no-op');
  }

  // ---- Backfill merge: pre-start hours only, once per channel ----------
  {
    fresh(); // startedAt = NOW
    const imp = {
      mergeId: 1,
      channels: {
        [CH_A]: {
          oldestId: '100',
          messages: 5,
          hours: {
            [T.hourKey(NOW - 3 * D)]: { [U1]: 4, [U2]: 1 }, // before tracking: merges
            [T.hourKey(NOW)]: { [U1]: 9 }, // tracking's own hour: live counting owns it
          },
        },
      },
    };
    const res = T.mergeBackfill(imp, NOW);
    assert.strictEqual(res.channels, 1);
    assert.strictEqual(res.messages, 5, 'only the pre-start counts merged');
    assert.strictEqual(T.windowTotals(U1, 28 * 24, NOW).m, 4);
    assert.strictEqual(T.rankOf(U1, 'm'), 1, 'backfilled counts feed the ranks');
    const again = T.mergeBackfill(imp, NOW);
    assert.deepStrictEqual(again, { channels: 0, messages: 0 }, 're-running the sweep never double-counts');
    assert.strictEqual(T.windowTotals(U1, 28 * 24, NOW).m, 4, 'counts unchanged after a re-merge attempt');
  }

  // ---- Channel name sanitizing (the card font cannot draw the
  // server's emoji / mathematical-bold channel names) -------------------
  {
    assert.strictEqual(T.sanitizeChannelName('💬-𝐆𝐞𝐧𝐞𝐫𝐚𝐥'), 'General', 'emoji + styled letters fold to the readable name');
    assert.strictEqual(T.sanitizeChannelName('⌨️-Bot-Commands'), 'Bot-Commands', 'leading emoji and separator are stripped');
    assert.strictEqual(T.sanitizeChannelName('🎙️ · 𝐆𝐄𝐍𝐄𝐑𝐀𝐋'), 'GENERAL', 'voice channel names sanitize too');
    assert.strictEqual(T.sanitizeChannelName('general'), 'general', 'plain names pass through');
    assert.strictEqual(T.sanitizeChannelName('🔥'), 'Unknown channel', 'an all-symbol name falls back');
    assert.strictEqual(T.sanitizeChannelName(''), 'Unknown channel');
  }

  // ---- Top channel pick: current channels headline, deleted do not -----
  {
    const list = T.topChannels({ [CH_A]: 50, [CH_B]: 200, [CH_C]: 100 });
    assert.deepStrictEqual(list.map((c) => c.ch), [CH_B, CH_C, CH_A], 'candidates come out highest first');
    const guildWith = (ids) => ({
      channels: { cache: { get: (id) => (ids.includes(id) ? { name: '💬-𝐆𝐞𝐧𝐞𝐫𝐚𝐥' } : undefined) } },
    });
    const onlyC = T.pickTopChannel(guildWith([CH_C]), list);
    assert.strictEqual(onlyC.n, 100, 'a deleted top channel is skipped for the top current one');
    assert.strictEqual(onlyC.name, 'General', 'the picked name is sanitized');
    const noneLeft = T.pickTopChannel(guildWith([]), list);
    assert.strictEqual(noneLeft.name, 'Deleted channel', 'all channels gone: clean label, top count kept');
    assert.strictEqual(noneLeft.n, 200);
    assert.strictEqual(T.pickTopChannel(guildWith([CH_A]), []), null, 'no counts: no headline');
  }

  // ---- Privacy filter: staff locations are never named on a card --------
  // Dec 12, 2026: his own public card named Staff-Chat in Top
  // channels. A channel is nameable only when the base Member role
  // can view it (permissionsFor(memberRole) says so); staff channels
  // drop out of every list and the next public channel is promoted.
  {
    const CH_STAFF = '444444444444444444';
    const pubChan = (name) => ({ name, permissionsFor: () => ({ has: () => true }) });
    const staffChan = (name) => ({ name, permissionsFor: () => ({ has: () => false }) });

    // The check is run for the Member role from the config.
    {
      let askedFor = null;
      const ch = { name: 'x', permissionsFor: (roleId) => { askedFor = roleId; return { has: () => true }; } };
      const guild = { channels: { cache: { get: () => ch } } };
      assert.strictEqual(T.channelVisibleToMembers(guild, ch), true, 'a member-viewable channel is nameable');
      assert.strictEqual(askedFor, config.roles.member, 'visibility is judged for the base Member role');
      assert.strictEqual(T.channelVisibleToMembers(guild, staffChan('🛡️-Staff-Chat')), false,
        'a channel members cannot view is not nameable');
    }

    // Threads are judged by their parent channel.
    {
      const guild = { channels: { cache: { get: (id) => (id === CH_STAFF ? staffChan('staff-parent') : undefined) } } };
      const threadOfStaff = { name: 'ticket-1', isThread: () => true, parent: staffChan('staff-parent'), parentId: CH_STAFF };
      const threadOfPublic = { name: 'goal-thread', isThread: () => true, parent: pubChan('💬-𝐆𝐞𝐧𝐞𝐫𝐚𝐥'), parentId: CH_A };
      const threadByParentId = { name: 'ticket-2', isThread: () => true, parent: null, parentId: CH_STAFF };
      assert.strictEqual(T.channelVisibleToMembers(guild, threadOfStaff), false, 'a thread under a staff parent is out');
      assert.strictEqual(T.channelVisibleToMembers(guild, threadOfPublic), true, 'a thread under a public parent is fine');
      assert.strictEqual(T.channelVisibleToMembers(guild, threadByParentId), false, 'the parent resolves by id when the object is missing');
    }

    // resolveChannelList: staff excluded, next public promoted, and
    // the pick walks past staff channels the same way.
    {
      const chans = {
        [CH_STAFF]: staffChan('🛡️-Staff-Chat'),
        [CH_A]: pubChan('💬-𝐆𝐞𝐧𝐞𝐫𝐚𝐥'),
        [CH_B]: pubChan('⌨️-Bot-Commands'),
      };
      const guild = { channels: { cache: { get: (id) => chans[id] } } };
      const ranked = T.topChannels({ [CH_STAFF]: 100, [CH_A]: 80, [CH_B]: 60 });
      const rows = T.resolveChannelList(guild, ranked, 2);
      assert.deepStrictEqual(rows.map((r) => r.name), ['General', 'Bot-Commands'],
        'the staff channel is dropped and both public channels fill the slots');
      assert.deepStrictEqual(rows.map((r) => r.value), [80, 60], 'counts ride with their channels');
      const pick = T.pickTopChannel(guild, ranked);
      assert.strictEqual(pick.name, 'General', 'the headline pick skips the staff channel');
      assert.strictEqual(pick.n, 80);
      const allStaff = T.pickTopChannel(guild, T.topChannels({ [CH_STAFF]: 5 }));
      assert.strictEqual(allStaff, null, 'only staff channels counted: nothing the card may show');
    }

    // End to end through the view bodies AND the fallback embed:
    // totals still count the staff channel, no list names it.
    fresh();
    for (let i = 0; i < 5; i++) T.recordMessage(U1, CH_STAFF, NOW);
    for (let i = 0; i < 3; i++) T.recordMessage(U1, CH_A, NOW);
    T.accrueVoice(U1, CH_B, NOW - 2 * H, 7200); // staff voice, 2h
    T.accrueVoice(U1, CH_C, NOW - 2 * H, 3600); // public voice, 1h
    const chans = {
      [CH_STAFF]: staffChan('🛡️-Staff-Chat'),
      [CH_A]: pubChan('💬-𝐆𝐞𝐧𝐞𝐫𝐚𝐥'),
      [CH_B]: staffChan('staff-voice'),
      [CH_C]: pubChan('🎙️ · 𝐆𝐄𝐍𝐄𝐑𝐀𝐋'),
    };
    const user = {
      id: U1, bot: false, username: 'someone',
      createdAt: new Date(Date.UTC(2017, 0, 19)),
      displayAvatarURL: () => 'http://127.0.0.1:1/avatar.png',
    };
    const guild = {
      name: 'Oath Forsaken', createdAt: new Date(Date.UTC(2026, 9, 10)),
      members: {
        cache: { get: (id) => (id === U1 ? { displayName: 'Someone', joinedAt: new Date(Date.UTC(2025, 1, 9)), user } : undefined) },
        fetch: async () => null,
      },
      channels: { cache: { get: (id) => chans[id] } },
    };
    const client = { users: { fetch: async () => user } };
    const mine = await T.buildBody(client, guild, user, { view: 'mine', metric: 'both', periodDays: 14 }, NOW);
    assert.strictEqual(mine.messages.d14, 8, 'message totals still count the staff channel');
    assert.deepStrictEqual(mine.topText, [{ name: 'General', value: 3 }],
      'Mine top channels: staff channel gone, the public one promoted');
    assert.strictEqual(mine.topVoice.name, 'GENERAL', 'Mine top voice: the public voice channel headlines');
    assert.strictEqual(mine.topVoice.value, 3600);
    assert.ok(!JSON.stringify(mine).includes('Staff-Chat'), 'no staff name anywhere in the Mine body');
    const top = await T.buildBody(client, guild, user, { view: 'top', metric: 'both', periodDays: 14 }, NOW);
    assert.deepStrictEqual(top.channelsMsg.map((r) => r.name), ['General'], 'Top view message channels filtered');
    assert.deepStrictEqual(top.channelsVoice.map((r) => r.name), ['GENERAL'], 'Top view voice channels filtered');
    const server = await T.buildBody(client, guild, user, { view: 'server', metric: 'both', periodDays: 14 }, NOW);
    assert.deepStrictEqual(server.topChannels.map((r) => r.name), ['General'], 'Server view channels filtered');
    assert.strictEqual(server.topVoiceChannel.name, 'GENERAL', 'Server view voice channel filtered');

    // The plain-embed fallback is built from the same filtered body.
    const fbMine = T.activityFallbackEmbed(mine).toJSON();
    assert.ok(fbMine.description.includes('General'), 'fallback names the public channel');
    assert.ok(!fbMine.description.includes('Staff-Chat'), 'fallback never names the staff channel');
    const fbTop = T.activityFallbackEmbed(top).toJSON();
    assert.ok(!fbTop.description.includes('Staff-Chat'), 'Top fallback never names the staff channel');
    assert.ok(!fbTop.description.includes('staff-voice'), 'Top fallback never names the staff voice channel');
  }

  // ---- Emoji extraction ---------------------------------------------------
  {
    const keys = (s) => T.extractEmojis(s).map((e) => e.key);
    assert.deepStrictEqual(keys('hello <:wave:123456789012345678> there'),
      ['c:123456789012345678'], 'custom emoji by id');
    const anim = T.extractEmojis('<a:party:987654321098765432>');
    assert.strictEqual(anim[0].animated, true, 'animated flag rides along');
    assert.strictEqual(anim[0].name, 'party');
    assert.deepStrictEqual(keys('fire 🔥 fire'), ['u:🔥'], 'unicode emoji by glyph');
    assert.deepStrictEqual(keys('nice 👍🏽'), ['u:👍🏽'], 'skin tone stays part of the glyph');
    assert.deepStrictEqual(keys('flag 🇺🇸'), ['u:🇺🇸'], 'regional-indicator flag is one emoji');
    assert.deepStrictEqual(keys('keycap 1️⃣'), ['u:1⃣'], 'keycap sequence counts, VS16 stripped');
    assert.deepStrictEqual(keys('c# is #1 and 100 percent'),
      [], 'bare hashes and digits are not emojis');
    assert.deepStrictEqual(keys('plain text, no emoji'), []);
    assert.deepStrictEqual(keys(''), []);
    assert.deepStrictEqual(keys(null), []);
    const both = keys('<:a:111111111111111111> and 🔥');
    assert.deepStrictEqual(both.sort(), ['c:111111111111111111', 'u:🔥'], 'mixed content counts both kinds');
  }

  // ---- Emoji counting through the adapters --------------------------------
  {
    fresh();
    const msg = (content) => ({
      guild: { id: config.guildId }, author: { id: U1, bot: false }, channelId: CH_A, content,
    });
    activity.onMessage(msg('gg 🔥🔥 <:wave:123456789012345678>'));
    activity.onMessage(msg('again 🔥'));
    const w = T.windowTotals(U1, 24, NOW + 1000);
    assert.strictEqual(w.e['u:🔥'], 3, 'message emojis counted per use');
    assert.strictEqual(w.e['c:123456789012345678'], 1);
    assert.strictEqual(T.raw().emojiNames['123456789012345678'].name, 'wave', 'custom emoji name is remembered');

    // Reactions count for the reactor, not the author; bots and
    // foreign guilds are ignored.
    const reaction = (emoji, guildId = config.guildId) => ({
      emoji, message: { guildId },
    });
    activity.onReaction(reaction({ id: '123456789012345678', name: 'wave', animated: false }), { id: U2, bot: false });
    activity.onReaction(reaction({ id: null, name: '🔥' }), { id: U2, bot: false });
    activity.onReaction(reaction({ id: null, name: '🔥' }), { id: U2, bot: true });
    activity.onReaction(reaction({ id: null, name: '🔥' }, '999999999999999999'), { id: U2, bot: false });
    const w2 = T.windowTotals(U2, 24, NOW + 1000);
    assert.strictEqual(w2.e['c:123456789012345678'], 1, 'custom reaction counted');
    assert.strictEqual(w2.e['u:🔥'], 1, 'unicode reaction counted; bot + foreign ignored');
  }

  // ---- Emoji cap: distinct keys per member-hour fold into "other" ---------
  {
    fresh();
    const many = [];
    for (let i = 0; i < T.EMOJI_HOUR_CAP + 5; i++) many.push({ key: `c:${1000 + i}`, id: `${1000 + i}`, name: `e${i}` });
    T.recordEmojis(U1, many, NOW);
    const w = T.windowTotals(U1, 24, NOW);
    assert.strictEqual(Object.keys(w.e).length, T.EMOJI_HOUR_CAP, 'distinct emojis capped per member-hour');
    assert.strictEqual(w.eo, 5, 'overflow folds into the other count');
    T.recordEmojis(U1, [{ key: 'c:1000', id: '1000', name: 'e0' }], NOW);
    assert.strictEqual(T.windowTotals(U1, 24, NOW).e['c:1000'], 2, 'an already-kept emoji still increments');
  }

  // ---- Emoji rollup: hours fold into days, day map trims to the cap --------
  {
    fresh();
    const old = NOW - 40 * D;
    const many = [];
    for (let i = 0; i < T.EMOJI_HOUR_CAP + 10; i++) many.push({ key: `u:e${i}`, glyph: `e${i}` });
    // Two different hours of the same old day, so the day ends up
    // over the day cap after the fold.
    T.recordEmojis(U1, many.slice(0, 40), old);
    T.recordEmojis(U1, many.slice(40), old + H);
    T.rollup(NOW);
    const day = T.raw().days[T.dayKey(old)][U1];
    assert.ok(Object.keys(day.e).length <= 50, 'day emoji map trimmed to the cap');
    const kept = Object.values(day.e).reduce((a, n) => a + n, 0);
    assert.strictEqual(kept + day.eo, T.EMOJI_HOUR_CAP + 10, 'no emoji count is lost in the fold');
  }

  // ---- Server window: totals, contributors, per-user ranks -----------------
  {
    fresh();
    T.recordMessage(U1, CH_A, NOW);
    T.recordMessage(U1, CH_B, NOW);
    T.recordMessage(U2, CH_A, NOW);
    T.accrueVoice(U2, CH_C, NOW - H, 1800);
    T.accrueVoice(U3, CH_C, NOW - H, 900); // voice-only member still contributes
    const sw = T.serverWindow(24, NOW);
    assert.strictEqual(sw.m, 3, 'server message total');
    assert.strictEqual(Math.round(sw.v), 2700, 'server voice total');
    assert.strictEqual(sw.mc[CH_A], 2);
    assert.strictEqual(sw.contributors, 3, 'contributors = members with any activity');
    const top = T.topUsers(sw.users, 'm', 5);
    assert.strictEqual(top[0].userId, U1, 'top member by messages');
    assert.strictEqual(top[0].n, 2);
    const topV = T.topUsers(sw.users, 'v', 5);
    assert.strictEqual(topV[0].userId, U2, 'top member by voice');
    // Period math: a 2-day-old message is outside 1d and 7d... no:
    // outside 1d, inside 7d and 14d.
    T.recordMessage(U1, CH_A, NOW - 2 * D);
    assert.strictEqual(T.serverWindow(24, NOW).m, 3, '1d window excludes it');
    assert.strictEqual(T.serverWindow(7 * 24, NOW).m, 4, '7d window includes it');
    assert.strictEqual(T.serverWindow(14 * 24, NOW).m, 4, '14d window includes it');
    T.recordMessage(U1, CH_A, NOW - 10 * D);
    assert.strictEqual(T.serverWindow(7 * 24, NOW).m, 4, '7d window excludes the 10-day-old one');
    assert.strictEqual(T.serverWindow(14 * 24, NOW).m, 5, '14d window includes it');
  }

  // ---- Hourly series: calendar-aligned, server sums match ------------------
  {
    fresh();
    T.recordMessage(U1, CH_A, NOW);
    T.recordMessage(U2, CH_A, NOW - 3 * D);
    const mine = T.hourlySeries(U1, 7, NOW);
    assert.strictEqual(mine.dayLabels.length, 7, 'one label per day');
    assert.strictEqual(mine.m.reduce((a, n) => a + n, 0), 1, 'member series holds only their messages');
    const server = T.hourlySeries(null, 7, NOW);
    assert.strictEqual(server.m.reduce((a, n) => a + n, 0), 2, 'server series sums everyone');
    const contrib = T.contributorsDaily(7, NOW);
    assert.strictEqual(contrib[6], 1, 'today has one contributor');
    assert.strictEqual(contrib[3], 1, 'three days ago has one contributor');
    assert.strictEqual(contrib[0], 0);
  }

  // ---- Top emojis ranking ---------------------------------------------------
  {
    const ranked = T.topEmojis({ 'u:🔥': 9, 'c:1': 20, 'u:👍': 9 }, 2);
    assert.strictEqual(ranked.length, 2);
    assert.strictEqual(ranked[0].key, 'c:1');
    assert.strictEqual(ranked[0].count, 20);
  }

  // ---- Button state parsing (new + legacy forms) ------------------------------
  {
    let p = T.parseButtonState('act:v:U:top:both:7'.replace('U', U1).split(':'));
    assert.strictEqual(p.state.view, 'top', 'view button targets the named view');
    p = T.parseButtonState(['act', 'p', U1, 'mine', 'both', '14']);
    assert.strictEqual(p.state.periodDays, 1, 'period cycles 14 -> 1');
    p = T.parseButtonState(['act', 'p', U1, 'mine', 'both', '1']);
    assert.strictEqual(p.state.periodDays, 7, 'period cycles 1 -> 7');
    p = T.parseButtonState(['act', 'm', U1, 'server', 'voice', '7']);
    assert.strictEqual(p.state.metric, 'both', 'metric cycles voice -> both');
    assert.strictEqual(p.state.view, 'server', 'metric button keeps the view');
    p = T.parseButtonState(['act', 'm', U1, 'both', '28']);
    assert.strictEqual(p.state.view, 'mine', 'legacy buttons parse as the Mine view');
    assert.strictEqual(p.state.metric, 'messages', 'legacy metric still cycles');
    assert.strictEqual(p.state.periodDays, 14, 'legacy 28d lands on 14d');
  }

  // ---- View bodies ------------------------------------------------------------
  {
    fresh();
    T.recordMessage(U1, CH_A, NOW);
    T.recordMessage(U2, CH_A, NOW);
    T.recordEmojis(U1, [{ key: 'u:🔥', glyph: '🔥' }], NOW);
    const user = {
      id: U1, bot: false, username: 'someone',
      createdAt: new Date(Date.UTC(2017, 0, 19)),
      displayAvatarURL: () => 'http://127.0.0.1:1/avatar.png', // unreachable: avatar is optional
    };
    const memberOf = (name) => ({
      displayName: name, joinedAt: new Date(Date.UTC(2025, 1, 9)),
      user: { displayAvatarURL: () => 'http://127.0.0.1:1/a.png' },
    });
    const guild = {
      name: 'Oath Forsaken', createdAt: new Date(Date.UTC(2026, 9, 10)),
      members: {
        cache: { get: (id) => (id === U1 ? memberOf('Someone') : id === U2 ? memberOf('Other') : undefined) },
        fetch: async () => null,
      },
      channels: { cache: { get: (id) => (id === CH_A ? { name: '💬-𝐆𝐞𝐧𝐞𝐫𝐚𝐥' } : undefined) } },
    };
    const client = { users: { fetch: async () => user } };
    const mine = await T.buildBody(client, guild, user, { view: 'mine', metric: 'both', periodDays: 14 }, NOW);
    assert.strictEqual(mine.view, 'mine');
    assert.strictEqual(mine.messages.d14, 1);
    assert.strictEqual(mine.messages.d1, 1);
    assert.strictEqual(mine.topText[0].name, 'General', 'channel names sanitize in bodies');
    assert.strictEqual(mine.emojis[0].name, '🔥', 'emoji rows carry the glyph');
    assert.strictEqual(mine.emojis[0].count, 1);
    assert.strictEqual(mine.hours.m.reduce((a, n) => a + n, 0), 1, 'chart hours sum to the member total');
    assert.strictEqual(mine.dayLabels.length, 14);
    const top = await T.buildBody(client, guild, user, { view: 'top', metric: 'both', periodDays: 7 }, NOW);
    assert.strictEqual(top.membersMsg.length, 2, 'top view ranks both members');
    assert.strictEqual(top.channelsMsg[0].value, 2);
    const server = await T.buildBody(client, guild, user, { view: 'server', metric: 'both', periodDays: 7 }, NOW);
    assert.strictEqual(server.messages.d7, 2, 'server totals sum the guild');
    assert.strictEqual(server.contributors.d7, 2, 'server contributors counted');
    assert.strictEqual(server.contribDays.length, 7);
    assert.strictEqual(server.emojis.length, 1, 'server emoji rows aggregate across members');
  }

  // ---- Clan chat on the /activity cards ----------------------------------
  {
    T.wipe();
    // CC lines at day grain: today (Dec 11), yesterday, and Nov 22.
    T.recordCcLine('InventedIron', NOW);
    T.recordCcLine('InventedIron', NOW);
    T.recordCcLine('PT is Free', NOW - 1 * D);
    T.recordCcLine('InventedIron', NOW - 19 * D); // Nov 22: outside every card window
    T.recordCcLine('Unlinked Guest', NOW);
    const links = {
      [U1]: { rsns: ['InventedIron', 'PT is Free'] },
      [U2]: { rsns: [] },
    };
    const ccU1 = T.ccForUser(U1, links, NOW);
    assert.strictEqual(ccU1.d1, 2, 'ccForUser: today at day grain');
    assert.strictEqual(ccU1.d7, 3, 'ccForUser: alts fold together');
    assert.strictEqual(ccU1.d14, 3);
    assert.strictEqual(ccU1.all, 4, 'ccForUser: all-time includes the Nov 22 line');
    assert.strictEqual(ccU1.lastActive, '2026-12-11');
    assert.strictEqual(T.ccForUser(U2, links, NOW), null, 'no linked RSN -> no CC stat');
    assert.strictEqual(T.ccForUser(U3, links, NOW), null, 'no link record -> no CC stat');
    const srv = T.ccServerTotals(links, NOW);
    assert.deepStrictEqual(srv.totals, { d1: 3, d7: 4, d14: 4 }, 'server CC totals per window');
    assert.deepStrictEqual(srv.speakers, { d1: 2, d7: 2, d14: 2 },
      'speakers: linked RSNs fold to their owner, an unlinked RSN is its own speaker');
    assert.strictEqual(srv.since, '2026-11-22');

    const user = {
      id: U1, bot: false, username: 'owneruser',
      createdAt: new Date(Date.UTC(2017, 0, 19)),
      displayAvatarURL: () => 'http://127.0.0.1:1/avatar.png',
    };
    const guild = {
      name: 'Oath Forsaken', createdAt: new Date(Date.UTC(2026, 9, 10)),
      members: {
        cache: {
          get: () => ({
            displayName: 'Owner [InventedIron]', joinedAt: new Date(Date.UTC(2025, 1, 9)),
            user: { displayAvatarURL: () => 'http://127.0.0.1:1/a.png' },
          }),
        },
        fetch: async () => null,
      },
      channels: { cache: { get: () => undefined } },
    };
    const client = { users: { fetch: async () => user } };
    const mine = await T.buildBody(client, guild, user, { view: 'mine', metric: 'both', periodDays: 14 }, NOW, links);
    assert.deepStrictEqual(mine.cc, { d1: 2, d7: 3, d14: 3 }, 'Mine body carries the member CC windows');
    assert.strictEqual(mine.ccSince, 'November 22, 2026');
    assert.strictEqual(mine.lastActiveLabel, 'December 11, 2026', 'Mine last-active considers CC');
    const mine2 = await T.buildBody(client, guild, { ...user, id: U2 }, { view: 'mine', metric: 'both', periodDays: 14 }, NOW, links);
    assert.strictEqual(mine2.cc, null, 'unlinked member: no CC stat on the Mine card');
    assert.strictEqual(mine2.lastActiveLabel, null);
    const server = await T.buildBody(client, guild, user, { view: 'server', metric: 'both', periodDays: 7 }, NOW, links);
    assert.deepStrictEqual(server.cc, { d1: 3, d7: 4, d14: 4 }, 'Server body carries CC totals');
    assert.deepStrictEqual(server.ccSpeakers, { d1: 2, d7: 2, d14: 2 }, 'Server body carries CC speakers');
    assert.strictEqual(server.ccSince, 'November 22, 2026');
    const top = await T.buildBody(client, guild, user, { view: 'top', metric: 'both', periodDays: 7 }, NOW, links);
    assert.ok(!('cc' in top), 'the Top view carries no CC ranking');
    const fbMine = T.activityFallbackEmbed(mine).toJSON();
    assert.ok(fbMine.description.includes('**Clan chat:**'), 'Mine fallback names clan chat');
    assert.ok(fbMine.description.includes('November 22, 2026'), 'Mine fallback prints the CC floor');
    assert.ok(fbMine.description.includes('**Last active:** December 11, 2026'), 'Mine fallback last-active considers CC');
    const fbServer = T.activityFallbackEmbed(server).toJSON();
    assert.ok(fbServer.description.includes('**Clan chat speakers:**'), 'Server fallback names CC speakers');
    const fbMine2 = T.activityFallbackEmbed(mine2).toJSON();
    assert.ok(!fbMine2.description.includes('Clan chat'), 'unlinked member fallback has no CC lines');
  }

  // ---- Payload + button toggles -------------------------------------------
  {
    fresh();
    T.recordMessage(U1, CH_A, NOW);
    const user = {
      id: U1, bot: false, username: 'someone',
      createdAt: new Date(Date.UTC(2017, 0, 19)),
      displayAvatarURL: () => 'http://127.0.0.1:1/avatar.png', // unreachable: avatar is optional
    };
    const guild = {
      name: 'Oath Forsaken', createdAt: new Date(Date.UTC(2026, 9, 10)),
      members: {
        cache: { get: (id) => (id === U1 ? { displayName: 'Someone', joinedAt: new Date(Date.UTC(2025, 1, 9)), user } : undefined) },
        fetch: async () => null,
      },
      channels: { cache: { get: (id) => (id === CH_A ? { name: 'general' } : undefined) } },
    };
    const client = { users: { fetch: async () => user } };
    let updated = null;
    let acked = false;
    let noted = null;
    const interaction = {
      customId: `act:m:${U1}:mine:both:7`,
      client, guild,
      deferUpdate: async () => { acked = true; },
      editReply: async (p) => { assert.ok(acked, 'the press is answered before the card is drawn'); updated = p; },
      followUp: async (p) => { noted = p; },
      update: async () => { throw new Error('button should answer first, then edit'); },
      reply: async () => { throw new Error('button should answer first, then edit'); },
    };
    await activity.handleActivityButton(interaction);
    assert.ok(updated && updated.files.length === 1, 'button re-renders the card');
    // Card style (Surface 15): the buttons ride inside the frame's
    // container; its action rows are the payload's rows now.
    const actRows = updated.components[0].toJSON().components.filter((x) => x.type === 1);
    const metricBtn = { data: actRows[1].components[0] };
    assert.ok(metricBtn.data.custom_id.includes(':messages:'), 'metric button cycles Both -> Messages');
    assert.strictEqual(metricBtn.data.label, 'Chart: Messages', 'metric label follows');
    const viewBtns = actRows[0].components.map((b) => ({ data: b }));
    assert.strictEqual(viewBtns.length, 3, 'three view buttons ride the card');
    assert.strictEqual(viewBtns[0].data.style, 4, 'the open view is red (Mine)');
    assert.strictEqual(viewBtns[0].data.disabled, true, 'the open view is locked');
    assert.ok(!viewBtns[1].data.disabled && viewBtns[1].data.style === 2, 'the other views stay pressable');

    const viewBtn = { ...interaction, customId: `act:v:${U1}:top:both:7` };
    await activity.handleActivityButton(viewBtn);
    assert.strictEqual(updated.components[0].toJSON().components.filter((x) => x.type === 1)[0].components[1].style, 4, 'Top becomes the red view button');
    assert.strictEqual(updated.components[0].toJSON().components.filter((x) => x.type === 1)[1].components.length, 2, 'Top view drops the chart-metric button');

    const periodBtn = { ...interaction, customId: `act:p:${U1}:mine:both:7` };
    await activity.handleActivityButton(periodBtn);
    const pBtn = { data: updated.components[0].toJSON().components.filter((x) => x.type === 1)[1].components[1] };
    assert.ok(pBtn.data.custom_id.endsWith(':14'), 'period button flips 7d -> 14d');
    assert.strictEqual(pBtn.data.label, 'Last 14 days');

    // A member who cannot be fetched: a private note, the card stays.
    updated = null;
    await activity.handleActivityButton({ ...interaction, client: { users: { fetch: async () => { throw new Error('gone'); } } } });
    assert.strictEqual(updated, null, 'the card is left alone');
    assert.ok(noted && noted.ephemeral && /Run \/activity/.test(noted.content), 'the note says what to do next');
  }

  // ---- Command shape -------------------------------------------------------
  {
    const cmd = activity.commands.find((c) => c.data.name === 'activity');
    assert.ok(cmd, '/activity is registered by the module');
    const opt = cmd.data.options.find((o) => o.name === 'member');
    assert.ok(opt && !opt.required, 'member option is optional (defaults to the caller)');
  }

  // ---- Flush writes the store (last: it touches the sandbox data file) -----
  {
    fresh();
    T.recordMessage(U1, CH_A, NOW);
    assert.strictEqual(T.isDirty(), true);
    assert.strictEqual(activity.flush(), true, 'flush writes when dirty');
    assert.strictEqual(T.isDirty(), false);
    const onDisk = JSON.parse(require('node:fs').readFileSync(T.FILE, 'utf8'));
    assert.strictEqual(onDisk.totals[U1].m, 1, 'the count reached disk');
  }

  // ---- Wiring ---------------------------------------------------------------
  {
    const fs = require('node:fs');
    const indexSrc = fs.readFileSync(require.resolve('../src/index.js'), 'utf8');
    const buttonsSrc = fs.readFileSync(require.resolve('../src/buttons.js'), 'utf8');
    const commandsSrc = fs.readFileSync(require.resolve('../src/commands.js'), 'utf8');
    assert.ok(indexSrc.includes('GatewayIntentBits.GuildVoiceStates'), 'voice intent is on');
    assert.ok(indexSrc.includes('GatewayIntentBits.GuildMessageReactions'), 'reaction intent is on for emoji counting');
    assert.ok(indexSrc.includes("require('./cards/activity').onReaction(reaction, user)"), 'index hooks reaction counting');
    assert.ok(indexSrc.includes("require('./cards/activity').onMessage(message)"), 'index hooks message counting');
    assert.ok(indexSrc.includes("require('./cards/activity').onVoiceStateUpdate(oldState, newState)"), 'index hooks voice states');
    assert.ok(indexSrc.includes("require('./cards/activity').start(client)"), 'index starts the engine');
    assert.ok(buttonsSrc.includes("kind === 'act'"), 'buttons route the act kind');
    assert.ok(commandsSrc.includes('...activity.commands'), 'commands register /activity');
  }

  console.log('activity tests: all passed');
}

run().catch((err) => { console.error(err); process.exit(1); });
