// Entry point. Wires up the client, registers slash commands, routes interactions.
require('dotenv').config();

// Crash recovery: log and keep running instead of dying silently.
// unhandledRejection: a promise failed with no .catch — log it, don't crash.
// uncaughtException: something threw outside try/catch — log it, then exit
//   cleanly so systemd/Docker restarts us with a fresh state.
// B36c: also tell Bot Health (throttled per message by alertHealth) once
// the client exists.
let healthClient = null;
process.on('unhandledRejection', (reason) => {
  console.error('[CRASH-GUARD] Unhandled promise rejection:', reason?.message || reason);
  if (healthClient) {
    const msg = String((reason && reason.message) || reason).slice(0, 200);
    require('./bot-health').alertHealth(healthClient, `unhandled:${msg.slice(0, 60)}`, `Unhandled promise rejection: ${msg}`).catch(() => {});
  }
});

process.on('uncaughtException', (err) => {
  console.error('[CRASH-GUARD] Uncaught exception:', err.message);
  console.error(err.stack);
  // Exit with failure so the process manager restarts us cleanly.
  // A half-corrupted in-memory state is worse than a restart.
  process.exit(1);
});

const { Client, Events, GatewayIntentBits, Partials, REST, Routes, ChannelType } = require('discord.js');
const config = require('./config'); // validates config.json on load
const { commands, handleCommand } = require('./commands');
const { routeButton } = require('./buttons');
const { syncSeniority, seedMembership } = require('./ranks/seniority');
const { syncCalendar } = require('./community/event-calendar');
const { backfill, recordJoin } = require('./join-dates');
const { syncDrift } = require('./staff/permissions');
const { getPingRole, HOUR_MS, DAY_MS } = require('./utils');
const { scheduleEphemeralDelete, scheduleMessageDelete, isPlainEphemeralNote, delayForNote } = require('./auto-delete');
const store = require('./store');
const { handleKcCommand, handleClogCommand, handleProfileCommand, handleLeaderboardCommand, handleSkillsCommand, handleTotalCommand, handleCompareCommand, handleDryCommand, handleGainsCommand, handleAutocomplete, handleCompareBossSelect, handleCompareSkillSelect, handleCompareClogSelect, handleCompareSwapModal, handleLeaderboardSelect, handleDryPickSelect, handleHubSelect, handleHubModal, handleLbProfileSelect, kcEntry, refreshProfileLuck, syncWomGains } = require('./cards/showoff');
// /character dispatch returned Dec 21, 2026 (Dec 19, 2026 ruling);
// the pet-ownership sync runs from src/character/character.js as before.
const { handleCharacterSelect, syncAllPets } = require('./character/character');
const { snapshotToday } = require('./cards/gains');
const { handleModalSubmit, youngAccountFlag } = require('./applications/recruit');
const frontRoomSync = require('./applications/front-room-sync');
const { handleSuggestModal } = require('./community/suggestions');
const { handlePollModal } = require('./community/polls');
const { sweepExpiredBounties } = require('./community/bounty');
const { handleTeamModal, handleTeamSelect, handleTeamStepSelect, sweepExpiredTeams, sweepPendingButtons } = require('./teams');
const { reconcileVerifiedLinks, verifyFromHeldPosts, surfaceHeldPosts, publishRolesSnapshot, revokeCodeFor, handleForceUnlinkSelect, handleForceUnlinkRsnSelect } = require('./website/plugin-connect');
const { watchRenames } = require('./wom-sync/rename-watch');
const { syncFriends, syncWomGroup } = require('./website/friends');
const { syncTotalRoles } = require('./total-roles');
const { refreshCompRoster } = require('./competitions/comp-roster');
const { mergeSiteLinkRequests } = require('./website/link-requests');
const { handleStaffLinkSelect, handleStaffLinkModal } = require('./staff/staff-link');
const { handleNoteModal, handleNoteRemoveSelect, handleNoteOpenSelect, handleNoteMemberSelect, handleBanSelect } = require('./staff/notes');
const { handleAutomodAlertMessage, armAutomodNotes } = require('./staff/automod-notes');
const { handleWebsiteControlsSelect } = require('./staff/website-controls');
const { refreshChecklist } = require('./cc-checklist');
const { refresh: refreshStaffControlsPanel } = require('./staff/staff-controls');
const { refresh: refreshOwnerControlsPanel, handleHoldSelect, handlePanelTextSelect, handlePanelTextModal } = require('./staff/owner-controls');
const { refresh: refreshBountyControlsPanel, handleBountyControlsSelect, handleBountyControlsModal } = require('./staff/bounty-controls');
const { handleFormsSelect, handleFormsModal } = require('./forms/router');
const { warmProfiles } = require('./profile-warm');
const { syncChampions } = require('./competitions/champions');
const { syncCompetitions } = require('./competitions/competitions');
const { warmMemberStats } = require('./wom-warm');
const { onMemberLeave: onWomSyncLeave, onMemberRejoin: onWomSyncRejoin, startWomSyncAlerts } = require('./wom-sync/wom-sync-alerts');
const { ensureReminderPanel, sweepReminders, armPanelRefresh, pokePanelRefresh } = require('./reminders/reminder-panel');
const { ensureModmailPanel } = require('./conversations/modmail');
const { ensureModnotesDashboard } = require('./staff/modnotes-dashboard');
const { ensureRolesHeaders } = require('./staff/roles-headers');
// The one conversation engine (merge session 2, Dec 20, 2026): every
// DM and Contact Staff / Modmail thread message goes through its
// router, which hands old-store conversations to src/conversations/modmail.js.
const { handleMessage: handleConversationMessage, handleStartModal, handleStartSelect } = require('./conversations/conversations');
const { onMemberLeave: onCleanupLeave, onMemberRejoin: onCleanupRejoin } = require('./leavers/leaver-cleanup');
const { handleBoostMessage } = require('./community/boost-thanks');
const { handlePinNoticeMessage } = require('./pin-notice');
const { ensureLookupThread, handleLookupMessage, handleThreadUpdate: handleLookupThreadUpdate } = require('./staff/rsn-lookup');
const { ensureBumpTool, checkBumpTool } = require('./community/bump-tool');
const { keepThreadAwake } = require('./thread-keepawake');

// Command cooldowns: userId:commandName -> timestamp
const cooldowns = new Map();
// tickets handled via buttons.js; member select needs direct wiring
const { handleMemberSelect } = require('./conversations/tickets');

if (!process.env.DISCORD_TOKEN || !process.env.CLIENT_ID) {
  console.error('\nMissing DISCORD_TOKEN or CLIENT_ID. Copy .env.example to .env and fill it in.\n');
  process.exit(1);
}

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds, // slash commands, buttons
    GatewayIntentBits.GuildMembers, // welcome messages (enable "Server Members Intent" in portal)
    GatewayIntentBits.GuildMessages, // reading messages for the !kc / !clog commands
    GatewayIntentBits.MessageContent, // !-commands (portal toggle enabled 2026-10-19)
    GatewayIntentBits.DirectMessages, // modmail: user DMs to the bot (src/conversations/modmail.js)
    GatewayIntentBits.GuildVoiceStates, // /activity voice time (src/cards/activity.js)
    GatewayIntentBits.GuildMessageReactions, // /activity emoji counts from reactions (src/cards/activity.js)
  ],
  partials: [Partials.Channel, Partials.Message, Partials.Reaction], // uncached DM channels still emit MessageCreate for modmail; message/reaction partials let reaction counting see uncached messages
  // Default: only user mentions resolve. Sends that pass their own allowedMentions override this.
  allowedMentions: { parse: ['users'] },
});

// Log client errors instead of letting EventEmitter throw into uncaughtException.
client.on(Events.Error, (e) => console.error('[client]', e));

// Freeze watchdog: if the gateway has been logged in but not ready for 10
// continuous minutes, exit so systemd restarts the bot. The first ready gets
// 10 minutes from process start; every ready/resume resets the clock.
const NOT_READY_LIMIT_MS = 10 * 60 * 1000;
let lastReadyAt = Date.now();
const markReady = () => { lastReadyAt = Date.now(); };
client.on(Events.ClientReady, markReady);
client.on(Events.ShardReady, markReady);
client.on(Events.ShardResume, markReady);
setInterval(() => {
  if (client.isReady()) { markReady(); return; }
  const down = Date.now() - lastReadyAt;
  if (down >= NOT_READY_LIMIT_MS) {
    console.error(`[watchdog] gateway not ready for ${Math.round(down / 60000)} min; exiting for restart`);
    process.exit(1);
  }
}, 30 * 1000).unref();

// Graceful shutdown (Dec 15, 2026, deep review B6): a deploy stop
// sends SIGTERM, and with no handler the process died by signal -
// systemd logged every routine deploy stop as "Failed with result
// exit-code" and the gateway never disconnected cleanly. Now the
// bot logs the stop, gives the other signal handlers their moment
// (the activity engine flushes its store on the same signals), then
// destroys the client and exits 0.
let shuttingDown = false;
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[shutdown] ${sig} received; disconnecting and exiting cleanly.`);
    setTimeout(() => {
      try { client.destroy(); } catch { /* already down */ }
      process.exit(0);
    }, 500).unref();
  });
}

client.once(Events.ClientReady, async (c) => {
  console.log(`Logged in as ${c.user.tag}`);
  // Custom status bubble: the Elder on his Discord duties, rotating every 20 min.
  // Lines approved 2026-11-20.
  const BUBBLE_LINES = [
    'We have company. Try not to embarrass me.',
    'Another applicant. Do not make me regret this.',
    'Yes, yes. A drop. I saw it the first time.',
    'Your in-game name. Slowly, so I write it once.',
    'I promote the competent. It is a short list.',
    'A question. Wonderful. Make it a good one.',
    'A competition. Finally, something worth my time.',
    'When I say the ritual begins, it begins. Be there.',
    'Understaffed and overasked. As always.',
  ];
  let bubbleIdx = 0;
  const setBubble = () => {
    try { c.user.setActivity(BUBBLE_LINES[bubbleIdx % BUBBLE_LINES.length], { type: 4 }); } catch {}
    bubbleIdx++;
  };
  setBubble();
  setInterval(setBubble, 20 * 60 * 1000).unref();

  // Heartbeat for Docker HEALTHCHECK. Only written while the gateway is
  // connected: a dead WebSocket with a live event loop used to keep the
  // heartbeat fresh and hide a freeze from the healthcheck (two silent
  // freezes, Oct 17/18). Now the healthcheck fails within ~3 min and Docker
  // restarts the bot on its own.
  const { touchBootSession } = require('./bot-health');
  const heartbeat = () => {
    if (!c.isReady()) return;
    try {
      require('node:fs').writeFileSync('/tmp/bot-heartbeat', String(Date.now()));
    } catch {}
    // Same 60s tick keeps the boot-session stamp fresh, so the next
    // boot can report how long this run was up (see bot-health.js).
    touchBootSession();
  };
  heartbeat();
  setInterval(heartbeat, 60 * 1000);

  // Job tracking: records last success/failure per job and tells staff
  // about failures in the health channel.
  const jobStatus = require('./job-status');
  const { ensureHealthChannel, alertHealth, beginBootSession, formatUptime } = require('./bot-health');
  // Measure the previous run BEFORE this run's stamps overwrite its
  // state file; the boot post below reports that figure.
  const prevRunSecs = beginBootSession();
  healthClient = client;
  require('./store').setHealthClient(client);
  const failOpts = (name, label) => ({
    label,
    onFail: (msg) => alertHealth(client, `job:${name}`, `Job "${name}" failed: ${msg}`),
  });
  const run = (name, fn, label) => jobStatus.track(name, fn, failOpts(name, label));
  const runSync = (name, fn, label) => jobStatus.trackSync(name, fn, failOpts(name, label));

  // Register guild slash commands (instant, no 1-hour global wait).
  // B10: a failed registration (Discord 5xx, network blip) is reported
  // to Bot Health and the boot carries on, so every job still schedules.
  try {
    const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);
    const registered = await rest.put(
      Routes.applicationGuildCommands(process.env.CLIENT_ID, config.guildId),
      { body: commands.map((cmd) => cmd.data.toJSON()) }
    );
    // /help renders slash mention pills, which need the registered
    // command ids; hand them to the guide module.
    if (Array.isArray(registered)) {
      require('./guide/guide').setCommandIds(new Map(registered.map((c) => [c.name, c.id])));
    }
    console.log(`Registered ${commands.length} slash commands for guild ${config.guildId}.`);
  } catch (err) {
    console.error('[startup] Slash command registration failed:', err.message);
    jobStatus.recordFail('command-registration', err);
    alertHealth(client, 'job:command-registration', `Slash command registration failed at boot: ${err.message}. Commands may be stale; jobs are still running.`.slice(0, 300)).catch(() => {});
  }
  console.log('Bot is running. Leave this process on 24/7 (see README for hosting).');

  (async () => {
    const ch = await ensureHealthChannel(client);
    if (ch) {
      const when = new Date().toISOString().replace('T', ' ').slice(0, 16);
      // The uptime line reports the PREVIOUS run: this run is seconds
      // old by definition, so its own figure was always 0m/1m. No prior
      // session on record -> no uptime line at all.
      const suffix = prevRunSecs === null ? '' : `\nLast run: ${formatUptime(prevRunSecs)}`;
      await alertHealth(client, 'boot', `The bot is up. Started ${when} UTC.`, { suffix, noPing: true });
    }
  })().catch((e) => console.error('Health start-up note failed:', e.message));

  // Due-based daily jobs (B12): lastOk per job lives in
  // data/job-status.json. At boot (after the startup sweep) and every
  // 10 minutes, any job whose lastOk is older than its period runs, so
  // restarts never reset a daily clock.
  const jobs = require('./jobs');
  const guildNow = () => client.guilds.cache.get(config.guildId);
  const DAILY = [
    { name: 'seniority', fn: () => syncSeniority(client) },
    // Leaver-close runs every 6 hours (the owner's ruling, Dec 18,
    // 2026): daily left a case open up to a day past its day-7
    // boundary.
    { name: 'leaver-close', fn: () => require('./leavers/leaver-cleanup').closeExpiredCases(client, guildNow()), periodMs: 6 * HOUR_MS },
    { name: 'leaver-reconcile', fn: () => require('./leavers/leaver-cleanup').reconcileMembership(client, guildNow()) },
    // Case cards walk twice a day (Dec 24, 2026, leaver tracking
    // design B): every open case's card is refreshed from the
    // stores and live reads, stuck legs surface, and returns are
    // detected for closed cards. Leg events (case open, restore,
    // the close gate) refresh the card on their own; this walk is
    // the cadence that catches the legs nobody touches.
    { name: 'case-cards', fn: () => require('./leavers/case-card').refreshAllCards(client, guildNow()), periodMs: 12 * HOUR_MS },
    { name: 'friends', fn: () => syncFriends(client) },
    { name: 'total-roles', fn: () => syncTotalRoles(client) },
    { name: 'wom-group', fn: () => syncWomGroup() },
    { name: 'comp-roster', fn: () => refreshCompRoster(guildNow()) },
    // Champions runs hourly, not daily: comps end Friday 10am ET and
    // the daily slot landed 19 minutes before the Dec 18, 2026 BOTW
    // end, which left the winners unfiled for a full day.
    { name: 'champions', fn: () => syncChampions(client), periodMs: HOUR_MS },
    // Competitions runs every 3 hours, matching the standings
    // snapshot cadence the module is built for (one snapshot per
    // comp per 3 hours); daily left the live page and the momentum
    // view up to a day behind the comps it serves.
    { name: 'competitions', fn: () => syncCompetitions(), periodMs: 3 * HOUR_MS },
    // Card population guard (Dec 23, 2026): every 3 hours, the
    // competitions / calendar cadence, the bot's tracked names are
    // compared against the cards the website has actually built;
    // a divergence raises a no-ping Bot Health entry (the runtime
    // half of the StoryboardIM fix - the publisher list is pinned
    // in tests, this watches the live system).
    { name: 'card-population', fn: () => require('./website/card-population').checkCardPopulation(client), periodMs: 3 * HOUR_MS },
    // Front room sync (Dec 25, 2026): the new-member copies of the
    // standing Rules and Clan-Ranks stay one for one with the
    // standing channels. Message events mirror a change as it
    // happens; this hourly walk repairs any drift the events
    // missed and stays silent while the pairs agree.
    { name: 'front-room-sync', fn: () => frontRoomSync.reconcileFrontRoom(client), periodMs: HOUR_MS },
    { name: 'wom-warm', fn: () => warmMemberStats(), label: 'WOM member warm failed' },
    { name: 'profiles', fn: () => warmProfiles() },
    { name: 'drift', fn: () => syncDrift(client) },
    // Calendar runs every 3 hours (the owner's ruling, Dec 18, 2026):
    // a daily refresh left a moved or new event invisible on the
    // panel for up to a day.
    { name: 'calendar', fn: () => syncCalendar(client), periodMs: 3 * HOUR_MS },
    { name: 'thread-keepawake', fn: () => keepThreadAwake(client) },
    { name: 'rename-watch', fn: () => watchRenames(client), label: 'Rename watch failed' },
    { name: 'pet-sync', fn: () => syncAllPets(), label: 'Pet ownership sync failed' },
    // The Needs Attention job slot was removed in the Dec 22, 2026
    // cleanup: the panel retired Dec 19, 2026 and the slot only ever
    // reported a successful no-op. The module stays - the Staff Hub
    // reads its queue math.
    // Staff Hub card (Dec 19, 2026): the one-card merge, refreshed on
    // the same 30-minute cadence as Needs Attention.
    { name: 'staff-hub', fn: () => refreshStaffHub(), periodMs: 30 * 60 * 1000 },
  ].map((j) => ({ periodMs: DAY_MS, ...j }));
  const refreshStaffHub = async () => {
    const ok = await require('./staff/staff-hub').refresh(client);
    if (!ok) throw new Error('Staff Hub refresh skipped: panel channel or guild unavailable');
    return ok;
  };
  const scheduler = jobs.createDueScheduler({ table: DAILY, run, runSync, readStatus: jobStatus.readStatus });

  // Startup sweep: single shared guild fetch, then run all one-time jobs.
  // B11: every step goes through run(name, fn), so one failing step
  // cannot skip the rest and each failure is named in Bot Health.
  setTimeout(async () => {
    const guild = client.guilds.cache.get(config.guildId);
    if (guild) {
      const failedSteps = [];
      const dailyNames = new Set(DAILY.map((j) => j.name));
      const step = (name, fn, label) => run(name, async () => {
        // The sweep runs outside the due scheduler (fix pass): a
        // step whose name is also a daily job holds that job's slot
        // in the scheduler's running set while it runs, so a long
        // sweep and the scheduler's first tick can never run the
        // same job at the same time.
        const shared = dailyNames.has(name);
        if (shared && !scheduler.acquire(name)) {
          console.log(`[startup] step ${name} skipped: the scheduler is already running it`);
          return undefined;
        }
        try { return await fn(); } catch (e) { failedSteps.push(name); throw e; } finally { if (shared) scheduler.release(name); }
      }, label);
      let members = null;
      await step('startup:members', async () => {
        const { getMembers } = require('./guild-cache');
        members = await getMembers(guild, true); // force fresh, populates cache
      });
      await step('config-probe', () => jobs.runConfigProbe(client, guild, config, alertHealth));
      // Backfill join dates (uses shared member list)
      if (members) {
        await step('join-backfill', async () => {
          const n = await backfill(guild, members);
          if (n) console.log(`Join dates: backfilled ${n} member(s).`);
        });
      }
      // Publish the WOM group membership first: the tenure ledger
      // reconciles against it, and the seniority sync reads both.
      await step('wom-group', () => syncWomGroup());
      // Comp roster: rebuild once at boot so the files on disk match
      // current membership; approvals keep it fresh from here.
      await step('comp-roster', () => refreshCompRoster(guild));
      // Merge any RSN link requests the website dropped while the
      // bot was down (the minute loop below takes it from here).
      await step('site-link-merge', () => mergeSiteLinkRequests({ guild }));
      // Publish the guild roles snapshot the site API reads.
      await step('roles-snapshot', () => publishRolesSnapshot(client));
      // Seed recorded membership standing once (WOM members + rank
      // holders), before the first sync reads the records.
      await step('seed-membership', () => seedMembership(client));
      // Missed-event reconcile (Dec 9, 2026): departures and rejoins
      // the bot never saw while it was down get their full leave /
      // restore processing now, before the seniority sync reads the
      // records.
      await step('leaver-reconcile', () => require('./leavers/leaver-cleanup').reconcileMembership(client, guild, { offerPanel: true }));
      // Application decisions the bot died in the middle of are
      // re-opened for staff (Dec 9, 2026) - no stranded records.
      await step('application-recovery', () => require('./applications/recruit').recoverIncompleteDecisions(client));
      // One-time forum tag backfill (Dec 22, 2026): existing
      // application threads get their New / Approved / Denied tag
      // from the store; the run stamps itself off in the store.
      await step('application-tag-backfill', () => require('./applications/app-tags').reconcileApplicationTags(client));
      // Stage 7: publish the website contract snapshot at boot, so
      // site-export/ is never older than the last restart even if
      // nothing has written since.
      await step('site-export', () => require('./website/site-export').exportSiteSnapshot());
      await step('seniority', () => syncSeniority(client));
      // Other one-time checks (don't need member list)
      await step('drift', () => syncDrift(client));
      await step('calendar', () => syncCalendar(client));
      await step('bounties-sweep', () => sweepExpiredBounties(client));
      await step('teams-sweep', () => sweepExpiredTeams(client));
      await step('pending-buttons', () => sweepPendingButtons(client));
      // Plugin syncs prove RSN ownership: member records stamped with a
      // Discord id become verified links (active name untouched), and
      // held sync conflicts are surfaced to the staff log.
      await step('links-reconcile', async () => {
        const verifiedLinks = await reconcileVerifiedLinks();
        if (verifiedLinks) console.log(`Plugin connect: ${verifiedLinks} verified RSN link(s) reconciled.`);
        // B-1 (Dec 16, 2026): first syncs are held by the API until
        // the link verifies; the held post is the code proof, so
        // verify from it before the held lines are surfaced.
        const heldVerified = await verifyFromHeldPosts();
        if (heldVerified) console.log(`Plugin connect: ${heldVerified} verified RSN link(s) from held first syncs.`);
        await surfaceHeldPosts(client);
      });
      await step('rename-watch', () => watchRenames(client), 'Rename watch failed');
      // Publish Friend of the Clan role holders for the website roster.
      await step('friends', () => syncFriends(client));
      // Total level bracket roles, from the same linked-RSN inputs.
      await step('total-roles', () => syncTotalRoles(client));
      // Archive any finished WOM competitions for the hall of champions.
      await step('champions', async () => {
        const newChamps = await syncChampions(client);
        if (newChamps) console.log(`Champions: archived ${newChamps} finished competition(s).`);
      });
      // Publish running and upcoming WOM competitions for the website.
      await step('competitions', async () => {
        const liveComps = await syncCompetitions();
        if (liveComps) console.log(`Competitions: published ${liveComps} running/upcoming competition(s).`);
      });
      // The WOM member warm and the RuneProfile warm are NOT boot
      // steps (Dec 15, 2026, deep review E1): both already run as
      // daily scheduler jobs, and at boot they crawl their slow
      // passes (WOM limiter slots + RuneProfile fetches) ahead of
      // the staff panel refreshes below, leaving panels stale for
      // tens of minutes after every restart.
      await step('bump-ensure', () => ensureBumpTool(client));
      // Staff tool panels: repost into their configured threads on
      // boot, so a panel whose thread moved lands in its new home
      // on the next restart instead of waiting for its next use.
      await step('panel:cc-checklist', () => refreshChecklist(guild));
      await step('panel:rsn-lookup', () => ensureLookupThread(client));
      await step('panel:staff-controls', () => refreshStaffControlsPanel(guild));
      await step('panel:owner-controls', () => refreshOwnerControlsPanel(guild));
      await step('panel:bounty-controls', () => refreshBountyControlsPanel(guild));
      await step('panel:reminders', async () => {
        const ok = await ensureReminderPanel(client);
        // The boot refresh IS a reminder-panel sweep: record it under
        // the hourly job's name too. It used to record only as
        // 'panel:reminders', so after any restart the hourly job's
        // lastOk aged past twice its period before its first tick
        // (interval timers restart with the process) and the stale
        // watchdog flagged a healthy panel (Dec 11 + Dec 13, 2026).
        if (ok) jobStatus.recordOk('reminder-panel');
        return ok;
      });
      await step('panel:modmail', () => ensureModmailPanel(client));
      await step('panel:modnotes-dashboard', () => ensureModnotesDashboard(client));
      await step('panel:roles-headers', () => ensureRolesHeaders(client));
      await step('staff-hub', () => refreshStaffHub());
      // Thread-notification sweep (standing rule, Dec 10, 2026): clear
      // any "started a thread" system messages (type 18 only) left in
      // the panel parent channels; new creations delete theirs at the
      // source via the utils helper.
      await step('thread-notify-sweep', async () => {
        const { sweepThreadNotifications } = require('./utils');
        const parents = [...new Set([config.womSync?.panelChannelId, config.modmail?.parentChannelId].filter(Boolean))];
        for (const id of parents) {
          const ch = await client.channels.fetch(id).catch(() => null);
          if (!ch) continue;
          const n = await sweepThreadNotifications(ch);
          if (n) console.log(`Thread notifications: swept ${n} in channel ${id}.`);
        }
      });
      // About the Forsaken thread: un-archive it if it slept, so the
      // Apply-Here pointer's link keeps landing on a listed thread.
      await step('thread-keepawake', () => keepThreadAwake(client));
      // Daily gains baseline for !gains (cache-only, no API calls).
      await step('gains-snapshot', () => {
        if (snapshotToday()) console.log('Gains: recorded the daily snapshot.');
      });
      if (failedSteps.length) {
        // Each failed step already alerted Bot Health under its own name.
        jobStatus.recordFail('startup-sweep', new Error(`steps failed: ${failedSteps.join(', ')}`));
      } else {
        jobStatus.recordOk('startup-sweep');
      }
    }
    // Boot run for the due-based jobs (leaver-close and housekeeping
    // included); jobs the sweep just ran are fresh and skipped.
    await scheduler.runDue().catch((e) => console.error('[jobs] boot due run failed:', e.message));
  }, 30 * 1000);
  scheduler.start();

  // Recurring loops (use cached data where possible)
  setInterval(() => runSync('site-link-merge', () => mergeSiteLinkRequests({ guild: guildNow() }), 'Link request merge failed'), 60 * 1000);
  setInterval(() => runSync('gains-snapshot', () => snapshotToday(), 'Gains snapshot failed'), 6 * 3600 * 1000);
  setInterval(() => run('bump-tool', () => checkBumpTool(client)), 10 * 60 * 1000);
  setInterval(() => run('bounties-sweep', () => sweepExpiredBounties(client)), 6 * 3600 * 1000);
  setTimeout(() => { run('bounty-sync', () => require('./community/bounty-sync').syncBountyPool(client)); }, 5 * 60 * 1000);
  setInterval(() => run('bounty-sync', () => require('./community/bounty-sync').syncBountyPool(client)), 24 * 3600 * 1000);
  setInterval(() => run('luck-refresh', () => refreshProfileLuck(), 'Profile luck refresh failed'), 6 * 3600 * 1000);
  run('luck-refresh', () => refreshProfileLuck(), 'Profile luck refresh failed');
  // Daily WOM update + gains warm-up: every 24h. The boot run
  // fires only when the last good sync is stale (Dec 15, 2026,
  // deep review E2): a deploy restart used to re-run the whole
  // pass minutes after the last one finished, burning WOM budget
  // and churning the cache/gains/vault files for nothing.
  const gainsRec = jobStatus.readStatus()['wom-gains'];
  const gainsLastOk = gainsRec && gainsRec.lastOk ? Date.parse(gainsRec.lastOk) : 0;
  if (!gainsLastOk || Date.now() - gainsLastOk >= 20 * 3600 * 1000) {
    setTimeout(() => { run('wom-gains', () => syncWomGains(), 'WOM gains sync failed'); }, 180 * 1000);
  } else {
    console.log(`[boot] wom-gains boot run skipped: last good sync ${Math.round((Date.now() - gainsLastOk) / HOUR_MS)}h ago; the daily interval keeps it fresh.`);
  }
  setInterval(() => run('wom-gains', () => syncWomGains(), 'WOM gains sync failed'), 24 * 3600 * 1000);
  // Event-loop watchdog: a starved loop misses Discord's
  // 3-second interaction window (the /dry failure, Nov 2,
  // 2026). Log lag loudly so a slow builder is visible in
  // the journal instead of silent.
  let lastTick = Date.now();
  setInterval(() => {
    const now = Date.now();
    const lag = now - lastTick - 30 * 1000;
    if (lag > 3000) console.error(`[watchdog] Event loop lagged ${(lag / 1000).toFixed(1)}s`);
    // B34: plain Docker never restarts on an unhealthy status, so a
    // loop starved for over a minute exits for systemd to restart us.
    if (lag > 60 * 1000) {
      console.error(`[watchdog] Event loop lagged ${(lag / 1000).toFixed(0)}s; exiting for restart`);
      process.exit(1);
    }
    lastTick = now;
  }, 30 * 1000);
  setInterval(() => run('roles-snapshot', () => publishRolesSnapshot(client), 'Roles snapshot publish failed'), 5 * 60 * 1000);
  setInterval(() => run('teams-sweep', () => sweepExpiredTeams(client)), 3600 * 1000);
  setInterval(() => run('links-reconcile', () => reconcileVerifiedLinks().then(() => verifyFromHeldPosts()).then(() => surfaceHeldPosts(client))), 3600 * 1000);
  // WOM sync alerts: daily 14:00 UTC sweep of WOM group vs Discord
  // drift, posted to the CC checklist thread (self-scheduling module).
  // B36a: both daily sweeps run through run(), so they record lastOk
  // and a failure reaches Bot Health.
  startWomSyncAlerts(client, run);
  // Member activity counting (/activity card): loads its store,
  // seeds open voice sessions, and runs its own tick/flush loop.
  require('./cards/activity').start(client);
  // Reminder panel: hourly sweep posts stage pings (owner only) and
  // refreshes the panel (src/reminders/reminder-panel.js). The
  // change refresh is armed alongside it: every membership write
  // (a standing change, a departure's 'left' mark) re-renders the
  // panel at once through the store's change listener.
  armPanelRefresh(client);
  // AutoMod → notes sync: stamp the first-arm watermark so only
  // alerts from this boot on can ever file (automod-notes.js).
  armAutomodNotes();
  // Staff Hub: the change refresh is armed alongside the panel's -
  // every write to a store the hub displays re-renders the hub at
  // once through the store's change door (staff-hub's
  // armHubRefresh). The arm also starts the hub's time-driven
  // check (a stage or mark boundary crossed pokes the same
  // refresh within a minute); the 30-minute job above stays as
  // the backstop behind both.
  require('./staff/staff-hub').armHubRefresh(client);
  // Modmail panel: the same change door keeps the panel's waiting
  // count and Open modmails link current - every write to the
  // modmail or conversations store re-renders the panel at once
  // (modmail's armModmailPanelRefresh).
  require('./conversations/modmail').armModmailPanelRefresh(client);
  // Mod-And-Notes dashboard: the same change door keeps the card
  // current - every write to the staff-notes store (a staffer's
  // add, a removal, an AutoMod block filing) re-renders it at
  // once (modnotes-dashboard's armDashboardRefresh).
  require('./staff/modnotes-dashboard').armDashboardRefresh(client);
  // Layout store (src/layouts): the owner's stored menu layouts.
  // Armed with the client so a refused layout reaches Bot-Health
  // (no ping). Each standing panel registers the refresh it already
  // runs; when a stored layout is stored, replaced or removed, the
  // watcher runs that refresh and the panel re-posts in place the
  // way it always refreshes. The store ships empty, so until the
  // owner sends a layout nothing here ever fires.
  {
    const layouts = require('./layouts');
    layouts.arm(client);
    const guild = () => client.guilds.cache.get(config.guildId);
    const panels = [
      ['Staff Hub', () => refreshStaffHub()],
      ['Modmail', () => require('./conversations/modmail').refreshModmailPanel(client)],
      ['Mod And Notes', () => require('./staff/modnotes-dashboard').refreshDashboard(client)],
      ['Staff Controls', () => refreshStaffControlsPanel(guild())],
      ['Owner Controls', () => refreshOwnerControlsPanel(guild())],
      ['Reminders', () => sweepReminders(client)],
      ['Gone Quiet', () => sweepReminders(client)],
      ['CC Rank Checklist', () => refreshChecklist(guild())],
      ['WOM Sync', () => require('./wom-sync/wom-sync-alerts').refreshPanel(client)],
      ['RSN Lookup', () => ensureLookupThread(client)],
      ['Contact Staff', () => require('./conversations/tickets').repostTicketPanel(guild())],
      ['Event Calendar', () => syncCalendar(client)],
      ['Apply-Here', () => require('./applications/recruit').repostApplicationPanel(guild())],
      ['Bump', () => ensureBumpTool(client)],
    ];
    for (const [name, fn] of panels) {
      layouts.onLayoutChange(name, fn);
    }
    layouts.startWatch();
  }
  // A skipped sweep (panel thread unreachable, member list
  // unavailable) returns false without throwing; turn that into a
  // recorded failure so job status never claims a success that did
  // not happen (the stale watchdog reads the same record).
  setInterval(() => run('reminder-panel', async () => {
    const ok = await sweepReminders(client);
    if (!ok) throw new Error('reminder sweep skipped: panel thread or member list unavailable');
  }, 'Reminder panel sweep failed'), 3600 * 1000);

  // Roles panel pictures (Dec 26, 2026, the header set's ship): the
  // two pictures above the Roles panels are pinned and kept by
  // src/staff/roles-headers.js — adopted untouched, re-pinned if a
  // pin drops, and a Bot Health entry if one is ever proven gone
  // (the bot holds no copy to re-post). Hourly is plenty: the
  // pictures change only by a person's hand.
  setInterval(() => run('roles-headers', () => ensureRolesHeaders(client), 'Roles headers keep failed'), 3600 * 1000);

  // Comp Card (Dec 26, 2026): one live card per comp in the staff
  // hub walks the comp week — steps tick from live proof, the owner
  // is pinged only about missing steps, Friday verifies the comp
  // went live, and the card flips to a winners stage at week's end.
  // It replaces the loose comp-reminder posts; the module gates its
  // own stages by ET day, so idle checks record nothing.
  setInterval(() => run('comp-card', async () => {
    await require('./competitions/comp-card').runCompCard(client);
  }, 'Comp card check failed'), 30 * 60 * 1000);

  // B36b: stale-job watchdog. Hourly, alert Bot Health for any job whose
  // lastOk is older than twice its period (a loop that silently died).
  const PERIODS = {
    ...Object.fromEntries(DAILY.map((j) => [j.name, j.periodMs])),
    'site-link-merge': 60 * 1000,
    'gains-snapshot': 6 * HOUR_MS,
    'bump-tool': 10 * 60 * 1000,
    'bounties-sweep': 6 * HOUR_MS,
    'bounty-sync': DAY_MS,
    'luck-refresh': 6 * HOUR_MS,
    'wom-gains': DAY_MS,
    'roles-snapshot': 5 * 60 * 1000,
    'teams-sweep': HOUR_MS,
    'links-reconcile': HOUR_MS,
    'wom-sync-sweep': DAY_MS,
    'reminder-panel': HOUR_MS,
    'role-watch-sweep': DAY_MS,
    'comp-card': 30 * 60 * 1000,
    'roles-headers': HOUR_MS,
  };
  const watchdog = setInterval(() => {
    const stale = jobs.staleJobs(jobStatus.readStatus(), PERIODS);
    if (stale.length) {
      alertHealth(client, 'stale-jobs', `Stale jobs (no success in over twice their period): ${stale.join(', ')}.`).catch(() => {});
    }
  }, HOUR_MS);
  watchdog.unref();
});

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    // Plain ephemeral notes (expired-card notes, cooldown notes, error
    // notes) auto-delete after 10 minutes, wherever they are sent
    // from. Anything with components, embeds or files is left alone.
    if (typeof interaction.reply === 'function') {
      const origReply = interaction.reply.bind(interaction);
      interaction.reply = async (opts) => {
        const out = await origReply(opts);
        if (isPlainEphemeralNote(opts)) scheduleEphemeralDelete(interaction, delayForNote(opts.content));
        return out;
      };
      const origFollowUp = interaction.followUp.bind(interaction);
      interaction.followUp = async (opts) => {
        const out = await origFollowUp(opts);
        if (isPlainEphemeralNote(opts)) scheduleMessageDelete(out, delayForNote(opts.content));
        return out;
      };
    }
    if (interaction.isChatInputCommand()) {
      // Cooldown: 3s per user per command (prevents spam)
      const cooldownKey = `${interaction.user.id}:${interaction.commandName}`;
      const now = Date.now();
      const lastUsed = cooldowns.get(cooldownKey) || 0;
      if (now - lastUsed < 3000) {
        await interaction.reply({
          content: 'Slow down a moment.',
          ephemeral: true,
        }).catch(() => {});
        return;
      }
      cooldowns.set(cooldownKey, now);
      // Clean up old entries periodically (prevent memory leak)
      if (cooldowns.size > 1000) {
        for (const [k, t] of cooldowns) {
          if (now - t > 60000) cooldowns.delete(k);
        }
      }
      await handleCommand(interaction);
    } else if (interaction.isAutocomplete()) {
      await handleAutocomplete(interaction);
    } else if (interaction.isButton()) {
      // Button cooldown: 2s per user (prevents button spam).
      // Team finder is a guided wizard with rapid taps — skip the cooldown there.
      // Say so instead of dropping the tap silently (ruling 2026-11-21),
      // same note the command cooldown gives.
      const btnKey = `${interaction.user.id}:button`;
      const btnNow = Date.now();
      // Wizard steps are exempt; team join/leave stay under the standard cooldown.
      const cooldownExempt = interaction.customId.startsWith('team:')
        && !interaction.customId.startsWith('team:join:')
        && !interaction.customId.startsWith('team:leave:');
      if (!cooldownExempt && btnNow - (cooldowns.get(btnKey) || 0) < 2000) {
        await interaction.reply({
          content: 'Slow down a moment.',
          ephemeral: true,
        }).catch(() => {});
        return;
      }
      if (!cooldownExempt) cooldowns.set(btnKey, btnNow);
      await routeButton(interaction);
    } else if (interaction.isStringSelectMenu()) {
      if (interaction.customId.startsWith('lbpick:')) {
        await handleLeaderboardSelect(interaction);
      } else if (interaction.customId.startsWith('hub:')) {
        await handleHubSelect(interaction);
      } else if (interaction.customId.startsWith('lbprofpick:')) {
        await handleLbProfileSelect(interaction);
      } else if (interaction.customId.startsWith('drypick:')) {
        await handleDryPickSelect(interaction);
      } else if (interaction.customId.startsWith('tfinder:conv:')) {
        await require('./conversations/transcript-finder').handleFinderConvSelect(interaction);
      } else if (interaction.customId.startsWith('char:')) {
        await handleCharacterSelect(interaction);
      } else if (interaction.customId.startsWith('cmpboss:')) {
        await handleCompareBossSelect(interaction);
      } else if (interaction.customId.startsWith('cmpskill:')) {
        await handleCompareSkillSelect(interaction);
      } else if (interaction.customId.startsWith('cmpclog:')) {
        await handleCompareClogSelect(interaction);
      } else if (interaction.customId === 'member:select') {
        await handleMemberSelect(interaction);
      } else if (interaction.customId.startsWith('note:rm:')) {
        await handleNoteRemoveSelect(interaction);
      } else if (interaction.customId.startsWith('note:open:')) {
        await handleNoteOpenSelect(interaction);
      } else if (interaction.customId === 'note:bansel') {
        await handleBanSelect(interaction);
      } else if (interaction.customId.startsWith('forceunlink:rsn:')) {
        await handleForceUnlinkRsnSelect(interaction);
      } else if (interaction.customId === 'octl:paneltext:group' || interaction.customId === 'octl:paneltext:key') {
        await handlePanelTextSelect(interaction);
      } else if (interaction.customId.startsWith('bctl:')) {
        // Bounty Controls flow selects (lane, pool, repost,
        // proof type, proof target, close pick).
        await handleBountyControlsSelect(interaction);
      } else if (interaction.customId.startsWith('fstep:')) {
        // The forms steps' pickers (dormant, test-account door).
        await handleFormsSelect(interaction);
      } else if (interaction.customId === 'team:pick') {
        await handleTeamSelect(interaction);
      } else if (interaction.customId.startsWith('team:mksel:')) {
        await handleTeamStepSelect(interaction);
      } else if (interaction.customId.startsWith('team:teamcontractsel:')) {
        const { handleTeamContractSelect } = require('./teams');
        await handleTeamContractSelect(interaction, interaction.customId.split(':')[2]);
      } else {
        // Unknown select menu — ignore
        console.warn(`[index.js] Unhandled select menu: ${interaction.customId}`);
      }
    } else if (interaction.isUserSelectMenu()) {
      if (interaction.customId === 'note:pickmember') {
        await handleNoteMemberSelect(interaction);
      } else if (interaction.customId === 'moddash:pickadd') {
        await require('./staff/modnotes-dashboard').handleDashboardAddSelect(interaction);
      } else if (interaction.customId === 'moddash:pickview') {
        await require('./staff/modnotes-dashboard').handleDashboardViewSelect(interaction);
      } else if (interaction.customId === 'tfinder:pick') {
        await require('./conversations/transcript-finder').handleFinderMemberSelect(interaction);
      } else if (interaction.customId === 'stafflink:member') {
        await handleStaffLinkSelect(interaction);
      } else if (interaction.customId === 'forceunlink:member') {
        await handleForceUnlinkSelect(interaction);
      } else if (interaction.customId === 'octl:hold:member') {
        await handleHoldSelect(interaction);
      } else if (interaction.customId === 'modmail:pick') {
        await handleStartSelect(interaction);
      } else if (interaction.customId === 'm360:pick') {
        await require('./staff/member-360').handleMember360Select(interaction);
      } else if (interaction.customId === 'webctl:member') {
        await handleWebsiteControlsSelect(interaction);
      } else {
        console.warn(`[index.js] Unhandled user select menu: ${interaction.customId}`);
      }
    } else if (interaction.isModalSubmit()) {
      const [modalKind] = interaction.customId.split(':');
      if (modalKind === 'suggest') {
        await handleSuggestModal(interaction);
      } else if (modalKind === 'poll') {
        // The poll Suggest step (poll:suggest:<pollId>): the typed
        // new option joins the poll it was tapped on.
        await handlePollModal(interaction);
      } else if (modalKind === 'hubmodal') {
        await handleHubModal(interaction);
      } else if (modalKind === 'cmpmodal') {
        await handleCompareSwapModal(interaction);
      } else if (modalKind === 'team') {
        await handleTeamModal(interaction);
      } else if (modalKind === 'stafflink') {
        await handleStaffLinkModal(interaction);
      } else if (modalKind === 'modmail') {
        await handleStartModal(interaction);
      } else if (modalKind === 'fstepnp' || modalKind === 'fstepsn') {
        // The forms steps' add steps (dormant, test-account door).
        await handleFormsModal(interaction);
      } else if (modalKind === 'bctl') {
        // The Bounty Controls add-a-target step (the one typed
        // field in the surface; the old octl:bounty modal is
        // boxed, Dec 28, 2026).
        await handleBountyControlsModal(interaction);
      } else if (modalKind === 'paneltext') {
        await handlePanelTextModal(interaction);
      } else if (modalKind === 'note') {
        await handleNoteModal(interaction);
      } else {
        await handleModalSubmit(interaction);
      }
    }
  } catch (err) {
    console.error('Interaction error:', err);
    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply({ content: 'Something went wrong. Try again.', ephemeral: true }).catch((e) => console.error("[index.js] Non-fatal error:", e.message));
    } else if (interaction.deferred && !interaction.replied) {
      // Deferred but never answered: edit the deferral so the member sees an error.
      await interaction.editReply({ content: 'Something went wrong. Try again.', components: [], embeds: [] }).catch((e) => console.error("[index.js] Non-fatal error:", e.message));
    }
  }
});

// Boost thank-you: Discord's own boost system messages get one thank-you
// post in General (boost-thanks.js). Separate handler so the !-command
// routing below never sees them.
client.on(Events.MessageCreate, async (message) => {
  await handleBoostMessage(message);
});

// Pin notices and thread-start posts: when the bot pins a standing
// post or starts a thread, Discord's own system post is deleted on
// sight (pin-notice.js). The owner's rules: no pin notice stands, and
// the bot's "started a thread" posts go the same way. A member's own
// system posts name the member and are left alone.
client.on(Events.MessageCreate, async (message) => {
  await handlePinNoticeMessage(message);
});

// AutoMod → notes sync: an AutoMod block alert in aMod-Log files
// a staff note on the member (automod-notes.js). The module
// ignores everything that is not an AutoMod block alert.
client.on(Events.MessageCreate, async (message) => {
  await handleAutomodAlertMessage(message);
});

// RSN Lookup thread: staff type a name, the bot answers (rsn-lookup.js).
client.on(Events.MessageCreate, async (message) => {
  await handleLookupMessage(message);
});

// Conversation relay: user DMs to the bot and staff replies inside
// conversation threads (src/conversations/conversations.js; conversations still
// open on the old modmail store are handed to src/conversations/modmail.js). The
// router ignores everything that is not part of a conversation.
client.on(Events.MessageCreate, async (message) => {
  await handleConversationMessage(message);
});

// Member activity counting (/activity): counts only — one increment
// per non-bot guild message, plus an emoji-token scan of the text
// (the text itself is never stored).
client.on(Events.MessageCreate, (message) => {
  require('./cards/activity').onMessage(message);
});

// Member activity emoji counting (/activity): a reaction counts for
// the member who added it; only the emoji's id/glyph is recorded.
client.on(Events.MessageReactionAdd, (reaction, user) => {
  require('./cards/activity').onReaction(reaction, user);
});

// Member activity voice sessions (/activity): join/leave/switch
// timing, AFK channel excluded inside the module.
client.on(Events.VoiceStateUpdate, (oldState, newState) => {
  require('./cards/activity').onVoiceStateUpdate(oldState, newState);
});

// A member who leaves mid-session has it closed, not left accruing.
client.on(Events.GuildMemberRemove, (member) => {
  require('./cards/activity').onMemberRemove(member);
});

// Front room sync: a post created, edited, or deleted in the
// standing Rules or Clan-Ranks channel is mirrored into its
// new-member copy as it happens. The module ignores every other
// channel; the hourly front-room-sync job repairs any drift.
client.on(Events.MessageCreate, async (message) => {
  await frontRoomSync.onMessageCreate(client, message);
});
client.on(Events.MessageUpdate, async (oldMessage, newMessage) => {
  await frontRoomSync.onMessageUpdate(client, oldMessage, newMessage);
});
client.on(Events.MessageDelete, async (message) => {
  await frontRoomSync.onMessageDelete(client, message);
});
client.on(Events.MessageBulkDelete, async (messages) => {
  await frontRoomSync.onMessageBulkDelete(client, messages);
});
// The lookup thread auto-archives after a quiet week (10080 is Discord's cap): reopen it.
client.on(Events.ThreadUpdate, async (oldThread, newThread) => {
  await handleLookupThreadUpdate(oldThread, newThread);
});

// !-prefixed show-off commands (!kc / !clog / !profile / !leaderboard). Everything else ignores
// messages; interactions are the bot's main input.
client.on(Events.MessageCreate, async (message) => {
  if (message.author.bot) return;
  let text = message.content.trim();
  if (text.startsWith('/!')) text = text.slice(1); // accept /!kc as well as !kc
  if (!text.startsWith('!')) return;
  const parts = text.slice(1).trim().split(/\s+/);
  const cmd = (parts[0] || '').toLowerCase();
  try {
    if (cmd === 'kc') await handleKcCommand(message, parts.slice(1));
    else if (cmd === 'clog') await handleClogCommand(message, parts.slice(1));
    else if (cmd === 'profile') await handleProfileCommand(message, parts.slice(1));
    else if (cmd === 'leaderboard') await handleLeaderboardCommand(message, parts.slice(1));
    else if (cmd === 'skills') await handleSkillsCommand(message, parts.slice(1));
    else if (cmd === 'total') await handleTotalCommand(message, parts.slice(1));
    else if (cmd === 'compare') await handleCompareCommand(message, parts.slice(1));
    else if (cmd === 'dry') await handleDryCommand(message, parts.slice(1));
    else if (cmd === 'gains') await handleGainsCommand(message, parts.slice(1));
    else if (cmd === 'log') await handleClogCommand(message, parts.slice(1));
    else if (cmd === 'lvl' || cmd === 'levels') await handleSkillsCommand(message, parts.slice(1));
    // Boss shortcut: !toa, !zulrah, !vork and friends show that boss's KC
    // card. Real commands above always win; this only fires for an exact
    // boss key.
    else if (kcEntry(cmd)) await handleKcCommand(message, [cmd, ...parts.slice(1)]);
    // Not a command at all: in a DM, hand the message to modmail
    // (Dec 19, 2026, modmail pass session 2, class 6). "!help I
    // need a staff member" used to vanish between the modmail "!"
    // filter and this router's silence - the router owns the one
    // command list, so the fall-through lives here and cannot
    // drift from it. Guild "!" unknowns stay ignored.
    else if (message.channel && message.channel.type === ChannelType.DM) await handleConversationMessage(message, { viaRouter: true });
  } catch (err) {
    console.error(`Show-off command ${cmd} failed:`, err.message);
  }
});

// Republish the roles snapshot shortly after membership or role changes
// (debounced; the 5-minute loop is the backstop).
let snapshotTimer = null;
function scheduleSnapshot() {
  if (snapshotTimer) return;
  snapshotTimer = setTimeout(() => {
    snapshotTimer = null;
    publishRolesSnapshot(client).catch((e) => console.error('Roles snapshot publish failed:', e.message));
  }, 15 * 1000);
  snapshotTimer.unref();
}

// Invalidate the member cache when roles change so syncs use fresh data.
// Only on role changes — nicknames/avatar updates fire this event constantly
// and would thrash the cache for no benefit.
client.on(Events.GuildMemberUpdate, (oldMember, newMember) => {
  const oldRoles = oldMember.roles.cache;
  const newRoles = newMember.roles.cache;
  if (oldRoles.size === newRoles.size && oldRoles.every((r) => newRoles.has(r.id))) return;
  const { invalidateCache } = require('./guild-cache');
  invalidateCache();
  scheduleSnapshot();
  // Not in the Clan Yet watch: once any standing role lands (for
  // example a staff hand-grant), the waiting marker comes off.
  const { handleNotInClanUpdate } = require('./reminders/not-in-clan');
  handleNotInClanUpdate(newMember);
  // Role watch: staff promote guests by editing roles by hand, so
  // when an access role changes the watcher lines the membership
  // records up behind the move (src/staff/role-watch.js).
  const { onMemberUpdate: onRoleWatchUpdate } = require('./staff/role-watch');
  onRoleWatchUpdate(client, oldMember, newMember).catch((e) => console.error('[role-watch] update failed:', e.message));
  // Seniority trigger (Dec 26, 2026): a watched role landing or
  // leaving (staff roles, Member, Guest) runs the seniority pass
  // for that one person right away - the staff rank hold and the
  // ladder treatment follow the roles in seconds, and the daily
  // pass stays as the backstop (src/ranks/seniority.js).
  const { onSeniorityRoleChange } = require('./ranks/seniority');
  onSeniorityRoleChange(client, oldMember, newMember).catch((e) => console.error('[seniority] role-change trigger failed:', e.message));
  // Standing watch: the hand changes role watch cannot settle on
  // its own (a standing role with no matching record) are tracked
  // in Bot Health with the actor named and a one-tap record
  // button (src/leavers/standing-watch.js).
  const { onMemberUpdate: onStandingWatchUpdate } = require('./leavers/standing-watch');
  onStandingWatchUpdate(client, oldMember, newMember).catch((e) => console.error('[standing-watch] update failed:', e.message));
});

client.on(Events.GuildMemberAdd, async (member) => {
  // Invalidate cached member list so syncs see the new member immediately
  const { invalidateCache } = require('./guild-cache');
  invalidateCache();
  scheduleSnapshot();
  recordJoin(member.id, member.joinedAt);
  // WOM sync: a rejoin ends any departed case held for the removal
  // alert (src/wom-sync/wom-sync-alerts.js). The hook guards itself.
  onWomSyncRejoin(client, member.id).catch((e) => console.error('[join] WOM sync rejoin handling failed:', e.message));
  // Leaver cleanup: with a cleanup case still open for them, a
  // leave case restores itself here; a panel case posts the
  // restore offer in the CC checklist thread.
  onCleanupRejoin(client, member).catch((e) => console.error('[join] cleanup rejoin handling failed:', e.message));
  // Everyone-ping role: assign on join so announcements reach all members
  try {
    const pingRole = getPingRole(member.guild);
    if (pingRole && !member.roles.cache.has(pingRole.id)) {
      await member.roles.add(pingRole);
    }
  } catch (e) {
    console.error('The Forsaken auto-assign failed:', e.message);
  }
  // Not in the Clan Yet marker: everyone who lands here is in the
  // Discord but not in the clan yet, applied or not. Bots never wear it.
  try {
    const { markerRoleId } = require('./reminders/not-in-clan');
    const markerId = markerRoleId();
    if (!member.user.bot && markerId && !member.roles.cache.has(markerId)) {
      const markerRole = member.guild.roles.cache.get(markerId);
      if (markerRole) await member.roles.add(markerRole, 'New joiner; not in the clan yet');
    }
  } catch (e) {
    console.error('[join] Not in the Clan Yet assign failed:', e.message);
  }
  // Under-30 join flag (Nov 5, 2026): a young Discord account is
  // flagged to the staff log at join, replacing the old application
  // age question. No role change, no DM, no action on the member.
  try {
    const flag = youngAccountFlag(member.user);
    if (flag) {
      const log = member.guild.channels.cache.get(config.tickets.logChannelId);
      if (log) await log.send({ content: flag.text, allowedMentions: { parse: [] } });
    }
  } catch (e) {
    console.error('Under-30 join flag failed:', e.message);
  }
});

// A member who leaves loses their plugin connect code.
client.on(Events.GuildMemberRemove, (member) => {
  try {
    revokeCodeFor(member.id);
    require('./guild-cache').invalidateCache();
    scheduleSnapshot();
  } catch (e) {
    console.error('[leave] connect code revoke failed:', e.message);
  }
  // WOM sync: if the departed member's RSNs are still in the Wise
  // Old Man group, alert the CC checklist thread so staff can remove
  // them by hand. Runs after (and never disturbs) the revoke above.
  onWomSyncLeave(client, member).catch((e) => console.error('[leave] WOM sync alert failed:', e.message));
  // Leaver cleanup: open the cleanup case behind the departure
  // (record marked left, link parked, checklist, comp roster).
  // Runs after the WOM sync snapshot above, which reads the link
  // before the case parks it.
  onCleanupLeave(client, member).catch((e) => console.error('[leave] cleanup case failed:', e.message));
  // Reminders panel: a departure takes the person off the panel
  // at once, not at the next hourly sweep. The cleanup's 'left'
  // mark pokes the panel through the store listener on its own;
  // this poke covers the departure that writes no record (a
  // not-applied holder of the marker role has none).
  pokePanelRefresh();
  // Applications self-manage (Dec 9, 2026): an applicant who leaves
  // with an application still open has it closed by the recruit
  // flow itself - record cleared, WOM case cleared, thread stamped.
  require('./applications/recruit').handleApplicantLeave(client, member)
    .catch((e) => console.error('[leave] applicant application close failed:', e.message));
});

// Member leave logging handled by Sapphire (2026-10-11)

client.login(process.env.DISCORD_TOKEN);
