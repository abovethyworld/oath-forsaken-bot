// Tests for the Staff/Owner controls split (src/staff/owner-controls.js,
// src/staff/staff-controls.js, the webctl and stafflink flows, isOwner).
// Run with: node test/owner-controls-tests.js
// Stubs only: no Discord, no WOM, no writes to data/ beyond a backed-up,
// restored role-watch.json fixture.
const assert = require('node:assert');
// Surface 8 (new card style): a reply payload carries one container;
// its type-10 parts are the texts, its type-1 parts the rows.
function contJson(p) { return p.components[0].toJSON(); }
function contText(p) { return contJson(p).components.filter((c) => c.type === 10).map((c) => c.content).join('\n'); }
function contMenu(p) { return contJson(p).components.filter((c) => c.type === 1)[0].components[0]; }

const fs = require('node:fs');
const path = require('node:path');
const { Collection } = require('discord.js');
const config = require('../src/config');

// ---- Stubs that must be in place before the modules load ------------
const writes = [];
const storePath = require.resolve('../src/store');
const realStore = require('../src/store');
let membershipFixture = {};
const standingWrites = [];
require.cache[storePath].exports = {
  ...realStore,
  atomicWrite: (f, data) => { writes.push([f, JSON.parse(JSON.stringify(data))]); },
  getMembership: () => membershipFixture,
  setMembershipStanding: (...a) => { standingWrites.push(['set', ...a]); },
  clearMembershipStanding: (...a) => { standingWrites.push(['clear', ...a]); },
  setHealthClient: () => {},
};
const womPath = require.resolve('../src/cards/wom');
const realWom = require('../src/cards/wom');
require.cache[womPath].exports = {
  ...realWom,
  getStats: async (name) => ({ displayName: String(name).replace(/\b\w/g, (c) => c.toUpperCase()), username: String(name).toLowerCase() }),
};
// The link write path: rsn-links.linkRsnQuiet is a spy, set before staff-link loads.
const rsnLinks = require('../src/rsn-links');
const linkCalls = [];
rsnLinks.linkRsnQuiet = (id, rsn) => { linkCalls.push([id, rsn]); return true; };

const { isOwner, isStaff } = require('../src/utils');
const ownerControls = require('../src/staff/owner-controls');
// The panels render as cards now (Dec 19, 2026); these tests read
// the panels' words, so pin the card fetch off and let the panels
// use their embed fallback, whose text is what is asserted here.
// The card payloads themselves are pinned in staff-cards-tests.js.
require('../src/cards/showoff').fetchCard = async () => null;
const staffControls = require('../src/staff/staff-controls');
const staffLink = require('../src/staff/staff-link');
const websiteControls = require('../src/staff/website-controls');
const roleSync = require('../src/ranks/role-sync-panel');
const { routeButton } = require('../src/buttons');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => {
  try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.stack || e.message}`); }
});

// ---- Fakes ------------------------------------------------------------
const OWNER = config.roles.owner;
const STAFF_ONLY = config.roles.staff.find((r) => r !== OWNER); // an Inquisitor-style staff role
const NOBODY = '990000000000000001';
const memberOf = (roleIds, admin = false) => ({
  roles: { cache: new Collection(roleIds.map((r) => [r, { id: r }])) },
  permissions: { has: () => admin },
});
const ixOf = (customId, roleIds, extra = {}) => {
  const log = { replies: [], defers: 0, edits: [], modals: [] };
  const joinsLeaves = { send: async (p) => { log.sent = p; } };
  return {
    log,
    customId,
    guildId: 'G1',
    member: memberOf(roleIds, extra.admin),
    user: { id: 'U1', tag: 'tester' },
    client: {},
    guild: extra.guild || {
      id: 'G1',
      channels: { cache: { get: (id) => (id === config.channels.joinsLeaves ? joinsLeaves : undefined) } },
    },
    values: extra.values,
    fields: extra.fields,
    reply: async (p) => { log.replies.push(p); },
    deferReply: async () => { log.defers++; },
    editReply: async (p) => { log.edits.push(p); },
    showModal: async (m) => { log.modals.push(m); },
  };
};
const owner = (id, extra) => ixOf(id, [OWNER], extra);
const staff = (id, extra) => ixOf(id, [STAFF_ONLY], extra);
const nobody = (id, extra) => ixOf(id, [NOBODY], extra);

// Job spies, patched onto the real modules (handlers require lazily).
const calls = {};
const spy = (name, fn) => (...a) => { calls[name] = (calls[name] || 0) + 1; return fn(...a); };
const seniority = require('../src/ranks/seniority');
const permissions = require('../src/staff/permissions');
const recruit = require('../src/applications/recruit');
const commandsMod = require('../src/commands');
const cc = require('../src/cc-checklist');
const bountySync = require('../src/community/bounty-sync');
const eventCalendar = require('../src/community/event-calendar');
const { EmbedBuilder } = require('discord.js');
seniority.syncSeniority = spy('seniority', async () => []);
permissions.syncDrift = spy('perms', async () => []);
recruit.buildApplyStatsPayload = spy('applystats', () => ({ flags: 32768, embeds: [], components: [] }));
commandsMod.buildBotStatusPayload = spy('status', async () => ({ flags: 32768, embeds: [], components: [] }));
cc.refreshChecklist = spy('cc', async () => true);
const realStaffRefresh = staffControls.refresh;
staffControls.refresh = spy('staffrefresh', async () => true);
const bountyMod = require('../src/community/bounty');
const bountyPostArgs = [];
bountyMod.postBountyContract = (ix, params) => { bountyPostArgs.push(params); return Promise.resolve(); };
bountySync.syncBountyPool = spy('pool', async () => ({ ok: true, count: 3 }));
eventCalendar.syncCalendar = spy('calendar', async () => {});
const reset = () => { for (const k of Object.keys(calls)) delete calls[k]; };

// A fake guild the owner panel can post into: the Owner-Notes channel,
// whose threads manager creates the "Owner Controls" thread on demand.
const fakeGuild = () => {
  const made = [];
  const thread = {
    id: 'T1',
    name: 'Owner Controls',
    archived: false,
    isThread: () => true,
    setArchived: async () => {},
    messages: { fetch: async () => { throw Object.assign(new Error('Unknown Message'), { code: 10008 }); } },
    send: async (payload) => { made.push(payload); return { id: 'MSG1' }; },
  };
  const channel = {
    id: config.ownerControls.parentChannelId,
    threads: {
      fetchActive: async () => ({ threads: new Map() }),
      fetchArchived: async () => ({ threads: new Map() }),
      create: async () => thread,
    },
  };
  const guild = {
    id: 'G1',
    channels: {
      cache: { get: (id) => (id === channel.id ? channel : id === thread.id ? thread : undefined) },
      fetch: async () => null,
    },
  };
  return { guild, made };
};

const OWNER_JOBS = [
  ['seniority', 'octl:seniority', 'seniority'],
  ['bot status', 'octl:status', 'status'],
  ['check permissions', 'octl:perms', 'perms'],
  ['apply stats', 'octl:applystats', 'applystats'],
  ['repost panels', 'octl:panels', 'cc'],
];

// 4. isOwner ----------------------------------------------------------
test('isOwner: the owner role holder passes (member or interaction)', () => {
  assert.strictEqual(isOwner(memberOf([OWNER])), true);
  assert.strictEqual(isOwner({ member: memberOf([OWNER]) }), true);
});
test('isOwner: Administrator WITHOUT the owner role does not pass (isStaff does)', () => {
  const admin = memberOf([NOBODY], true);
  assert.strictEqual(isOwner(admin), false);
  assert.strictEqual(isStaff(admin), true);
});
test('isOwner: a staff role without the owner role does not pass', () => {
  assert.strictEqual(isOwner(memberOf([STAFF_ONLY])), false);
});

// 1. Owner taps run each job -----------------------------------------
for (const [label, customId, spyName] of OWNER_JOBS) {
  test(`owner tap runs ${label}`, async () => {
    reset();
    const { guild } = fakeGuild();
    const ix = owner(customId, { guild });
    await routeButton(ix);
    assert.ok(calls[spyName] >= 1, `${spyName} job spy was called`);
    assert.ok(!ix.log.replies.some((r) => r.content === 'Owner only.'));
  });
}

// 2. Staff tap refused, job not called ------------------------------
for (const [label, customId, spyName] of OWNER_JOBS) {
  test(`staff tap on ${label} is refused with Owner only. and nothing runs`, async () => {
    reset();
    const ix = staff(customId);
    await routeButton(ix);
    assert.deepStrictEqual(ix.log.replies, [{ content: 'Owner only.', ephemeral: true }]);
    assert.strictEqual(ix.log.defers, 0, 'refused before any deferReply');
    assert.deepStrictEqual(calls, {}, 'no job spy ran');
    assert.ok(!calls[spyName]);
  });
}
test('an Administrator without the owner role is refused on every owner button', async () => {
  for (const [, customId] of OWNER_JOBS) {
    reset();
    const ix = ixOf(customId, [NOBODY], { admin: true });
    await routeButton(ix);
    assert.deepStrictEqual(ix.log.replies, [{ content: 'Owner only.', ephemeral: true }]);
    assert.deepStrictEqual(calls, {});
  }
});

// 3. Removed commands: absent from registration and dispatch ----------
test('the covered slash commands are absent from the registration list and dispatch', async () => {
  const { commands, handleCommand } = commandsMod;
  const names = commands.map((c) => c.data.name);
  for (const gone of ['sync-seniority', 'bot-status', 'check-permissions', 'apply-stats', 'link-rsn-panel', 'website-controls-panel', 'setup-role-sync']) {
    assert.ok(!names.includes(gone), `${gone} must not be registered`);
    let ran = false;
    // dispatch: an unregistered name falls through without running anything
    await handleCommand({ commandName: gone, reply: async () => { ran = true; }, deferReply: async () => { ran = true; } });
    assert.ok(!ran, `${gone} must not dispatch`);
  }
  // what the bot sends to Discord is exactly these toJSON payloads
  const sent = commands.map((c) => c.data.toJSON());
  assert.ok(!sent.some((c) => c.name === 'bounty'), '/bounty removed Dec 10, 2026; contract posting lives on Owner Controls (moved there Dec 11, 2026)');
  // The Dec 10, 2026 command cleanup: the ten /setup-* commands are
  // gone (three panels repost from Owner Controls, seven moved into
  // /setup), /calendar-sync became a Calendar sync button (Owner
  // Controls that day; moved to Staff Controls Dec 11, 2026),
  // /poll-close the Close poll button, and /strikes +
  // /clear-strikes merged into /modrecord (itself removed with the
  // strike system Dec 11, 2026, along with /warn).
  for (const gone of ['setup-applications', 'setup-cc-checklist', 'setup-owner-controls', 'setup-ranks',
    'setup-roles', 'setup-rules', 'setup-staff-controls', 'setup-strikes', 'setup-team-panel',
    'setup-tickets', 'calendar-sync', 'poll-close', 'strikes', 'clear-strikes', 'connect', 'lore',
    'warn', 'modrecord']) {
    assert.ok(!names.includes(gone), `${gone} retired in the command cleanup`);
  }
  // The Dec 14, 2026 restructure removed these four too - each lives
  // on a button now (Owner Controls Seniority hold + Panel text,
  // Staff Controls Force unlink, Repost panels for /setup).
  for (const gone of ['seniority-hold', 'force-unlink', 'panel-text', 'setup']) {
    assert.ok(!names.includes(gone), `${gone} moved to a button in the Dec 14, 2026 restructure`);
  }
  // reset-application retired Dec 9, 2026 (owner ruling: applications
  // self-manage, the command must never be needed again).
  assert.ok(!names.includes('reset-application'), 'reset-application is retired');
  // Exactly fourteen commands remain (/pb retired Dec 16, 2026;
  // /note returned Dec 19, 2026 at the owner's order; /character
  // returned Dec 21, 2026 on the Dec 19, 2026 ruling).
  assert.deepStrictEqual([...names].sort(),
    ['activity', 'character', 'clog', 'comp', 'compare', 'dry', 'gains', 'help', 'kc', 'leaderboard', 'note', 'profile', 'skills', 'total']);
});
test('removed slash run functions are gone from source; guide names no removed command', () => {
  const rd = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
  assert.ok(!/syncCommand|sync-seniority/.test(rd('ranks/seniority.js')));
  assert.ok(!/checkCommand|check-permissions/.test(rd('staff/permissions.js')));
  assert.ok(!/applyStatsCommand|apply-stats'/.test(rd('applications/recruit.js')));
  assert.ok(!/async function botStatus|bot-status/.test(rd('commands.js')));
  assert.ok(!/poolSyncCommand|pool-sync/.test(rd('community/bounty.js')));
  const guide = rd('guide/guide.js');
  for (const gone of ['sync-seniority', 'apply-stats', 'check-permissions', 'link-rsn-panel', 'website-controls-panel', 'bot-status', 'setup-role-sync',
    'setup-applications', 'setup-cc-checklist', 'setup-owner-controls', 'setup-ranks', 'setup-roles',
    'setup-rules', 'setup-staff-controls', 'setup-strikes', 'setup-team-panel', 'setup-tickets',
    'calendar-sync', 'poll-close', 'strikes', 'clear-strikes', 'connect', 'lore', 'poll', 'bounty',
    'warn', 'modrecord']) {
    assert.ok(!guide.includes(`'${gone}'`), `guide.js still names ${gone}`);
  }
});

// 5. Bounty pool sync stays staff-gated ---------------------------------
test('staff tap on Bounty pool sync runs it', async () => {
  reset();
  const ix = staff('sctl:pool');
  await routeButton(ix);
  assert.strictEqual(calls.pool, 1);
  assert.strictEqual(ix.log.edits[0], staffControls.TEXT.poolDone);
});
test('a non-staff tap on Bounty pool sync is still refused as today', async () => {
  reset();
  const ix = nobody('sctl:pool');
  await routeButton(ix);
  assert.deepStrictEqual(ix.log.replies, [{ content: staffControls.TEXT.staffOnly, ephemeral: true }]);
  assert.deepStrictEqual(calls, {});
});
test('an owner (who is also on the staff list) can still run the pool sync', async () => {
  reset();
  await routeButton(owner('sctl:pool'));
  assert.strictEqual(calls.pool, 1);
});

// 6. Calendar sync lives on Staff Controls (moved Dec 11, 2026) -------
test('staff tap on Calendar sync runs it under the staff gate', async () => {
  reset();
  const ix = staff('sctl:calendar');
  await routeButton(ix);
  assert.strictEqual(calls.calendar, 1);
  assert.strictEqual(ix.log.edits[0], staffControls.TEXT.calendarDone);
});
test('a non-staff tap on Calendar sync is refused and nothing runs', async () => {
  reset();
  const ix = nobody('sctl:calendar');
  await routeButton(ix);
  assert.deepStrictEqual(ix.log.replies, [{ content: staffControls.TEXT.staffOnly, ephemeral: true }]);
  assert.deepStrictEqual(calls, {});
});
test('staff tap on Notes opens the notes person picker (Dec 19, 2026: no typing modal)', async () => {
  reset();
  const ix = staff('sctl:notes');
  await routeButton(ix);
  assert.strictEqual(ix.log.modals.length, 0);
  assert.strictEqual(ix.log.replies.length, 1);
  const menu = contMenu(ix.log.replies[0]);
  assert.strictEqual(menu.custom_id, 'note:pickmember');
});
test('a non-staff tap on Notes is refused and no modal opens', async () => {
  reset();
  const ix = nobody('sctl:notes');
  await routeButton(ix);
  assert.deepStrictEqual(ix.log.replies, [{ content: staffControls.TEXT.staffOnly, ephemeral: true }]);
  assert.strictEqual(ix.log.modals.length, 0);
});
test('the Owner Controls calendar button is gone: an owner tap on octl:calendar runs nothing', async () => {
  reset();
  const ix = owner('octl:calendar');
  await routeButton(ix);
  assert.deepStrictEqual(calls, {}, 'no job spy ran');
  assert.deepStrictEqual(ix.log.replies, []);
  assert.strictEqual(ix.log.defers, 0);
});

// Bounty: post a contract (the old /bounty flow; on Owner Controls
// since Dec 11, 2026 - it sat on Staff Controls for a day) -------------
const modalIx = (roleIds, values) => ixOf('octl:bounty', roleIds, {
  fields: { getTextInputValue: (id) => values[id] || '' },
});
test('owner tap on Bounty opens the modal; nothing posts yet', async () => {
  reset(); bountyPostArgs.length = 0;
  const ix = owner('octl:bounty');
  await routeButton(ix);
  assert.strictEqual(ix.log.modals.length, 1);
  assert.strictEqual(ix.log.modals[0].toJSON().custom_id, 'octl:bounty');
  assert.strictEqual(bountyPostArgs.length, 0);
});
test('a staff tap on Bounty is refused with Owner only., no modal', async () => {
  reset();
  const ix = staff('octl:bounty');
  await routeButton(ix);
  assert.deepStrictEqual(ix.log.replies, [{ content: 'Owner only.', ephemeral: true }]);
  assert.strictEqual(ix.log.modals.length, 0);
});
test('an Administrator without the owner role is refused on Bounty, no modal', async () => {
  reset();
  const ix = ixOf('octl:bounty', [NOBODY], { admin: true });
  await routeButton(ix);
  assert.deepStrictEqual(ix.log.replies, [{ content: 'Owner only.', ephemeral: true }]);
  assert.strictEqual(ix.log.modals.length, 0);
});
test('bounty modal submit runs postBountyContract with the parsed inputs', async () => {
  bountyPostArgs.length = 0;
  const ix = modalIx([OWNER], { contract: 'next:PvM', days: '7', proof_type: 'KC', proof_target: 'Zulrah', proof_amount: '25' });
  await ownerControls.handleOwnerControlsModal(ix);
  assert.deepStrictEqual(bountyPostArgs, [{ query: 'next:PvM', daysOverride: 7, proofType: 'kc', proofTarget: 'Zulrah', proofAmount: 25 }]);
});
test('bounty modal submit with a bad days value errors and posts nothing', async () => {
  bountyPostArgs.length = 0;
  const ix = modalIx([OWNER], { contract: 'next:PvM', days: 'soon' });
  await ownerControls.handleOwnerControlsModal(ix);
  assert.deepStrictEqual(ix.log.replies, [{ content: ownerControls.TEXT.bountyBadDays, ephemeral: true }]);
  assert.strictEqual(bountyPostArgs.length, 0);
});
test('bounty modal submit with a bad proof type errors and posts nothing', async () => {
  bountyPostArgs.length = 0;
  const ix = modalIx([OWNER], { contract: 'next:PvM', proof_type: 'luck' });
  await ownerControls.handleOwnerControlsModal(ix);
  assert.strictEqual(ix.log.replies.length, 1);
  assert.ok(ix.log.replies[0].content.includes('not one of'));
  assert.strictEqual(bountyPostArgs.length, 0);
});
test('a staff bounty modal submit is refused Owner only. and posts nothing', async () => {
  bountyPostArgs.length = 0;
  const ix = modalIx([STAFF_ONLY], { contract: 'next:PvM' });
  await ownerControls.handleOwnerControlsModal(ix);
  assert.deepStrictEqual(ix.log.replies, [{ content: 'Owner only.', ephemeral: true }]);
  assert.strictEqual(bountyPostArgs.length, 0);
});
test('Staff Controls no longer carries the bounty posting door', () => {
  assert.strictEqual(staffControls.handleStaffControlsModal, undefined);
  assert.strictEqual(staffControls.buildBountyModal, undefined);
  const ids = staffControls.buildButtons().flatMap((r) => r.toJSON().components.map((c) => c.custom_id));
  assert.ok(!ids.includes('sctl:bounty'), 'sctl:bounty is gone from Staff Controls');
});

// Panel copy ------------------------------------------------------------
test('Staff Controls panel: exact copy, buttons and styles', () => {
  const embed = staffControls.buildEmbed().toJSON();
  assert.strictEqual(embed.title, '⛧ Staff Controls ⛧');
  // Dec 27, 2026, the hub cards pass: the same nine lines, word for
  // word, in the card's group order (Members, RSNs, Syncs).
  assert.strictEqual(embed.description, [
    'Member 360 - One private card with everything on a member: standing, RSNs, rank, notes, modmails, status and activity.',
    '',
    'Notes - Add or read staff notes on a member.',
    '',
    'Find A Transcript - Look up a member\'s past Contact Staff conversations and read one here.',
    '',
    'RSN Lookup - Opens the lookup thread: type a name or an RSN there and the bot answers whose it is.',
    '',
    "Link An RSN - Links a RuneScape name to a member's Discord. Their active RSN stays the same.",
    '',
    'Force Unlink - Clears an RSN link for a member.',
    '',
    'Reload Bounties - Pulls the latest contracts from the bounty sheet. Run it after you edit the sheet.',
    '',
    'Calendar Sync - Re-reads the clan Google Calendar and refreshes the Event Calendar post.',
    '',
    'Comp Roster - Rebuilds the competition roster and sends the current files.',
  ].join('\n'));
  assert.strictEqual(embed.footer, undefined);
  const rows = staffControls.buildButtons().map((r) => r.toJSON());
  assert.strictEqual(rows.length, 3);
  // The owner's colour ruling (Dec 27, 2026): all grey, red only on
  // Force unlink; the lookup stays a link.
  assert.deepStrictEqual(rows.map((r) => r.components.map((c) => [c.custom_id, c.label, c.style])), [
    [['m360:open', 'Member 360', 2], ['sctl:notes', 'Notes', 2], ['sctl:transcripts', 'Find A Transcript', 2]],
    [[undefined, 'RSN Lookup', 5], ['stafflink:open', 'Link An RSN', 2], ['sctl:forceunlink', 'Force Unlink', 4]],
    [['sctl:pool', 'Reload Bounties', 2], ['sctl:calendar', 'Calendar Sync', 2], ['sctl:comproster', 'Comp Roster', 2]],
  ]);
  assert.ok(rows[1].components[0].url.includes('/channels/'), 'the RSN Lookup button is a channel jump link');
});
test('Owner Controls panel: exact copy, buttons and styles', () => {
  const embed = ownerControls.buildEmbed().toJSON();
  assert.strictEqual(embed.title, '⛧ Owner Controls ⛧');
  assert.strictEqual(embed.description, [
    'One-tap owner jobs. Every reply is private.',
    '',
    "**Set Standing** — Set a member's standing by hand: member, guest, Friend of the Clan, or removed.",
    '',
    '**Sync Seniority** — Assign clan rank roles from join dates.',
    '',
    "**Seniority Hold** — Puts a hold on a member's seniority rank, or releases it.",
    '',
    '**Quiet Roster** — Every Friend, Guest, and Member by how quiet they have been.',
    '',
    '**Bot Status** — Jobs, services, and data files at a glance.',
    '',
    "**Check Permissions** — Find channels new members can see but shouldn't.",
    '',
    '**Apply Stats** — Application decisions from the last 30 days.',
    '',
    '**Bounty** — Post and run clan bounties.',
    '',
    '**Panel Text** — Change the wording on a panel or a guide page.',
    '',
    '**Repost Panels** — Refresh the CC Rank Checklist, Staff Controls, this panel, Applications, and Tickets, and check the Roles, Rules, and Ranks panels are in place.',
  ].join('\n'));
  assert.strictEqual(embed.footer, undefined);
  // Dec 27, 2026, the hub cards pass: one row per card group, the
  // same ten ids; all grey under the owner's colour ruling.
  const rows = ownerControls.buildButtons().map((r) => r.toJSON());
  assert.deepStrictEqual(rows.map((r) => r.components.map((c) => [c.custom_id, c.label, c.style])), [
    [['webctl:open', 'Set Standing', 2], ['octl:seniority', 'Sync Seniority', 2], ['octl:hold', 'Seniority Hold', 2], ['octl:quiet', 'Quiet Roster', 2]],
    [['octl:status', 'Bot Status', 2], ['octl:perms', 'Check Permissions', 2], ['octl:applystats', 'Apply Stats', 2]],
    [['octl:bounty', 'Bounty', 2], ['octl:paneltext', 'Panel Text', 2], ['octl:panels', 'Repost Panels', 2]],
  ]);
});
test('config: both panels are threaded under their verified parent channels', () => {
  assert.strictEqual(config.ownerControls.parentChannelId, '1558458301627506788');
  assert.strictEqual(config.ownerControls.channelId, undefined);
  assert.strictEqual(config.staffControls.parentChannelId, '1573498380510826567');
  assert.strictEqual(config.staffControls.threadId, undefined);
});

// 10. Repost panels order ------------------------------------------------
test('Repost panels refreshes CC Rank Checklist, Staff Controls, Owner Controls, Applications, Tickets, in order, and verifies Roles/Rules/Ranks in place', async () => {
  reset();
  const order = [];
  const ccBefore = cc.refreshChecklist; const scBefore = staffControls.refresh;
  const recruit = require('../src/applications/recruit'); const tickets = require('../src/conversations/tickets');
  const appBefore = recruit.repostApplicationPanel; const tickBefore = tickets.repostTicketPanel;
  cc.refreshChecklist = async () => { order.push('cc'); return true; };
  staffControls.refresh = async () => { order.push('staff'); return true; };
  recruit.repostApplicationPanel = async () => { order.push('applications'); return true; };
  tickets.repostTicketPanel = async () => { order.push('tickets'); return true; };
  try {
    const { guild } = fakeGuild();
    const ix = owner('octl:panels', { guild });
    await routeButton(ix);
    assert.deepStrictEqual(order, ['cc', 'staff', 'applications', 'tickets']);
    // The fake guild has no Roles/Rules/Ranks home channels, so the
    // verify-in-place jobs report FAILED (Dec 14, 2026: those panels
    // are hand-built and never reposted by the bot; a missing one is
    // a real problem staff should check).
    assert.strictEqual(ix.log.edits[0], [
      'Panel reposts:',
      '• CC Rank Checklist: refreshed',
      '• Staff Controls: refreshed',
      '• Owner Controls: refreshed',
      '• Applications: refreshed',
      '• Tickets: refreshed',
      '• Roles: FAILED, check the bot log',
      '• Rules: FAILED, check the bot log',
      '• Ranks: FAILED, check the bot log',
    ].join('\n'));
  } finally {
    cc.refreshChecklist = ccBefore; staffControls.refresh = scBefore;
    recruit.repostApplicationPanel = appBefore; tickets.repostTicketPanel = tickBefore;
  }
});
test('Repost panels reports a failed refresh by name', async () => {
  const ccBefore = cc.refreshChecklist;
  cc.refreshChecklist = async () => false;
  try {
    const { guild } = fakeGuild();
    const ix = owner('octl:panels', { guild });
    await routeButton(ix);
    assert.ok(ix.log.edits[0].includes('• CC Rank Checklist: FAILED, check the bot log'));
  } finally { cc.refreshChecklist = ccBefore; }
});

// Owner panel home: posts its standing message in the Owner-Notes thread --
test('Owner Controls refresh creates its thread under Owner-Notes and posts there', async () => {
  const { guild, made } = fakeGuild();
  const res = await ownerControls.refreshDetailed(guild);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.created, true);
  assert.strictEqual(made.length, 1);
  // The new card style (Dec 24, 2026): no embeds; one container
  // carrying the panel's words as text (the card fetch is stubbed
  // off in this file) over the button rows.
  assert.strictEqual(made[0].embeds, undefined);
  assert.strictEqual(made[0].flags, require('discord.js').MessageFlags.IsComponentsV2);
  const ocContainer = made[0].components[0].toJSON();
  assert.ok(ocContainer.components[0].content.includes('⛧ Owner Controls ⛧'));
  const last = writes.filter(([f]) => f.endsWith('owner-controls-panel.json')).pop();
  assert.deepStrictEqual(last[1], { threadId: 'T1', messageId: 'MSG1', channelId: 'T1' });
});
test('Staff Controls refresh creates its thread under Bot-Commands-Staff and posts there', async () => {
  const made = [];
  const thread = {
    id: 'ST1',
    name: 'Staff Controls',
    archived: false,
    isThread: () => true,
    setArchived: async () => {},
    messages: { fetch: async () => { throw Object.assign(new Error('Unknown Message'), { code: 10008 }); } },
    send: async (payload) => { made.push(payload); return { id: 'SMSG1' }; },
  };
  const channel = {
    id: config.staffControls.parentChannelId,
    threads: {
      fetchActive: async () => ({ threads: new Map() }),
      fetchArchived: async () => ({ threads: new Map() }),
      create: async () => thread,
    },
  };
  const guild = {
    id: 'G1',
    channels: {
      cache: { get: (id) => (id === channel.id ? channel : id === thread.id ? thread : undefined) },
      fetch: async () => null,
    },
  };
  const ok = await realStaffRefresh(guild);
  assert.strictEqual(ok, true);
  assert.strictEqual(made.length, 2, 'the header lands in the new thread first, then the panel under it');
  assert.strictEqual(made[0].files[0].name, 'Staff-Controls-Header-v1.png', 'the first post is the header, from the shipped art');
  assert.strictEqual(made[1].embeds, undefined);
  assert.strictEqual(made[1].flags, require('discord.js').MessageFlags.IsComponentsV2);
  const scContainer = made[1].components[0].toJSON();
  assert.ok(scContainer.components[0].content.includes('⛧ Staff Controls ⛧'));
  const headerWrite = writes.filter(([f]) => f.endsWith('staff-controls-panel.json')).find(([, d]) => d.headerPostId);
  assert.strictEqual(headerWrite[1].headerPostId, 'SMSG1', 'the panel record carries the header id the moment it lands');
  const last = writes.filter(([f]) => f.endsWith('staff-controls-panel.json')).pop();
  assert.strictEqual(last[1].threadId, 'ST1');
  assert.strictEqual(last[1].messageId, 'SMSG1');
  assert.strictEqual(last[1].channelId, 'ST1');
});
test('the control panels register no slash commands (setup commands retired)', () => {
  // /setup-owner-controls and /setup-staff-controls were retired in
  // the Dec 10, 2026 command cleanup: Repost panels refreshes both.
  assert.deepStrictEqual(ownerControls.commands, []);
  assert.deepStrictEqual(staffControls.commands, []);
});

// 8. Sync seniority carries the Role Sync status ----------------------------
const RW_FILE = path.join(__dirname, '..', 'data', 'role-watch.json');
const withRoleWatch = async (obj, fn) => {
  const had = fs.existsSync(RW_FILE) ? fs.readFileSync(RW_FILE) : null;
  fs.mkdirSync(path.dirname(RW_FILE), { recursive: true });
  fs.writeFileSync(RW_FILE, JSON.stringify(obj));
  try { await fn(); } finally {
    if (had === null) { try { fs.unlinkSync(RW_FILE); } catch { /* none */ } } else fs.writeFileSync(RW_FILE, had);
  }
};
test('Sync seniority answer: an open flag shows its line and a working rsync:fix button', async () => {
  const U = '990000000000000777';
  membershipFixture = { [U]: { standing: 'member', at: 1, via: 'approval' } };
  const since = Math.floor(Date.now() / 1000) - 60;
  await withRoleWatch({
    version: 2, messageId: null, channelId: null, page: 0,
    open: { [`demotion:${U}`]: { action: 'demotion', userId: U, since } }, recent: [],
  }, async () => {
    reset();
    const m = { id: U, roles: { cache: new Collection() }, user: { bot: false } }; // member record, no member role
    const { guild } = fakeGuild();
    guild.members = { cache: new Map([[U, m]]), fetch: async () => m };
    const ix = owner('octl:seniority', { guild });
    await routeButton(ix);
    assert.strictEqual(calls.seniority, 1);
    assert.strictEqual(ix.log.defers, 1);
    const ans = ix.log.edits[0];
    // Surface 14: the answer stands in the new card style — the sync
    // line is the frame's first text, no content field beside the flag.
    assert.strictEqual(ans.flags, 32768);
    assert.deepStrictEqual(ans.embeds, []);
    assert.ok(!ans.content, 'no content field beside the flag');
    const container = ans.components[0].toJSON();
    const texts = container.components.filter((x) => x.type === 10).map((x) => x.content);
    assert.strictEqual(texts[0], 'Seniority ranks synced.');
    const desc = texts.join('\n');
    assert.ok(desc.includes(roleSync.TEXT.flag.demotion(1, U, since)), desc);
    const btn = container.components.find((x) => x.type === 1).components[0];
    assert.strictEqual(btn.custom_id, `rsync:fix:${U}`);
    // the Fix button routes through buttons.js to the unchanged handler: standing payload, private
    const fix = ixOf(btn.custom_id, [OWNER]);
    await routeButton(fix);
    assert.strictEqual(fix.log.replies[0].ephemeral, true);
    assert.strictEqual(fix.log.replies[0].content, `<@${U}> is recorded as a member.`);
    assert.ok(JSON.stringify(fix.log.replies[0].components).includes(`webctl:set:guest:${U}`));
  });
});
test('Sync seniority answer: with no flags the all-clear status line appears', async () => {
  membershipFixture = {};
  await withRoleWatch({ version: 2, messageId: null, channelId: null, page: 0, open: {}, recent: [] }, async () => {
    const { guild } = fakeGuild();
    guild.members = { cache: new Map(), fetch: async () => null };
    const ix = owner('octl:seniority', { guild });
    await routeButton(ix);
    const ans = ix.log.edits[0];
    assert.strictEqual(ans.flags, 32768);
    assert.deepStrictEqual(ans.embeds, []);
    const container = ans.components[0].toJSON();
    const texts = container.components.filter((x) => x.type === 10).map((x) => x.content);
    assert.ok(texts.join('\n').includes('All caught up. Roles and records match.'));
    assert.ok(!container.components.some((x) => x.type === 1), 'no Fix buttons when nothing is flagged');
  });
});

// 6. Link an RSN flow end to end ----------------------------------------------
test('Link an RSN: staff tap opens the picker; picker + modal write through linkRsnQuiet, privately', async () => {
  linkCalls.length = 0;
  const open = staff('stafflink:open');
  await routeButton(open);
  assert.strictEqual(open.log.replies[0].ephemeral, true);
  assert.strictEqual(open.log.replies[0].components[0].toJSON().components[0].custom_id, 'stafflink:member');

  const pick = staff('stafflink:member', { values: ['990000000000000555'] });
  await staffLink.handleStaffLinkSelect(pick);
  assert.strictEqual(pick.log.modals.length, 1);
  assert.strictEqual(pick.log.modals[0].toJSON().custom_id, 'stafflink:rsn:990000000000000555');

  const submit = staff('stafflink:rsn:990000000000000555', {
    fields: { getTextInputValue: () => 'fake name' },
  });
  await staffLink.handleStaffLinkModal(submit);
  assert.deepStrictEqual(linkCalls, [['990000000000000555', 'Fake Name']]);
  assert.strictEqual(submit.log.defers, 1);
  assert.ok(submit.log.edits[0].includes('Linked **Fake Name** to <@990000000000000555>'));
  assert.ok(submit.log.sent && submit.log.sent.content.startsWith('Staff link:'), 'mod-log line posted');
});
test('Link an RSN: a non-staff tap is refused and nothing is linked', async () => {
  linkCalls.length = 0;
  const open = nobody('stafflink:open');
  await routeButton(open);
  assert.strictEqual(open.log.replies[0].content, 'That button is for staff only.');
  const submit = nobody('stafflink:rsn:990000000000000555', { fields: { getTextInputValue: () => 'fake name' } });
  await staffLink.handleStaffLinkModal(submit);
  assert.deepStrictEqual(linkCalls, []);
});

// 7. Set standing flow is owner-only -----------------------------------------------
test('Set standing: owner tap on webctl:open opens the member picker (private)', async () => {
  const ix = owner('webctl:open');
  await routeButton(ix);
  assert.strictEqual(ix.log.replies[0].ephemeral, true);
  assert.strictEqual(ix.log.replies[0].components[0].toJSON().components[0].custom_id, 'webctl:member');
});
test('Set standing: owner picks a member and gets the standing buttons', async () => {
  membershipFixture = { U9: { standing: 'guest', at: 1, via: 'approval' } };
  const ix = owner('webctl:member', { values: ['U9'] });
  await websiteControls.handleWebsiteControlsSelect(ix);
  assert.strictEqual(ix.log.replies[0].content, '<@U9> is recorded as a guest.');
});
test('Set standing: a staff tap anywhere in the webctl flow is refused Owner only. and nothing is written', async () => {
  standingWrites.length = 0;
  membershipFixture = { U9: { standing: 'guest', at: 1, via: 'approval' } };
  const taps = ['webctl:open', 'webctl:set:member:U9', 'webctl:set:guest:U9', 'webctl:remove:U9', 'webctl:friend:U9'];
  for (const id of taps) {
    const ix = staff(id);
    await routeButton(ix);
    assert.deepStrictEqual(ix.log.replies, [{ content: 'Owner only.', ephemeral: true }], id);
  }
  const pick = staff('webctl:member', { values: ['U9'] });
  await websiteControls.handleWebsiteControlsSelect(pick);
  assert.deepStrictEqual(pick.log.replies, [{ content: 'Owner only.', ephemeral: true }]);
  assert.deepStrictEqual(standingWrites, []);
});
test('Set standing: an owner standing button still writes through the existing path', async () => {
  standingWrites.length = 0;
  const ix = owner('webctl:set:member:U9');
  ix.guild.channels.cache.get = () => undefined;
  await routeButton(ix);
  assert.deepStrictEqual(standingWrites, [['set', 'G1', 'U9', 'member', 'panel']]);
  assert.strictEqual(ix.log.replies[0].content, 'Standing for <@U9> is now member.');
});

// 9. Startup wiring ---------------------------------------------------------------------
test('index.js startup: the three folded panels are gone, owner-controls is refreshed', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
  for (const gone of ['panel:role-sync', 'panel:website-controls', 'panel:staff-link', 'refreshRoleSyncPanel', 'refreshWebsiteControlsPanel', 'refreshStaffLinkPanel']) {
    assert.ok(!src.includes(gone), `${gone} must be gone from index.js`);
  }
  assert.ok(src.includes("step('panel:owner-controls'"));
  assert.ok(src.includes("step('panel:staff-controls'"));
  assert.ok(src.includes("require('./staff/owner-controls')"));
});
test('buttons.js routes octl, and the folded flows keep their routes', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'buttons.js'), 'utf8');
  for (const kind of ['octl', 'rsync', 'webctl', 'stafflink', 'sctl']) assert.ok(src.includes(`kind === '${kind}'`), kind);
});
test('no source references the removed panel surfaces', () => {
  const dir = path.join(__dirname, '..', 'src');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const gone of ['refreshRoleSyncPanel', 'refreshWebsiteControlsPanel', 'refreshStaffLinkPanel', 'setup-role-sync', 'website-controls-panel', 'link-rsn-panel']) {
      assert.ok(!src.includes(gone), `${f} still mentions ${gone}`);
    }
  }
  assert.strictEqual(roleSync.refresh, undefined);
  assert.strictEqual(websiteControls.refreshWebsiteControlsPanel, undefined);
  assert.strictEqual(staffLink.refreshStaffLinkPanel, undefined);
});

(async () => {
  for (const t of queue) await t();
  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
