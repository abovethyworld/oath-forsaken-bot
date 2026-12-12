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
      members: {
        cache: { get: (id) => (id === U1 ? { displayName: 'Someone', joinedAt: new Date(Date.UTC(2025, 1, 9)) } : undefined) },
        fetch: async () => null,
      },
      channels: { cache: { get: (id) => (id === CH_A ? { name: 'general' } : undefined) } },
    };
    let updated = null;
    const interaction = {
      customId: `act:m:${U1}:both:7`,
      client: { users: { fetch: async () => user } },
      guild,
      update: async (p) => { updated = p; },
      reply: async () => { throw new Error('button should update, not reply'); },
    };
    await activity.handleActivityButton(interaction);
    assert.ok(updated && updated.files.length === 1, 'button re-renders the card');
    const firstBtn = updated.components[0].components[0];
    assert.ok(firstBtn.data.custom_id.includes(':messages:'), 'metric button cycles Both -> Messages');
    assert.strictEqual(firstBtn.data.label, 'Chart: Messages', 'metric label follows');

    const periodBtn = { ...interaction, customId: `act:p:${U1}:both:7`, update: async (p) => { updated = p; } };
    await activity.handleActivityButton(periodBtn);
    const pBtn = updated.components[0].components[1];
    assert.ok(pBtn.data.custom_id.endsWith(':28'), 'period button flips 7d -> 28d');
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
    assert.ok(indexSrc.includes("require('./activity').onMessage(message)"), 'index hooks message counting');
    assert.ok(indexSrc.includes("require('./activity').onVoiceStateUpdate(oldState, newState)"), 'index hooks voice states');
    assert.ok(indexSrc.includes("require('./activity').start(client)"), 'index starts the engine');
    assert.ok(buttonsSrc.includes("kind === 'act'"), 'buttons route the act kind');
    assert.ok(commandsSrc.includes('...activity.commands'), 'commands register /activity');
  }

  console.log('activity tests: all passed');
}

run().catch((err) => { console.error(err); process.exit(1); });
