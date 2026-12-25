// Regression tests for the Dec 16, 2026 security + bug hunt fixes
// (bot side). Each test names the hunt item it guards; several fail
// on the pre-fix code by design. Run with the suite runner:
//   tools/run-suites.sh   (never directly against the standing copy)
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { ChannelType, Collection } = require('discord.js');

const DATA = path.join(__dirname, '..', 'data');
process.env.DROPTRACKER_USER_ID = '100000000000000006'; // synthetic fixture relay (real id lives in env, Dec 23, 2026)
const config = require('../src/config');

let passed = 0;
let failed = 0;
const failures = [];
async function t(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok - ${name}`);
  } catch (err) {
    failed += 1;
    failures.push(`${name}: ${err.message}`);
    console.log(`  FAIL - ${name}: ${err.message}`);
  }
}

function backupFile(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
}
function restoreFile(file, orig) {
  if (orig !== null) fs.writeFileSync(file, orig);
  else if (fs.existsSync(file)) fs.unlinkSync(file);
}

(async () => {
  // ---- B-2: bounty feed lines only from the DropTracker relay ----
  console.log('\nB-2 bounty proof feed gate');
  {
    const bounty = require('../src/community/bounty');
    const fetchFeedLines = bounty._internals.fetchFeedLines;
    const relayId = config.droptrackerUserId;
    const chatId = config.channels.clanChat;
    assert.ok(relayId && chatId, 'config carries the relay id and clan chat channel');
    const now = Date.now();
    const mkMsg = (authorId, content, at) => ({
      author: { id: authorId },
      content,
      embeds: [],
      createdTimestamp: at,
    });
    const batch = new Collection([
      ['m1', { id: 'm1', ...mkMsg(relayId, 'Real Drop received a drop: Magic fang', now) }],
      // A member typing the same line in #clan-chat forged the old
      // "proven" verdict: the flattener took every author.
      ['m2', { id: 'm2', ...mkMsg('999999999999999999', 'Forged Name received a drop: Magic fang', now) }],
    ]);
    const chan = {
      isTextBased: () => true,
      messages: {
        fetch: async (opts) => (opts && opts.before ? new Collection() : batch),
      },
    };
    const client = { channels: { fetch: async (id) => (id === chatId ? chan : null) } };
    await t('only relay-authored lines reach the proof checker', async () => {
      const lines = await fetchFeedLines(client, now - 1000);
      assert.strictEqual(lines.length, 1);
      assert.ok(lines[0].text.includes('Real Drop'));
    });
  }

  // ---- Activity: system messages + prototype-named speakers -------
  console.log('\nActivity counting guards');
  {
    const activity = require('../src/cards/activity');
    const T = activity._test;
    await t('system messages are not counted as member activity', async () => {
      T.wipe();
      const now = Date.now();
      T.raw().startedAt = now - 1000;
      T.raw().cc.startedAt = now - 1000;
      const base = { guild: { id: config.guildId }, channelId: 'chan-sys-test' };
      // A pin notice: system flag + non-default type, human author.
      activity.onMessage({ ...base, author: { id: 'u-sys', bot: false }, system: true, type: 6 });
      activity.onMessage({ ...base, author: { id: 'u-sys', bot: false }, system: false, type: 0 });
      assert.strictEqual(T.windowTotals('u-sys', 24, now + 1000).m, 1, 'only the real message counts');
    });
    await t("a speaker named 'constructor' cannot corrupt CC counts", async () => {
      T.wipe();
      const now = Date.now();
      T.raw().startedAt = now - 1000;
      T.raw().cc.startedAt = now - 1000;
      T.recordCcLine('Constructor', now);
      assert.strictEqual(T.raw().cc.totals.constructor, 1);
      // Backfill only imports days before live counting started.
      T.mergeCcBackfill({ days: { [T.dayKey(now - 2 * 24 * 3600 * 1000)]: { Constructor: 2 } } }, now);
      assert.strictEqual(T.raw().cc.totals.constructor, 3);
      const agg = T.ccAggregates(now);
      assert.strictEqual(typeof agg.byRsn.constructor.all, 'number');
      assert.strictEqual(agg.byRsn.constructor.all, 3);
    });
  }

  // ---- B-9 reversal: a staff-moved Friend CAN become a member ------
  // The Dec 16, 2026 security hunt added a block store: staff Move to
  // Friend wrote a block and the Become a Member flow refused at four
  // points. The owner ruled the same day: "Friend of the clan can become
  // member." The block store, its writes, and all four checks are
  // removed; this test drives the exact state B-9 used to refuse - a
  // Friend whose membership record was cleared by a staff move -
  // through the whole flow and requires the promotion to land.
  console.log('\nB-9 reversal: staff-moved Friend completes Become a Member');
  {
    const store = require('../src/store');
    const tickets = require('../src/conversations/tickets');
    const G = config.guildId;
    const U = 'user-b9-regression';
    await t('block store API is gone from the store', async () => {
      assert.strictEqual(typeof store.markFriendMoveBlock, 'undefined');
      assert.strictEqual(typeof store.getFriendMoveBlock, 'undefined');
      assert.strictEqual(typeof store.clearFriendMoveBlock, 'undefined');
    });
    await t('staff-moved Friend promotes end to end', async () => {
      // The staff-move end state: Friend role held, record cleared.
      store.clearMembershipStanding(G, U);
      assert.strictEqual(store.getMembership(G)[U], undefined);
      const roleIds = [
        config.roles.member,
        config.roles.friend,
        config.recruit.types.guest.roleId,
        config.recruit.types.iron.roleId,
        config.recruit.types.main.roleId,
        ...((config.seniorityRanks || []).map((r) => r.roleId)),
      ];
      const guild = {
        id: G,
        roles: { cache: new Collection(roleIds.map((id) => [id, { id }])) },
        channels: { cache: new Collection() },
      };
      const held = new Collection([[config.roles.friend, { id: config.roles.friend }]]);
      const member = {
        id: U,
        roles: {
          cache: held,
          add: async (id) => { held.set(id, { id }); },
          remove: async (id) => { held.delete(id); },
        },
      };
      // Door: the panel button must offer the picker's first question
      // (recruit's "What game mode do you play?"), not the old
      // staff-move refusal.
      let door = null;
      await tickets.handleTicketButton({
        customId: 'ticket:create:member',
        member, guild, guildId: G,
        reply: async (p) => { door = p; },
      });
      assert.ok(door, 'the button answered');
      assert.ok(!String(door.content || '').includes('Staff moved you'), 'no refusal at the door');
      assert.ok(Array.isArray(door.components) && door.components.length === 1, 'account-type menu offered');
      assert.strictEqual(door.content, 'What game mode do you play?', 'game mode question first');
      // Pick: Ironman, then the kind of iron. No RSN on file for this
      // user, so the kind-of-iron tap runs the promotion directly.
      let final = null;
      await tickets.handleMemberButton({
        customId: 'member:pick:ironman',
        member, guild, guildId: G,
        reply: async (p) => { final = p; },
        update: async (p) => { final = p; },
        deferReply: async () => {},
        deferUpdate: async () => {},
        editReply: async (p) => { final = p; },
      });
      assert.ok(final && String(final.content || '').includes('Welcome aboard'), 'promotion completed');
      assert.ok(held.has(config.roles.member), 'Member role added');
      assert.ok(held.has(config.recruit.types.iron.roleId), 'Ironman label added');
      assert.ok(!held.has(config.roles.friend), 'Friend role removed by the promotion');
      const rec = store.getMembership(G)[U];
      assert.ok(rec && rec.standing === 'member' && rec.via === 'promotion', 'membership record written');
      store.clearMembershipStanding(G, U);
    });
  }

  // ---- B-6: corrupt links file is quarantined, not read as empty ---
  console.log('\nB-6 corrupt-file quarantine');
  {
    const membership = require('../src/membership');
    const linksFile = path.join(DATA, 'rsn-links.json');
    await t('loadLinks quarantines a corrupt rsn-links.json', async () => {
      const orig = backupFile(linksFile);
      try {
        fs.writeFileSync(linksFile, '{not json');
        const links = membership.loadLinks();
        assert.deepStrictEqual(links, {});
        const asides = fs.readdirSync(DATA).filter((f) => f.startsWith('rsn-links.json.corrupt-'));
        assert.ok(asides.length >= 1, 'corrupt file moved aside');
        for (const f of asides) fs.unlinkSync(path.join(DATA, f));
      } finally {
        restoreFile(linksFile, orig);
      }
    });
  }

  // ---- B-4: CC checklist buttons reload before they save ----------
  console.log('\nB-4 cc-checklist stale save');
  {
    const cc = require('../src/cc-checklist');
    const ccFile = path.join(DATA, 'cc-checklist.json');
    await t('done tap after a concurrent clear cannot overwrite the newer list', async () => {
      const orig = backupFile(ccFile);
      try {
        fs.writeFileSync(ccFile, JSON.stringify({
          entries: [{ id: 'e-a', userId: 'u1' }, { id: 'e-b', userId: 'u2' }],
          messageId: null,
          page: 0,
        }));
        const replies = [];
        const interaction = {
          customId: 'cc:done:e-a',
          user: { id: 'staff-1' },
          member: {
            roles: { cache: { some: () => false, has: () => false } },
            permissions: { has: () => true }, // Administrator -> isStaff
          },
          guild: { id: 'g-test' },
          // During the ack, another tap clears e-a and a new entry
          // e-c is filed: the on-disk list is now [e-b, e-c].
          deferReply: async () => {
            fs.writeFileSync(ccFile, JSON.stringify({
              entries: [{ id: 'e-b', userId: 'u2' }, { id: 'e-c', userId: 'u3' }],
              messageId: null,
              page: 0,
            }));
          },
          editReply: async (p) => { replies.push(p); },
          reply: async (p) => { replies.push(p); },
        };
        await cc.handleCcButton(interaction);
        assert.ok(
          replies.some((r) => String(r.content || '').includes('Entry not found')),
          `expected the not-found answer, got: ${JSON.stringify(replies.map((r) => r.content))}`,
        );
        const after = JSON.parse(fs.readFileSync(ccFile, 'utf8'));
        assert.deepStrictEqual(after.entries.map((e) => e.id), ['e-b', 'e-c'], 'the newer list was not overwritten');
      } finally {
        restoreFile(ccFile, orig);
      }
    });
  }

  // ---- B-5: a failed modmail open tells the member -----------------
  console.log('\nB-5 modmail open failure');
  {
    const modmail = require('../src/conversations/modmail');
    await t("member is told when their DM can't open a thread", async () => {
      const sentToUser = [];
      const parent = {
        id: 'parent-1',
        threads: { create: async () => { throw new Error('Missing Permissions'); } },
      };
      const message = {
        author: {
          id: 'user-b5-test',
          bot: false,
          username: 'someone',
          displayAvatarURL: () => '',
          send: async (p) => { sentToUser.push(p); },
        },
        channel: { type: ChannelType.DM },
        attachments: new Map(),
        content: 'hello staff, I need help',
        client: {
          channels: { fetch: async () => parent },
          guilds: { cache: { get: () => null } },
        },
      };
      await modmail.handleModmailMessage(message);
      assert.strictEqual(sentToUser.length, 1, 'the member got exactly one failure notice');
      assert.ok(String(sentToUser[0].content).includes('didn\'t reach staff'));
      const logFile = path.join(DATA, 'modmail-log.json');
      const log = fs.existsSync(logFile) ? JSON.parse(fs.readFileSync(logFile, 'utf8')) : {};
      const lines = log['user-b5-test'] || [];
      assert.ok(lines.some((l) => l.from === 'system'), 'the drop is noted in the transcript');
    });
  }

  // ---- B-1: claim squatting - the bot-side trust gate --------------
  console.log('\nB-1 plugin link verification');
  {
    const pluginConnect = require('../src/website/plugin-connect');
    const rsnLinks = require('../src/rsn-links');
    const { recordHasSyncData } = pluginConnect._internals;
    const syncDir = path.join(DATA, 'plugin-sync');
    const membersDir = path.join(syncDir, 'members');
    const heldFile = path.join(syncDir, 'held.jsonl');
    const heldStateFile = path.join(DATA, 'held-verify-state.json');
    const linksFile = path.join(DATA, 'rsn-links.json');

    await t('a bare owner stamp is not sync data; real sync payloads are', async () => {
      assert.strictEqual(recordHasSyncData({ rsn: 'X', discordId: '1' }), false);
      assert.strictEqual(recordHasSyncData({ rsn: 'X', discordId: '1', collectionLog: { items: {} } }), false);
      assert.strictEqual(recordHasSyncData({ rsn: 'X', discordId: '1', slayerLog: { monsters: { Abyssal: { kills: 3, streak: 1 } } } }), true);
      assert.strictEqual(recordHasSyncData({ rsn: 'X', discordId: '1', collectionLog: { items: { 123: 1 } } }), true);
    });

    await t('reconcile verifies only records a real sync wrote', async () => {
      const origLinks = backupFile(linksFile);
      const bareFile = path.join(membersDir, 'bare-claim.json');
      const dataFile = path.join(membersDir, 'data-claim.json');
      try {
        fs.mkdirSync(membersDir, { recursive: true });
        // womId preset on both so the reconcile never calls WOM.
        fs.writeFileSync(bareFile, JSON.stringify({ rsn: 'Bare Claim', discordId: 'user-bare', womId: 999001 }));
        fs.writeFileSync(dataFile, JSON.stringify({
          rsn: 'Data Claim', discordId: 'user-data', womId: 999002,
          slayerLog: { monsters: { Abyssal: { kills: 3, streak: 1 } } },
        }));
        await pluginConnect.reconcileVerifiedLinks();
        assert.ok(!rsnLinks.getRsnEntry('user-bare').verified.includes('Bare Claim'), 'bare stamp must not verify');
        assert.ok(rsnLinks.getRsnEntry('user-data').verified.includes('Data Claim'), 'synced record verifies');
      } finally {
        restoreFile(bareFile, null);
        restoreFile(dataFile, null);
        restoreFile(linksFile, origLinks);
      }
    });

    await t('held first sync verifies the link; rival claims never do', async () => {
      const origLinks = backupFile(linksFile);
      const origHeld = backupFile(heldFile);
      const origState = backupFile(heldStateFile);
      const heldRecFile = path.join(membersDir, 'held-test-rsn.json');
      const ownedRecFile = path.join(membersDir, 'owned-rsn.json');
      const rivalRecFile = path.join(membersDir, 'rival-rsn.json');
      try {
        fs.mkdirSync(membersDir, { recursive: true });
        restoreFile(heldStateFile, null); // cursor starts at 0
        // Records carry womId so no WOM lookup happens in the test.
        fs.writeFileSync(heldRecFile, JSON.stringify({ rsn: 'Held Test Rsn', discordId: null, womId: 999003 }));
        fs.writeFileSync(ownedRecFile, JSON.stringify({ rsn: 'Owned Rsn', discordId: 'owner-x', womId: 999004 }));
        fs.writeFileSync(rivalRecFile, JSON.stringify({ rsn: 'Rival Rsn', discordId: null, womId: 999005 }));
        fs.writeFileSync(heldFile, [
          JSON.stringify({ ts: '2026-12-16T00:00:00Z', discordId: 'user-b1', rsn: 'Held Test Rsn', field: 'slayerLog' }),
          JSON.stringify({ ts: '2026-12-16T00:01:00Z', discordId: 'user-b1', rsn: 'Owned Rsn', field: 'slayerLog' }),
          '',
        ].join('\n'));
        await pluginConnect.verifyFromHeldPosts();
        assert.ok(rsnLinks.getRsnEntry('user-b1').verified.includes('Held Test Rsn'), 'first sync verifies');
        assert.ok(!rsnLinks.getRsnEntry('user-b1').verified.includes('Owned Rsn'), 'a record owned by another member never auto-verifies');
        // Second sweep: a rival tries the name user-b1 now holds.
        fs.appendFileSync(heldFile, JSON.stringify({ ts: '2026-12-16T00:02:00Z', discordId: 'user-rival', rsn: 'Held Test Rsn', field: 'drops' }) + '\n');
        await pluginConnect.verifyFromHeldPosts();
        assert.ok(!rsnLinks.getRsnEntry('user-rival').verified.includes('Held Test Rsn'), 'rival claim on a held name is refused');
        assert.strictEqual(rsnLinks.verifiedOwnerOf('Held Test Rsn'), 'user-b1');
      } finally {
        restoreFile(heldRecFile, null);
        restoreFile(ownedRecFile, null);
        restoreFile(rivalRecFile, null);
        restoreFile(heldFile, origHeld);
        restoreFile(heldStateFile, origState);
        restoreFile(linksFile, origLinks);
      }
    });
  }

  console.log(`\n${'='.repeat(50)}`);
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failures.length > 0) {
    console.log('\nFailures:');
    failures.forEach((f) => console.log(`  - ${f}`));
    process.exit(1);
  }
  console.log('All security-fix regression tests passed.');
})();
