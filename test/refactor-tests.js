// Test suite for the refactored bot functions.
// Run with: node test/refactor-tests.js
// Uses lightweight mocks — no Discord connection needed.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed++;
    failures.push({ name, error: e.message });
    console.log(`  ✗ ${name}: ${e.message}`);
  }
}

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

// ─── Mock builders ──────────────────────────────────────────

function mockRole(id, name, position = 1) {
  return { id, name, position };
}

function mockGuild(roles = []) {
  const cache = new Map(roles.map((r) => [r.id, r]));
  return {
    id: '1558390769746845718',
    roles: { cache: { get: (id) => cache.get(id), find: (fn) => [...cache.values()].find(fn) } },
    members: { me: null },
  };
}

function mockMember({ roleIds = [], isAdmin = false, guild = null } = {}) {
  const roles = new Map(roleIds.map((id) => [id, { id }]));
  return {
    id: '123456789',
    guild,
    roles: {
      cache: {
        has: (id) => roles.has(id),
        some: (fn) => [...roles.values()].some((r) => fn({ id: r.id })),
      },
      add: async () => {},
      remove: async () => {},
    },
    permissions: { has: () => isAdmin },
  };
}

// ─── utils.js tests ─────────────────────────────────────────

console.log('\nutils.js');
const utils = require('../src/utils');

test('ZAMORAK_RED is correct hex', () => {
  assert.strictEqual(utils.ZAMORAK_RED, 0x6b0e0e);
});

test('DAY_MS = 86400000', () => {
  assert.strictEqual(utils.DAY_MS, 86400000);
});

test('MONTH_MS ≈ 30.44 days', () => {
  assert.ok(Math.abs(utils.MONTH_MS - 30.44 * 86400000) < 1);
});

test('isStaff: returns true for staff role member', () => {
  // config.tickets.staffRoleIds must contain the Staff role ID
  const config = require('../src/config');
  const staffId = (config.tickets?.staffRoleIds || [])[0];
  assert.ok(staffId, 'config.tickets.staffRoleIds should be non-empty');
  const member = mockMember({ roleIds: [staffId] });
  assert.strictEqual(utils.isStaff({ member }), true);
});

test('isStaff: returns false for non-staff', () => {
  const member = mockMember({ roleIds: ['999'] });
  assert.strictEqual(utils.isStaff({ member }), false);
});

test('isStaff: returns true for admin', () => {
  const member = mockMember({ isAdmin: true });
  assert.strictEqual(utils.isStaff({ member }), true);
});

test('getPingRole: finds role by config ID', () => {
  const config = require('../src/config');
  const roleId = config.roles?.oathForsakersId;
  assert.ok(roleId, 'config.roles.oathForsakersId should be set');
  const guild = mockGuild([mockRole(roleId, 'Oath Forsakers')]);
  const role = utils.getPingRole(guild);
  assert.ok(role, 'should find the role');
  assert.strictEqual(role.id, roleId);
});

test('getPingRole: returns null when role missing', () => {
  const guild = mockGuild([]);
  const role = utils.getPingRole(guild);
  assert.strictEqual(role, null);
});

test('buildInitiateWelcome: contains user mention and key channels', () => {
  const msg = utils.buildInitiateWelcome('123456789');
  assert.ok(msg.includes('<@123456789>'), 'should mention the user');
  assert.ok(msg.includes('1558428255940378715'), 'should link #introduce-yourself');
  assert.ok(msg.includes('1558399101454786670'), 'should link #roles');
  assert.ok(msg.includes('Oath Forsaken'), 'should mention clan name');
});

// ─── store.js atomic write tests ────────────────────────────

console.log('\nstore.js (atomic writes)');
const store = require('../src/store');

test('atomicWrite: writes valid JSON', () => {
  const tmpFile = path.join('/tmp', `test-atomic-${Date.now()}.json`);
  store.atomicWrite(tmpFile, { a: 1, b: [2, 3] });
  const read = JSON.parse(fs.readFileSync(tmpFile, 'utf8'));
  assert.deepStrictEqual(read, { a: 1, b: [2, 3] });
  fs.unlinkSync(tmpFile);
});

test('atomicWrite: no tmp files left behind', () => {
  const dir = '/tmp';
  const before = fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'));
  const tmpFile = path.join(dir, `test-atomic2-${Date.now()}.json`);
  store.atomicWrite(tmpFile, { x: 1 });
  const after = fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'));
  assert.deepStrictEqual(after, before, 'no stray tmp files');
  fs.unlinkSync(tmpFile);
});

test('atomicWrite: creates parent dirs', () => {
  const tmpFile = path.join('/tmp', `nested-${Date.now()}`, 'sub', 'test.json');
  store.atomicWrite(tmpFile, { y: 2 });
  assert.ok(fs.existsSync(tmpFile));
  fs.rmSync(path.dirname(path.dirname(tmpFile)), { recursive: true });
});

console.log('\nrun async tests...');

(async () => {
  console.log('\nutils.js (async)');
  await atest('safeRoleAdd: returns false for missing role', async () => {
    const guild = mockGuild([]);
    const member = mockMember({ guild });
    const result = await utils.safeRoleAdd(member, 'nonexistent', 'test');
    assert.strictEqual(result, false);
  });

  await atest('safeRoleAdd: returns false when bot role is below target', async () => {
    const targetRole = mockRole('target1', 'High Role', 100);
    const botRole = mockRole('bot1', 'Bot Role', 5);
    const botMember = { roles: { highest: botRole } };
    const guild = mockGuild([targetRole]);
    guild.members.me = botMember;
    const member = mockMember({ guild });
    const result = await utils.safeRoleAdd(member, 'target1', 'test');
    assert.strictEqual(result, false);
  });

  await atest('safeRoleAdd: returns true on success', async () => {
    const targetRole = mockRole('target1', 'Low Role', 1);
    const botRole = mockRole('bot1', 'Bot Role', 100);
    const botMember = { roles: { highest: botRole } };
    const guild = mockGuild([targetRole]);
    guild.members.me = botMember;
    let added = null;
    const member = mockMember({ guild });
    member.roles.add = async (id) => { added = id; };
    const result = await utils.safeRoleAdd(member, 'target1', 'test');
    assert.strictEqual(result, true);
    assert.strictEqual(added, 'target1');
  });

  await atest('safeRoleRemove: returns true on success', async () => {
    const member = mockMember({});
    let removed = null;
    member.roles.remove = async (id) => { removed = id; };
    const result = await utils.safeRoleRemove(member, 'role1', 'test');
    assert.strictEqual(result, true);
    assert.strictEqual(removed, 'role1');
  });

  // ─── permissions.js (regression) ───
  console.log('\npermissions.js (regression)');
  const perms = require('../src/staff/permissions');

  await atest('everyoneCanView: channel deny wins', async () => {
    const { PermissionFlagsBits } = require('discord.js');
    const VIEW = PermissionFlagsBits.ViewChannel;
    const guildId = 'g1';
    const channel = {
      guild: { id: guildId },
      parent: null,
      permissionOverwrites: {
        cache: new Map([
          [guildId, { deny: { has: (p) => p === VIEW }, allow: { has: () => false } }],
        ]),
      },
    };
    assert.strictEqual(perms.everyoneCanView(channel), false);
  });

  await atest('everyoneCanView: channel allow wins over category deny', async () => {
    const { PermissionFlagsBits } = require('discord.js');
    const VIEW = PermissionFlagsBits.ViewChannel;
    const guildId = 'g1';
    const channel = {
      guild: { id: guildId },
      parent: {
        permissionOverwrites: {
          cache: new Map([
            [guildId, { deny: { has: (p) => p === VIEW }, allow: { has: () => false } }],
          ]),
        },
      },
      permissionOverwrites: {
        cache: new Map([
          [guildId, { deny: { has: () => false }, allow: { has: (p) => p === VIEW } }],
        ]),
      },
    };
    assert.strictEqual(perms.everyoneCanView(channel), true);
  });

  await atest('everyoneCanView: category deny inherited', async () => {
    const { PermissionFlagsBits } = require('discord.js');
    const VIEW = PermissionFlagsBits.ViewChannel;
    const guildId = 'g1';
    const channel = {
      guild: { id: guildId },
      parent: {
        permissionOverwrites: {
          cache: new Map([
            [guildId, { deny: { has: (p) => p === VIEW }, allow: { has: () => false } }],
          ]),
        },
      },
      permissionOverwrites: { cache: new Map() },
    };
    assert.strictEqual(perms.everyoneCanView(channel), false);
  });

  await atest('everyoneCanView: default visible with no overwrites', async () => {
    const channel = {
      guild: { id: 'g1' },
      parent: null,
      permissionOverwrites: { cache: new Map() },
    };
    assert.strictEqual(perms.everyoneCanView(channel), true);
  });


  // ─── New feature tests (round 2) ───
  console.log('\nnew features');

  await atest('safeFetch: returns value on success', async () => {
    const result = await utils.safeFetch(Promise.resolve('hello'), 'test');
    assert.strictEqual(result, 'hello');
  });

  await atest('safeFetch: returns null silently on 404', async () => {
    const err = new Error('Unknown Message');
    err.code = 10008;
    const result = await utils.safeFetch(Promise.reject(err), 'test');
    assert.strictEqual(result, null);
  });

  await atest('safeFetch: returns null but logs on real error', async () => {
    const err = new Error('Rate limited');
    err.code = 0;
    const result = await utils.safeFetch(Promise.reject(err), 'test-label');
    assert.strictEqual(result, null);
  });

  test('buildGuestWelcome: greets the user (no role mention) and channel links', () => {
    const msg = utils.buildGuestWelcome('777');
    assert.ok(msg.startsWith('Welcome, <@777>'), 'should greet the user, not the Guest role');
    assert.ok(!msg.includes('<@&'), 'should not mention any role');
    assert.ok(msg.includes('<@777>'), 'should mention user');
    assert.ok(msg.includes("The door's open"), 'should have tagline');
    assert.ok(msg.includes('Become a Member'), 'should have member CTA');
  });

  // ─── Staff Controls panel ───
  const staffControls = require('../src/staff/staff-controls');

  test('staff-controls: registers no slash commands (setup command retired)', () => {
    // /setup-staff-controls was retired in the Dec 10, 2026 command
    // cleanup - the Owner Controls Repost panels button refreshes it.
    assert.strictEqual(staffControls.commands.length, 0);
  });

  test('staff-controls: embed carries the title and a line per button', () => {
    const embed = staffControls.buildEmbed().toJSON();
    assert.strictEqual(embed.title, staffControls.TEXT.title);
    for (const label of ['Reload Bounties', 'Link An RSN', 'Calendar Sync', 'Notes']) {
      assert.ok(embed.description.includes(label), `embed mentions ${label}`);
    }
    // The Dec 11, 2026 dumb-message audit cut the Calendar sync line
    // as self-explanatory; the owner's later Dec 11, 2026 order - no
    // staff panel option without a description - superseded that
    // cut, so the line is back. The intro line stays cut.
    assert.ok(embed.description.includes('Calendar Sync - Re-reads the clan Google Calendar'), 'calendar line restored (description order, Dec 11, 2026)');
    assert.ok(!embed.description.includes('Only you can see'), 'intro line cut (audit, Dec 11, 2026)');
  });

  test('staff-controls: nine buttons in two rows (pool sync, Link an RSN, the RSN Lookup link button restored Dec 27, 2026, calendar sync, notes, then comp roster + force unlink added Dec 14, 2026 when their slash commands were removed, Member 360, and Find a transcript added Dec 21, 2026 with BOT-6); the owner jobs moved out, modmail has its own channel, bounty posting moved to Owner Controls Dec 11, 2026, calendar sync moved here the same day, the notes button tool added the same day (Staff Controls only)', () => {
    // Dec 27, 2026, the hub cards pass: three rows of three, one row
    // per card group (Members, RSNs, Syncs); the same nine ids.
    const rows = staffControls.buildButtons().map((r) => r.toJSON());
    assert.strictEqual(rows.length, 3);
    const ids = rows.flatMap((r) => r.components.map((c) => c.custom_id));
    assert.deepStrictEqual(ids, ['m360:open', 'sctl:notes', 'sctl:transcripts', undefined, 'stafflink:open', 'sctl:forceunlink', 'sctl:pool', 'sctl:calendar', 'sctl:comproster']);
    const lookup = rows[1].components[0];
    assert.strictEqual(lookup.label, 'RSN Lookup');
    assert.strictEqual(lookup.style, 5, 'the RSN Lookup entry is a link button');
    assert.ok(lookup.url.includes('/channels/'), 'the link button jumps to a channel');
  });

  await atest('staff-controls: resolveThread returns the stored thread', async () => {
    const thread = { id: 'stored-thread-1' };
    const guild = { channels: { cache: { get: (id) => (id === thread.id ? thread : undefined) } } };
    assert.strictEqual(await staffControls.resolveThread(guild, { threadId: thread.id }), thread);
    assert.strictEqual(await staffControls.resolveThread(guild, { threadId: null }, {}), null);
  });

  await atest('staff-controls: non-staff tap is refused ephemerally', async () => {
    let captured = null;
    const interaction = {
      customId: 'sctl:status',
      member: { roles: { cache: [] }, permissions: { has: () => false } },
      reply: async (p) => { captured = p; },
    };
    await staffControls.handleStaffControlsButton(interaction);
    assert.ok(captured && captured.ephemeral === true);
    assert.strictEqual(captured.content, staffControls.TEXT.staffOnly);
  });

  test('staff-controls: commands.js exports buildBotStatusEmbed; recruit exports buildApplyStatsEmbed', () => {
    assert.strictEqual(typeof require('../src/commands').buildBotStatusEmbed, 'function');
    assert.strictEqual(typeof require('../src/applications/recruit').buildApplyStatsEmbed, 'function');
  });

  test('staff-controls: apply stats embed is null when there are no decisions', () => {
    const { buildApplyStatsEmbed } = require('../src/applications/recruit');
    assert.strictEqual(buildApplyStatsEmbed('no-such-guild', 30), null);
  });

  // ─── Summary ───
  console.log(`\n${'='.repeat(50)}`);
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failures.length > 0) {
    console.log('\nFailures:');
    failures.forEach((f) => console.log(`  - ${f.name}: ${f.error}`));
    process.exit(1);
  }
  console.log('All tests passed!');
})();
