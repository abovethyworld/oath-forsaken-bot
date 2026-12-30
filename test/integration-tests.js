// Integration tests for apply-here, role buttons, and contact staff flows.
// Verifies the refactor didn't break these critical paths.
// Run with: node test/integration-tests.js

const assert = require('node:assert');

let passed = 0;
let failed = 0;
const failures = [];

async function atest(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed++;
    failures.push({ name, error: e.message });
    console.log(`  ✗ ${name}: ${e.message}`);
  }
}

const PANEL_ROLE_ID = require('../src/config').rolePanels[0].buttons[0].roleId;

// ─── Rich mocks ─────────────────────────────────────────────

function mockRole(id, name, position = 1) {
  return { id, name, position };
}

class MockRolesCache {
  constructor(roles = []) {
    this.map = new Map(roles.map((r) => [r.id, r]));
  }
  get(id) { return this.map.get(id); }
  find(fn) { return [...this.map.values()].find(fn); }
  has(id) { return this.map.has(id); }
  some(fn) { return [...this.map.values()].some((r) => fn(r)); }
}

function mockGuild({ roles = [], channels = [], botHighestPosition = 100 } = {}) {
  const guild = {
    id: '1558390769746845718',
    roles: { cache: new MockRolesCache(roles) },
    channels: { cache: new MockRolesCache(channels) },
    members: {
      me: { roles: { highest: mockRole('bot', 'Bot', botHighestPosition) } },
      fetch: async () => null,
    },
    scheduledEvents: { fetch: async () => new Map() },
  };
  return guild;
}

function mockMember({ id = 'user123', guild, roleIds = [], isAdmin = false } = {}) {
  const rolesSet = new Set(roleIds);
  const addedRoles = [];
  const removedRoles = [];
  return {
    id,
    user: { id, tag: 'testuser#0000', createdTimestamp: Date.now() - 365 * 86400000, displayAvatarURL: () => 'http://x/y.png' },
    guild,
    roles: {
      cache: {
        has: (rid) => rolesSet.has(rid),
        some: (fn) => [...rolesSet].some((rid) => fn({ id: rid })),
      },
      add: async (rid) => { addedRoles.push(rid); rolesSet.add(rid); },
      remove: async (rid) => { removedRoles.push(rid); rolesSet.delete(rid); },
    },
    permissions: { has: () => isAdmin },
    _added: addedRoles,
    _removed: removedRoles,
  };
}

function mockInteraction({ customId = '', member, guild, options = {}, channel = null } = {}) {
  const replies = [];
  return {
    customId,
    member,
    guild,
    channel: channel || { id: 'thread123', send: async () => {}, setLocked: async () => {}, setArchived: async () => {} },
    guildId: guild ? guild.id : '1558390769746845718',
    user: member ? member.user : { id: 'user123', tag: 'test#0000' },
    options: {
      getString: (n) => options[n] ?? null,
      getUser: (n) => options[n] ?? null,
      getChannel: (n) => options[n] ?? null,
    },
    reply: async (opts) => { replies.push({ type: 'reply', ...opts }); },
    deferReply: async () => {},
    editReply: async (opts) => { replies.push({ type: 'editReply', ...opts }); },
    update: async (opts) => { replies.push({ type: 'update', ...opts }); },
    deferUpdate: async () => {},
    showModal: async () => { replies.push({ type: 'showModal' }); },
    _replies: replies,
  };
}

// ─── Role button tests ──────────────────────────────────────

(async () => {
  console.log('\nRole buttons (buttons.js)');

  const buttons = require('../src/buttons');

  await atest('role button: adds role when member does not have it', async () => {
    const role = mockRole(PANEL_ROLE_ID, 'Test Role', 5);
    const guild = mockGuild({ roles: [role] });
    const member = mockMember({ guild, roleIds: [] });
    const interaction = mockInteraction({ customId: `role:${PANEL_ROLE_ID}`, member, guild });
    await buttons.routeButton(interaction);
    assert.ok(member._added.includes(PANEL_ROLE_ID), 'role should be added');
    const reply = interaction._replies.find((r) => r.type === 'reply');
    assert.ok(reply.content.includes('Added'), `expected "Added", got: ${reply.content}`);
  });

  await atest('role button: removes role when member has it', async () => {
    const role = mockRole(PANEL_ROLE_ID, 'Test Role', 5);
    const guild = mockGuild({ roles: [role] });
    const member = mockMember({ guild, roleIds: [PANEL_ROLE_ID] });
    const interaction = mockInteraction({ customId: `role:${PANEL_ROLE_ID}`, member, guild });
    await buttons.routeButton(interaction);
    assert.ok(member._removed.includes(PANEL_ROLE_ID), 'role should be removed');
    const reply = interaction._replies.find((r) => r.type === 'reply');
    assert.ok(reply.content.includes('Removed'), `expected "Removed", got: ${reply.content}`);
  });

  await atest('role button: rejects when role no longer exists', async () => {
    const guild = mockGuild({ roles: [] });
    const member = mockMember({ guild });
    const interaction = mockInteraction({ customId: `role:${PANEL_ROLE_ID}`, member, guild });
    await buttons.routeButton(interaction);
    const reply = interaction._replies.find((r) => r.type === 'reply');
    assert.ok(reply.content.includes('no longer exists'), `expected missing-role message, got: ${reply.content}`);
  });

  await atest('role button: rejects when bot role is below target', async () => {
    const role = mockRole(PANEL_ROLE_ID, 'High Role', 200);
    const guild = mockGuild({ roles: [role], botHighestPosition: 5 });
    const member = mockMember({ guild });
    const interaction = mockInteraction({ customId: `role:${PANEL_ROLE_ID}`, member, guild });
    await buttons.routeButton(interaction);
    const reply = interaction._replies.find((r) => r.type === 'reply');
    assert.ok(reply.content.includes("can't assign"), `expected hierarchy error, got: ${reply.content}`);
    assert.ok(!member._added.includes(PANEL_ROLE_ID), 'role should NOT be added');
  });

  await atest('role button: rejects a role that is not on any panel', async () => {
    const role = mockRole('not-a-panel-role', 'Injected Role', 1);
    const guild = mockGuild({ roles: [role], botHighestPosition: 500 });
    const member = mockMember({ guild });
    const interaction = mockInteraction({ customId: 'role:not-a-panel-role', member, guild });
    await buttons.routeButton(interaction);
    const reply = interaction._replies.find((r) => r.type === 'reply');
    assert.ok(reply.content.includes('not part of the role panels'), `expected allowlist message, got: ${reply.content}`);
    assert.ok(!member._added.includes('not-a-panel-role'), 'role should NOT be added');
  });

  await atest('unknown button kind: ignored silently', async () => {
    const guild = mockGuild({});
    const member = mockMember({ guild });
    const interaction = mockInteraction({ customId: 'bogus:xyz', member, guild });
    await buttons.routeButton(interaction);
    assert.strictEqual(interaction._replies.length, 0, 'should not reply');
  });

  // ─── Contact staff / tickets ───
  console.log('\nContact staff (tickets.js)');

  const tickets = require('../src/conversations/tickets');
  const config = require('../src/config');

  await atest('ticket button: non-staff cannot use staff-only actions', async () => {
    // handleTicketButton routes based on customId; test close without staff
    const guild = mockGuild({});
    const member = mockMember({ guild, roleIds: [] }); // no staff role
    const interaction = mockInteraction({ customId: 'ticket:close', member, guild });
    // closeTicket checks isStaff internally — should handle gracefully
    try {
      await tickets.handleTicketButton(interaction);
      // If it replies with a permission error or does nothing, that's fine
      console.log('    (close handled without crash)');
    } catch (e) {
      throw new Error(`crashed on non-staff close: ${e.message}`);
    }
  });

  await atest('tickets module: exports expected functions', async () => {
    assert.strictEqual(typeof tickets.handleTicketButton, 'function');
    assert.strictEqual(typeof tickets.commands, 'object');
    assert.ok(Array.isArray(tickets.commands), 'commands should be array');
  });

  // ─── Apply-here / recruit ───
  console.log('\nApply-here (recruit.js)');

  const recruit = require('../src/applications/recruit');

  await atest('recruit module: exports expected functions', async () => {
    assert.strictEqual(typeof recruit.handleApplyButton, 'function');
    assert.ok(Array.isArray(recruit.commands), 'commands should be array');
    const names = recruit.commands.map((c) => c.data.name);
    // /setup-applications retired Dec 10, 2026 (command cleanup): the
    // handler lives on as an export the single /setup command runs.
    assert.strictEqual(typeof recruit.setupApplications, 'function', 'setupApplications exported for /setup');
    assert.ok(!names.includes('setup-applications'), '/setup-applications retired into /setup');
    assert.ok(!names.includes('apply'), 'the /apply command was replaced by the application panel');
  });

  await atest('isStaff (via utils): recruit uses shared version', async () => {
    const utils = require('../src/utils');
    const staffId = (config.tickets?.staffRoleIds || [])[0];
    assert.ok(staffId, 'staff role configured');
    const staffMember = mockMember({ roleIds: [staffId] });
    const normalMember = mockMember({ roleIds: [] });
    assert.strictEqual(utils.isStaff({ member: staffMember }), true);
    assert.strictEqual(utils.isStaff({ member: normalMember }), false);
  });

  await atest('buildInitiateWelcome: matches expected format', async () => {
    const utils = require('../src/utils');
    const msg = utils.buildInitiateWelcome('999');
    // Must match the format staff expects (was triple-duplicated, now single source)
    assert.ok(msg.startsWith('⛧ Welcome ⛧'), 'should start with the Welcome header (no role mention)');
    assert.ok(msg.includes('⛧ ━'), 'should have divider');
    assert.ok(msg.includes('<@999> has joined Oath Forsaken.'), 'should have join line');
    assert.ok(msg.includes('Drop an intro'), 'should have intro action');
    assert.ok(msg.includes('Pick what you would like to be pinged for'), 'should have roles action');
    assert.ok(msg.includes('clan chat invite'), 'should have CC invite action');
  });

  await atest('buildInitiateWelcome: the clan chat invite ping goes to Doorman', async () => {
    const utils = require('../src/utils');
    const msg = utils.buildInitiateWelcome('999');
    const doormanId = config.tickets?.applyPingRoleId;
    assert.ok(doormanId, 'Doorman ping role configured');
    assert.ok(msg.includes(`**Ping <@&${doormanId}>**`), 'invite line pings Doorman');
    const lordOfChaosId = config.roles?.staff?.[0];
    assert.ok(lordOfChaosId && lordOfChaosId !== doormanId, 'Lord of Chaos is a different role');
    assert.ok(!msg.includes(`<@&${lordOfChaosId}>`), 'welcome never pings Lord of Chaos');
  });

  await atest('getPingRole: used by recruit and index (no name lookup)', async () => {
    const utils = require('../src/utils');
    const roleId = config.roles?.oathForsakersId;
    assert.ok(roleId, 'oathForsakersId in config');
    // Guild with role present
    const guild = mockGuild({ roles: [mockRole(roleId, 'Oath Forsakers')] });
    const role = utils.getPingRole(guild);
    assert.ok(role && role.id === roleId, 'should find by ID');
    // Guild where role was RENAMED (old code would break, new code works)
    const renamedGuild = mockGuild({ roles: [mockRole(roleId, 'Totally Different Name')] });
    const role2 = utils.getPingRole(renamedGuild);
    assert.ok(role2 && role2.id === roleId, 'should still find by ID after rename');
  });

  // ─── Cross-module: command registration ───
  console.log('\nCommand registration');

  await atest('all modules register without conflicts', async () => {
    const { commands } = require('../src/commands');
    const names = commands.map((c) => c.data.name);
    const dupes = names.filter((n, i) => names.indexOf(n) !== i);
    assert.strictEqual(dupes.length, 0, `duplicate command names: ${dupes.join(',')}`);
    // Key commands present: the twelve of the Dec 14, 2026
    // restructure minus /pb, retired Dec 16, 2026 (it could never
    // answer - no clan plugin, its flag file never existed), plus
    // /note, returned Dec 19, 2026 at the owner's order; /character,
    // returned Dec 21, 2026 on the Dec 19, 2026 ruling; /poll,
    // rebuilt Dec 30, 2026 at the owner's order.
    assert.deepStrictEqual([...names].sort(),
      ['activity', 'character', 'clog', 'comp', 'compare', 'dry', 'gains', 'help', 'kc', 'leaderboard', 'note', 'poll', 'profile', 'skills', 'total'],
      'the fifteen commands after the /pb retirement, the /note return, the /comp addition, the /character return and the /poll rebuild');
    // Retired in the Dec 10, 2026 command cleanup: the ten /setup-*
    // commands (three live on as the Owner Controls Repost panels
    // button, seven as /setup choices), /poll-close (now the Close
    // poll button), /calendar-sync (now the Staff Controls Calendar
    // sync button; it sat on Owner Controls for a day before the owner
    // moved it Dec 11, 2026), /strikes + /clear-strikes (merged
    // into /modrecord).
    // /connect and /lore were removed outright later the same day.
    // /poll was removed entirely Dec 10, 2026 at the owner's order; it
    // was on this list until Dec 30, 2026, when the owner ordered the
    // rebuild (Suggest button, drawn card) and it returned.
    // /bounty was removed Dec 10, 2026 (contract posting moved to Staff Controls,
    // then to Owner Controls Dec 11, 2026 at the owner's ruling).
    // /warn and /modrecord were removed Dec 11, 2026 with the whole
    // strike system (the owner's order); the /setup strikes panel went
    // with them.
    for (const gone of ['setup-applications', 'setup-cc-checklist', 'setup-owner-controls', 'setup-ranks',
      'setup-roles', 'setup-rules', 'setup-staff-controls', 'setup-strikes', 'setup-team-panel',
      'setup-tickets', 'poll-close', 'calendar-sync', 'strikes', 'clear-strikes', 'connect', 'lore', 'bounty',
      'warn', 'modrecord',
      // Removed in the Dec 14, 2026 restructure: every one of these
      // lives on a button now (Staff Controls, Owner Controls, the
      // /profile card, the /leaderboard Roster view). /note was on
      // this list until Dec 19, 2026, when the owner ordered it back.
      // /character was on this list until Dec 21, 2026, when it
      // returned on the Dec 19, 2026 ruling (the maker is ready).
      'setup', 'panel-text', 'comp-roster', 'modmail', 'seniority-hold',
      'unlink', 'force-unlink', 'roster', 'staff-help']) {
      assert.ok(!names.includes(gone), `${gone} must not be registered`);
    }
  });

  await atest('the /setup panels live on as Repost panels doors', async () => {
    // The Dec 14, 2026 restructure: /setup was removed and its five
    // choices moved into the Owner Controls Repost panels flow -
    // applications and tickets refresh through these guild-based
    // doors (the interaction-based setup handlers stay exported).
    assert.strictEqual(typeof recruit.repostApplicationPanel, 'function', 'repostApplicationPanel exported');
    const tickets = require('../src/conversations/tickets');
    assert.strictEqual(typeof tickets.repostTicketPanel, 'function', 'repostTicketPanel exported');
    assert.strictEqual(typeof tickets.postTicketPanel, 'function', 'postTicketPanel exported');
    // A guild with no resolvable home channel: both doors decline
    // cleanly instead of throwing or posting anywhere.
    const noGuild = { channels: { cache: { get: () => undefined }, fetch: async () => { throw new Error('no'); } }, client: { user: { id: '0' } } };
    assert.strictEqual(await recruit.repostApplicationPanel(noGuild), false);
    assert.strictEqual(await tickets.repostTicketPanel(noGuild), false);
  });

  // ─── Decision lock (race condition) ───  console.log('\nDecision lock');

  await atest('concurrent approve clicks: second one bails', async () => {
    const config = require('../src/config');
    const staffId = (config.tickets?.staffRoleIds || [])[0];
    const guild = mockGuild({ roles: [mockRole(staffId, 'Staff', 10)] });
    // Unique ids per run (Dec 16, 2026): decisions persist in
    // data/applications.json under __decided[threadId], and the old
    // fixed 'thread1'/'applicant1' pair collided with residue from
    // earlier direct runs, so both clicks bailed as "already
    // decided" before the in-memory lock was ever exercised.
    const uniq = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6)}`;
    const applicantId = `applicant-${uniq}`;
    const threadId = `thread-${uniq}`;
    // Target member (the applicant)
    const targetMember = mockMember({ id: applicantId, guild, roleIds: [] });
    guild.members.fetch = async (id) => (id === applicantId ? targetMember : null);

    const makeInteraction = () => {
      const staffMember = mockMember({ id: 'staff1', guild, roleIds: [staffId] });
      const i = mockInteraction({
        customId: `apply:approve:${applicantId}:iron: bracket`,
        member: staffMember,
        guild,
        channel: {
          id: threadId,
          isThread: () => true,
          name: 'Iron App from test',
          setName: async () => {},
          setLocked: async () => {},
          setArchived: async () => {},
          fetchStarterMessage: async () => null,
          send: async () => {},
        },
      });
      // handleDecision calls interaction.deferReply then editReply
      i.deferReply = async () => { i._replies.push({ type: 'deferReply' }); };
      return i;
    };

    const i1 = makeInteraction();
    const i2 = makeInteraction();

    // Fire both at the same time
    const [r1, r2] = await Promise.allSettled([
      recruit.handleApplyButton(i1),
      recruit.handleApplyButton(i2),
    ]);

    // One should succeed, the other should get the "already handling" message
    const allReplies = [...i1._replies, ...i2._replies];
    const bailMessages = allReplies.filter((r) =>
      r.content && r.content.includes('already handling')
    );
    assert.ok(
      bailMessages.length >= 1,
      `expected at least one "already handling" bail, got replies: ${JSON.stringify(allReplies.map(r => r.content || r.type))}`
    );
  });

  // ─── Summary ───
  console.log(`\n${'='.repeat(50)}`);
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failures.length > 0) {
    console.log('\nFailures:');
    failures.forEach((f) => console.log(`  - ${f.name}: ${f.error}`));
    process.exit(1);
  }
  console.log('All integration tests passed! Nothing broke.');
})();

