// Tests for member activity (Dec 11, 2026): src/activity.js counting
// engine (messages, voice sessions, buckets, ranks, rollup, backfill
// merge), the card render, the /activity payload and its buttons, and
// the index/buttons/commands wiring. Run with:
//   node test/activity-tests.js
// Engine tests drive the exported internals with injected clocks; the
// Discord adapters get plain stub objects. No network, no real data/
// (the suite runner sandboxes the tree).
const assert = require('node:assert');

const config = require('../src/config');
const activity = require('../src/activity');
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
  T.reset();
  T.ensureLoaded(now);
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
    const mine = await T.buildBody(client, guild, user, { view: 'mine', metric: 'both', periodDays: 14 });
    assert.strictEqual(mine.view, 'mine');
    assert.strictEqual(mine.messages.d14, 1);
    assert.strictEqual(mine.messages.d1, 1);
    assert.strictEqual(mine.topText[0].name, 'General', 'channel names sanitize in bodies');
    assert.strictEqual(mine.emojis[0].name, '🔥', 'emoji rows carry the glyph');
    assert.strictEqual(mine.emojis[0].count, 1);
    assert.strictEqual(mine.hours.m.reduce((a, n) => a + n, 0), 1, 'chart hours sum to the member total');
    assert.strictEqual(mine.dayLabels.length, 14);
    const top = await T.buildBody(client, guild, user, { view: 'top', metric: 'both', periodDays: 7 });
    assert.strictEqual(top.membersMsg.length, 2, 'top view ranks both members');
    assert.strictEqual(top.channelsMsg[0].value, 2);
    const server = await T.buildBody(client, guild, user, { view: 'server', metric: 'both', periodDays: 7 });
    assert.strictEqual(server.messages.d7, 2, 'server totals sum the guild');
    assert.strictEqual(server.contributors.d7, 2, 'server contributors counted');
    assert.strictEqual(server.contribDays.length, 7);
    assert.strictEqual(server.emojis.length, 1, 'server emoji rows aggregate across members');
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
    const interaction = {
      customId: `act:m:${U1}:mine:both:7`,
      client, guild,
      update: async (p) => { updated = p; },
      reply: async () => { throw new Error('button should update, not reply'); },
    };
    await activity.handleActivityButton(interaction);
    assert.ok(updated && updated.files.length === 1, 'button re-renders the card');
    const metricBtn = updated.components[1].components[0];
    assert.ok(metricBtn.data.custom_id.includes(':messages:'), 'metric button cycles Both -> Messages');
    assert.strictEqual(metricBtn.data.label, 'Chart: Messages', 'metric label follows');
    const viewBtns = updated.components[0].components;
    assert.strictEqual(viewBtns.length, 3, 'three view buttons ride the card');
    assert.strictEqual(viewBtns[0].data.style, 1, 'the current view button is primary (Mine)');

    const viewBtn = { ...interaction, customId: `act:v:${U1}:top:both:7`, update: async (p) => { updated = p; } };
    await activity.handleActivityButton(viewBtn);
    assert.strictEqual(updated.components[0].components[1].data.style, 1, 'Top becomes the primary view button');
    assert.strictEqual(updated.components[1].components.length, 2, 'Top view drops the chart-metric button');

    const periodBtn = { ...interaction, customId: `act:p:${U1}:mine:both:7`, update: async (p) => { updated = p; } };
    await activity.handleActivityButton(periodBtn);
    const pBtn = updated.components[1].components[1];
    assert.ok(pBtn.data.custom_id.endsWith(':14'), 'period button flips 7d -> 14d');
    assert.strictEqual(pBtn.data.label, 'Last 14 days');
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
    assert.ok(indexSrc.includes("require('./activity').onReaction(reaction, user)"), 'index hooks reaction counting');
    assert.ok(indexSrc.includes("require('./activity').onMessage(message)"), 'index hooks message counting');
    assert.ok(indexSrc.includes("require('./activity').onVoiceStateUpdate(oldState, newState)"), 'index hooks voice states');
    assert.ok(indexSrc.includes("require('./activity').start(client)"), 'index starts the engine');
    assert.ok(buttonsSrc.includes("kind === 'act'"), 'buttons route the act kind');
    assert.ok(commandsSrc.includes('...activity.commands'), 'commands register /activity');
  }

  console.log('activity tests: all passed');
}

run().catch((err) => { console.error(err); process.exit(1); });
