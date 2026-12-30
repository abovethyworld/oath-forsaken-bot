// Tests for the team finder (src/teams.js).
// Run with: node test/teams-tests.js
// Pure logic + light mocks. No Discord connection needed.

const assert = require('node:assert');
const {
  ACTIVITIES,
  REGIONS,
  toaModeForLevel,
  parseCoxScale,
  parseSizeInput,
  parseRaidLevel,
  validateWorld,
  rolesFor,
  roleModeFor,
  nmSizeAndPing,
  memberCount,
  isTeamFull,
  applyJoin,
  applyLeave,
  applyRoleClaim,
  buildTeamFromData,
  buildTeamBoardBody,
  creationStepsFor,
  activityRoleId,
  buildTeamEmbed,
  buildListingComponents,
  teamPanelPayload,
  settingsPanelPayload,
  rsnSwitchPayload,
  boardApplies,
  boardSkillForTeam,
  clogPageForActivity,
  shouldSweepTeam,
  shouldAutoClose,
  SPECS,
  specsForActivity,
  loadSpecs,
  getOwnedSpecs,
  toggleOwnedSpec,
  getShownSpecs,
  toggleShownSpec,
  kcColumnsForTeam,
  sizeOptionsFor,
  getBadge,
  getManualBadge,
  setManualBadge,
  getStatedBadge,
  setStatedBadge,
  mutateTeams,
  hasTeamStanding,
  openTeamOf,
  listingPayload,
} = require('../src/teams');
const { normalizeRsnEntry, getRsnEntry, addRsn, setActiveRsn } = require('../src/rsn-links');
const { combatLevel, parseStats, cacheLookup, CACHE_MS } = require('../src/cards/wom');
const { parseClogPage, parseClogTotal, clogCacheKey } = require('../src/cards/runeprofile');
const { progressBar, prettyMetric } = require('../src/cards/showoff');
const { shortDisplayName, bossIconKey } = require('../src/cards/party-board');
const { ZAMORAK_RED } = require('../src/utils');
const config = require('../src/config');

let passed = 0;
let failed = 0;
const failures = [];

// Tests may be async: chain them so each settles before the next runs
// and before the summary prints (plain sync tests resolve immediately).
let testChain = Promise.resolve();
function test(name, fn) {
  testChain = testChain.then(async () => {
    try {
      await fn();
      passed++;
      console.log(`  ✓ ${name}`);
    } catch (e) {
      failed++;
      failures.push({ name, error: e.message });
      console.log(`  ✗ ${name}: ${e.message}`);
    }
  });
}

// ─── Activity registry ──────────────────────────────────────────

test('all 21 activities defined with name, category, and ping role', () => {
  const keys = Object.keys(ACTIVITIES);
  assert.strictEqual(keys.length, 21, `expected 21 activities, got ${keys.length}`);
  for (const [key, a] of Object.entries(ACTIVITIES)) {
    assert.ok(a.name, `${key} missing name`);
    assert.ok(['raids', 'skilling', 'bosses'].includes(a.category), `${key} bad category`);
    assert.ok(activityRoleId(key), `${key} missing ping role`);
  }
  // Split raid modes share the 3 raid ping roles.
  assert.strictEqual(activityRoleId('toa_expert'), activityRoleId('toa'));
  assert.strictEqual(activityRoleId('cox_cm'), activityRoleId('cox'));
  assert.strictEqual(activityRoleId('tob_hard'), activityRoleId('tob'));
});

test('creation steps are slim: activity-specific questions plus note only', () => {
  const noNote = ['wintertodt', 'gotr', 'tempoross', 'zalcano'];
  for (const key of Object.keys(ACTIVITIES)) {
    const pre = ACTIVITIES[key].pre
      ? { tobScale: '4s', nmMode: 'team', hueyInstance: 'public', wagWorld: 'mass' }[ACTIVITIES[key].pre]
      : null;
    const steps = creationStepsFor(key, pre);
    const ids = steps.map((s) => s.id);
    // Size, world, region, hub are post-creation now.
    for (const gone of ['sizeChoice', 'size', 'tier', 'region', 'world', 'hub']) {
      assert.ok(!ids.includes(gone), `${key} should not ask ${gone} in creation`);
    }
    if (!noNote.includes(key)) {
      assert.ok(ids.includes('note'), `${key} missing note step`);
    }
    // No em dashes in prompts.
    for (const s of steps) assert.ok(!s.prompt.includes('—'), `${key} step ${s.id} has em dash`);
  }
  // Raid-specific flows.
  assert.deepStrictEqual(creationStepsFor('toa').map((s) => s.id), ['note'], 'toa is just a note');
  assert.deepStrictEqual(creationStepsFor('toa_expert').map((s) => s.id), ['invo', 'note'], 'toa_expert asks invo');
  assert.deepStrictEqual(creationStepsFor('cox').map((s) => s.id), ['layout', 'note'], 'cox');
  assert.deepStrictEqual(creationStepsFor('cox_cm').map((s) => s.id), ['note'], 'cox_cm skips layout');
});

test('ToA Expert asks invo split, plain ToA asks nothing', () => {
  const invo = creationStepsFor('toa_expert', null).find((s) => s.id === 'invo');
  assert.strictEqual(invo.kind, 'buttons');
  assert.deepStrictEqual(invo.options.map((o) => o.id), ['Expert', 'High Invo']);
});

test('sizeOptionsFor: post-creation Size button options per activity', () => {
  // ToA: 2-8 + Any.
  assert.deepStrictEqual(sizeOptionsFor('toa').map((o) => o.id), ['2', '3', '4', '5', '6', '7', '8', 'any']);
  assert.deepStrictEqual(sizeOptionsFor('toa_expert').map((o) => o.id), ['2', '3', '4', '5', '6', '7', '8', 'any']);
  // Nex: 2, 3, 5, 8, Mass (wiki strat sizes).
  assert.deepStrictEqual(sizeOptionsFor('nex').map((o) => o.id), ['2', '3', '5', '8', 'mass', 'any']);
  // Hueycoatl: 3, 4, 5 + Mass.
  assert.deepStrictEqual(sizeOptionsFor('huey').map((o) => o.id), ['3', '4', '5', 'mass', 'any']);
  // Wilderness bosses: Mass + Any.
  for (const key of ['venenatis', 'callisto', 'vetion']) {
    assert.deepStrictEqual(sizeOptionsFor(key).map((o) => o.id), ['mass', 'any'], key);
  }
  // Fixed, role-based, and CoX (raiders in creation) get no Size button.
  for (const key of ['yama', 'royals', 'ba', 'tob', 'tob_hard', 'cox', 'cox_cm', 'nm', 'wintertodt', 'wag']) {
    assert.strictEqual(sizeOptionsFor(key), null, `${key} should have no Size button`);
  }
});

test('Venenatis, Callisto, and Vetion start open', () => {
  const { team, error } = buildTeamFromData('venenatis', null, { note: '' }, { id: 'org1', displayName: 'Staff' });
  assert.ok(!error, error);
  assert.strictEqual(team.size, null);
  assert.strictEqual(team.mass, false);
});

test('CoX creation asks layout only; CM asks nothing (raiders/scalers are listing buttons)', () => {
  const steps = creationStepsFor('cox', null);
  const ids = steps.map((s) => s.id);
  assert.ok(!ids.includes('raiders'), 'no raiders step');
  assert.ok(!ids.includes('scalers'), 'no scalers step');
  const layout = steps.find((s) => s.id === 'layout');
  assert.ok(layout);
  assert.deepStrictEqual(layout.options.map((o) => o.id), ['Normal', 'Large', 'Full']);
  const cmSteps = creationStepsFor('cox_cm', null).map((s) => s.id);
  assert.ok(!cmSteps.includes('layout'), 'CM has no layout step');
  assert.ok(!cmSteps.includes('raiders'), 'CM has no raiders step');
});

test('CoX listings have raiders/scalers/layout buttons; CM skips layout', () => {
  const { buildListingComponents } = require('../src/teams');
  const cox = { activity: 'cox', status: 'open', messageId: '123', members: {} };
  const coxIds = buildListingComponents(cox).flatMap((r) => r.components.map((b) => b.toJSON().custom_id));
  assert.ok(coxIds.some((id) => id.startsWith('team:coxraiders:')), 'cox has raiders button');
  assert.ok(coxIds.some((id) => id.startsWith('team:coxscalers:')), 'cox has scalers button');
  assert.ok(coxIds.some((id) => id.startsWith('team:coxlayout:')), 'cox has layout button');
  const cm = { activity: 'cox_cm', status: 'open', messageId: '123', members: {} };
  const cmIds = buildListingComponents(cm).flatMap((r) => r.components.map((b) => b.toJSON().custom_id));
  assert.ok(cmIds.some((id) => id.startsWith('team:coxraiders:')), 'cm has raiders button');
  assert.ok(!cmIds.some((id) => id.startsWith('team:coxscalers:')), 'cm has no scalers button');
  assert.ok(!cmIds.some((id) => id.startsWith('team:coxlayout:')), 'cm has no layout button');
});

test('four regions are offered', () => {
  assert.deepStrictEqual(REGIONS.map((r) => r.id), ['US-East', 'US-West', 'UK', 'DE', 'AU', 'SG', 'JP']);
});

test('pre-choice activities have matching PRE_CHOICES entries', () => {
  const { PRE_CHOICES } = require('../src/teams');
  for (const [key, a] of Object.entries(ACTIVITIES)) {
    if (a.pre) assert.ok(PRE_CHOICES[a.pre], `${key} pre ${a.pre} not defined`);
  }
});

// ─── Validators ──────────────────────────────────────────────────

test('toaModeForLevel boundaries match the wiki', () => {
  assert.strictEqual(toaModeForLevel(0), 'Entry');
  assert.strictEqual(toaModeForLevel(149), 'Entry');
  assert.strictEqual(toaModeForLevel(150), 'Normal');
  assert.strictEqual(toaModeForLevel(299), 'Normal');
  assert.strictEqual(toaModeForLevel(300), 'Expert');
  assert.strictEqual(toaModeForLevel(349), 'Expert');
  assert.strictEqual(toaModeForLevel(350), 'High Invo');
  assert.strictEqual(toaModeForLevel(600), 'High Invo');
});

test('parseCoxScale handles raiders+scalers and bare numbers', () => {
  assert.deepStrictEqual(parseCoxScale('3+2'), { raiders: 3, scalers: 2 });
  assert.deepStrictEqual(parseCoxScale('2+12'), { raiders: 2, scalers: 12 });
  assert.deepStrictEqual(parseCoxScale('5'), { raiders: 5, scalers: 0 });
  assert.strictEqual(parseCoxScale('abc'), null);
  assert.strictEqual(parseCoxScale('3+'), null);
  assert.strictEqual(parseCoxScale('0+2'), null);
  assert.strictEqual(parseCoxScale('101'), null);
});

test('validateWorld requires a 3-digit number', () => {
  assert.strictEqual(validateWorld('388'), true);
  assert.strictEqual(validateWorld(' 388 '), true);
  assert.strictEqual(validateWorld('38'), false);
  assert.strictEqual(validateWorld('3888'), false);
  assert.strictEqual(validateWorld('abc'), false);
  assert.strictEqual(validateWorld(''), false);
});

test('parseRaidLevel accepts numbers only', () => {
  assert.strictEqual(parseRaidLevel('250'), 250);
  assert.strictEqual(parseRaidLevel('0'), 0);
  assert.strictEqual(parseRaidLevel('abc'), null);
  assert.strictEqual(parseRaidLevel('-5'), null);
  assert.strictEqual(parseRaidLevel(''), null);
});

test('parseSizeInput respects fixed, range, and mass', () => {
  assert.deepStrictEqual(parseSizeInput('ba', ''), { size: 5 });
  assert.deepStrictEqual(parseSizeInput('yama', ''), { size: 2 });
  assert.deepStrictEqual(parseSizeInput('toa', '4'), { size: 4 });
  assert.ok(parseSizeInput('toa', '9').error);
  assert.ok(parseSizeInput('toa', '0').error);
  assert.deepStrictEqual(parseSizeInput('venenatis', 'mass'), { size: null });
  assert.deepStrictEqual(parseSizeInput('venenatis', 'MASS'), { size: null });
  assert.deepStrictEqual(parseSizeInput('venenatis', '8'), { size: 8 });
  assert.ok(parseSizeInput('toa', 'mass').error); // toa does not allow mass
  assert.deepStrictEqual(parseSizeInput('wintertodt', ''), { size: null });
});

test('rolesFor returns the right role sets', () => {
  assert.deepStrictEqual(rolesFor('tob', '5s'), ['Mage', 'North FZ', 'RDPS', 'MDPS 1', 'MDPS 2']);
  assert.deepStrictEqual(rolesFor('tob', '4s'), ['Mage', 'North FZ', 'RDPS', 'MDPS']);
  assert.deepStrictEqual(rolesFor('tob_hard', '5s'), ['Mage', 'North FZ', 'RDPS', 'MDPS 1', 'MDPS 2']);
  assert.deepStrictEqual(rolesFor('ba', null), ['Attacker', 'Defender', 'Collector', 'Healer', 'Flex']);
  assert.deepStrictEqual(rolesFor('yama', null), ['Mage', 'Melee']);
  assert.strictEqual(rolesFor('toa', null), null);
  assert.strictEqual(rolesFor('tob', 'bogus'), null);
  assert.strictEqual(roleModeFor('tob'), 'exclusive');
  assert.strictEqual(roleModeFor('tob_hard'), 'exclusive');
  assert.strictEqual(roleModeFor('ba'), 'exclusive');
  assert.strictEqual(roleModeFor('yama'), 'pick');
  assert.strictEqual(roleModeFor('toa'), null);
});

test('nmSizeAndPing splits team and mass', () => {
  assert.deepStrictEqual(nmSizeAndPing('team'), { size: 5, fillPing: true });
  assert.deepStrictEqual(nmSizeAndPing('mass'), { size: null, fillPing: false });
});

// ─── State transitions ──────────────────────────────────────────

function headcountTeam(size = 4) {
  return {
    activity: 'toa', status: 'open', size, roleMode: null, roles: null,
    members: {}, memberNames: {}, fillPing: true, messageId: 'm1',
  };
}

test('applyJoin adds members and reports fill', () => {
  const t = headcountTeam(2);
  let r = applyJoin(t, 'u1');
  assert.ok(r.ok && !r.filled);
  r = applyJoin(t, 'u2');
  assert.ok(r.ok && r.filled);
  assert.strictEqual(memberCount(t), 2);
});

test('applyJoin rejects duplicates, full teams, closed teams, role mode', () => {
  const t = headcountTeam(1);
  applyJoin(t, 'u1');
  assert.strictEqual(applyJoin(t, 'u1').ok, false);
  assert.strictEqual(applyJoin(t, 'u2').error, 'Team is full.');
  t.status = 'closed';
  assert.strictEqual(applyJoin(t, 'u3').ok, false);
  const rt = { ...headcountTeam(4), roleMode: 'exclusive', roles: ['Mage'] };
  assert.strictEqual(applyJoin(rt, 'u1').error, 'Pick a role button to join this team.');
});

test('open/mass teams never report full', () => {
  const t = headcountTeam(null);
  for (let i = 0; i < 30; i++) applyJoin(t, `u${i}`);
  assert.strictEqual(isTeamFull(t), false);
});

test('applyLeave removes members', () => {
  const t = headcountTeam(4);
  applyJoin(t, 'u1');
  assert.ok(applyLeave(t, 'u1').ok);
  assert.strictEqual(memberCount(t), 0);
  assert.strictEqual(applyLeave(t, 'u1').ok, false);
});

function exclusiveTeam() {
  return {
    activity: 'tob', status: 'open', size: 4, roleMode: 'exclusive',
    roles: ['Mage', 'North FZ', 'RDPS', 'MDPS'],
    members: {}, memberNames: {}, fillPing: true, messageId: 'm1',
  };
}

test('exclusive role claim: claim, taken, release, switch, fill', () => {
  const t = exclusiveTeam();
  let r = applyRoleClaim(t, 'u1', 0);
  assert.ok(r.ok && !r.filled);
  assert.strictEqual(applyRoleClaim(t, 'u2', 0).error, 'That role is taken.');
  r = applyRoleClaim(t, 'u1', 0); // tap again releases
  assert.strictEqual(r.action, 'released');
  assert.strictEqual(memberCount(t), 0);
  applyRoleClaim(t, 'u1', 1);
  r = applyRoleClaim(t, 'u1', 2); // switch roles
  assert.strictEqual(t.members.u1, 'RDPS');
  assert.strictEqual(applyRoleClaim(t, 'u9', 9).error, 'That role does not exist.');
  // fill it
  applyRoleClaim(t, 'u1', 0);
  applyRoleClaim(t, 'u2', 1);
  applyRoleClaim(t, 'u3', 2);
  r = applyRoleClaim(t, 'u4', 3);
  assert.ok(r.filled);
  assert.ok(isTeamFull(t));
});

test('pick mode (yama): both can pick mage, full at 2', () => {
  const t = {
    activity: 'yama', status: 'open', size: 2, roleMode: 'pick',
    roles: ['Mage', 'Melee'], members: {}, memberNames: {}, fillPing: false, messageId: 'm1',
  };
  let r = applyRoleClaim(t, 'u1', 0);
  assert.ok(r.ok && !r.filled);
  r = applyRoleClaim(t, 'u2', 0); // both mage
  assert.ok(r.ok && r.filled);
  assert.ok(isTeamFull(t));
  assert.strictEqual(applyRoleClaim(t, 'u3', 1).error, 'Team is full.');
  r = applyRoleClaim(t, 'u1', 0); // tap again leaves
  assert.strictEqual(r.action, 'released');
  assert.ok(!isTeamFull(t));
});

// ─── Step data -> team object ───────────────────────────────────────

const org = { id: 'org1', displayName: 'Staff' };

test('buildTeamFromData builds a valid ToA team', () => {
  const { team, error } = buildTeamFromData(
    'toa', null,
    { note: 'learners welcome' },
    org
  );
  assert.ok(!error, error);
  assert.strictEqual(team.size, null, 'size starts open');
  assert.strictEqual(team.raidLevel, null);
  assert.strictEqual(team.world, null);
  assert.strictEqual(team.region, null, 'no default region in tests');
  assert.strictEqual(team.hub, null);
  assert.strictEqual(team.fillPing, true);
});

test('buildTeamFromData builds ToA Expert with invo', () => {
  const { team, error } = buildTeamFromData('toa_expert', null, { invo: 'High Invo', note: '' }, org);
  assert.ok(!error, error);
  assert.strictEqual(team.raidLevel, 'High Invo');
});

test('buildTeamFromData requires invo for ToA Expert', () => {
  const { error } = buildTeamFromData('toa_expert', null, { note: '' }, org);
  assert.ok(error);
});

test('buildTeamFromData builds CoX with layout, scale unset until organizer picks', () => {
  const { team, error } = buildTeamFromData(
    'cox', null,
    { layout: 'Full', note: '' },
    org
  );
  assert.ok(!error, error);
  assert.strictEqual(team.size, null);
  assert.deepStrictEqual(team.scale, { raiders: null, scalers: 0 });
  assert.strictEqual(team.layout, 'Full');
});

test('buildTeamFromData builds CoX CM with no layout', () => {
  const { team, error } = buildTeamFromData(
    'cox_cm', null,
    {},
    org
  );
  assert.ok(!error, error);
  assert.deepStrictEqual(team.scale, { raiders: null, scalers: 0 });
  assert.strictEqual(team.layout, null);
  assert.strictEqual(team.world, null);
});

test('buildTeamFromData does not require raiders for CoX (post-creation now)', () => {
  const { team, error } = buildTeamFromData('cox', null, { note: '' }, org);
  assert.ok(!error, error);
  assert.strictEqual(team.size, null);
});

test('buildTeamFromData builds ToB with 5s roles', () => {
  const { team, error } = buildTeamFromData(
    'tob', '5s',
    { note: '' },
    org
  );
  assert.ok(!error, error);
  assert.deepStrictEqual(team.roles, ['Mage', 'North FZ', 'RDPS', 'MDPS 1', 'MDPS 2']);
  assert.strictEqual(team.roleMode, 'exclusive');
});

test('buildTeamFromData builds ToB Hard Mode with 4s roles', () => {
  const { team, error } = buildTeamFromData('tob_hard', '4s', { note: '' }, org);
  assert.ok(!error, error);
  assert.deepStrictEqual(team.roles, ['Mage', 'North FZ', 'RDPS', 'MDPS']);
});

test('buildTeamFromData builds BA with fixed size and roles', () => {
  const { team, error } = buildTeamFromData(
    'ba', null,
    { region: 'US', world: '388', hub: 'oath1', note: '' },
    org
  );
  assert.ok(!error, error);
  assert.strictEqual(team.size, 5);
  assert.ok(team.roles.includes('Flex'));
});

test('buildTeamFromData builds Yama duo with no contract (set via button later)', () => {
  const { team, error } = buildTeamFromData(
    'yama', null,
    { region: 'US', world: '388', hub: 'oath1', note: '' },
    org
  );
  assert.ok(!error, error);
  assert.strictEqual(team.size, 2);
  assert.strictEqual(team.contract, null);
  assert.strictEqual(team.fillPing, false);
});

test('buildTeamFromData builds Nightmare mass as open with mass flag', () => {
  const { team, error } = buildTeamFromData(
    'nm', 'mass',
    { region: 'US', world: '388', hub: 'oath1', note: '' },
    org
  );
  assert.ok(!error, error);
  assert.strictEqual(team.size, null);
  assert.strictEqual(team.mass, true);
  assert.strictEqual(team.fillPing, false);
});

test('buildTeamFromData builds Nightmare team with fixed size 5', () => {
  const { team, error } = buildTeamFromData(
    'nm', 'team',
    { region: 'US', world: '388', hub: 'oath1', note: '' },
    org
  );
  assert.ok(!error, error);
  assert.strictEqual(team.size, 5);
  assert.strictEqual(team.mass, false);
  assert.strictEqual(team.fillPing, true);
});

test('buildTeamFromData builds skilling mass without hub', () => {
  const { team, error } = buildTeamFromData(
    'wintertodt', null,
    { region: 'US', world: '388', note: '' },
    org
  );
  assert.ok(!error, error);
  assert.strictEqual(team.size, null);
  assert.strictEqual(team.hub, null);
  assert.strictEqual(team.fillPing, false);
});

test('buildTeamFromData starts Nex and Hueycoatl open (mass is post-creation)', () => {
  for (const [key, pre] of [['nex', null], ['huey', 'public']]) {
    const { team, error } = buildTeamFromData(key, pre, { note: '' }, org);
    assert.ok(!error, error);
    assert.strictEqual(team.size, null, `${key} starts open`);
    assert.strictEqual(team.mass, false, `${key} mass not set at creation`);
  }
});

test('buildTeamEmbed shows Mass for mass teams', () => {
  const team = {
    activity: 'nex', status: 'open', size: null, mass: true, roleMode: null,
    members: { u1: true, u2: true }, memberNames: { u1: 'Staff', u2: 'Sam', org1: 'Staff' },
    organizerId: 'org1', region: 'US', messageId: 'm1',
  };
  const json = buildTeamEmbed(team).toJSON();
  const desc = json.description;
  assert.ok(json.title.includes('· Mass'), `expected Mass in embed title, got: ${json.title}`);
  assert.ok(!/\d+\/\d+/.test(desc), 'mass team should not show a fill count like 2/4');
  assert.ok(!/\d+ in/.test(desc), 'mass team should not show an open count like 2 in');
});

test('buildTeamEmbed shows region only when world is skipped', () => {
  const team = {
    activity: 'toa_expert', status: 'open', size: 4, roleMode: null,
    members: { org1: true }, memberNames: { org1: 'Staff' },
    organizerId: 'org1', region: 'UK', raidLevel: 'Expert', messageId: 'm1',
  };
  const desc = buildTeamEmbed(team).toJSON().description;
  assert.ok(desc.includes('Region:** UK') || desc.includes('Region: UK'), `expected region line, got: ${desc}`);
  assert.ok(desc.includes('Raid level: Expert (300-349)'), `expected invo line, got: ${desc}`);
});

test('buildTeamEmbed hides world/region/hub lines when unset', () => {
  const team = {
    activity: 'toa', status: 'open', size: null, roleMode: null,
    members: { org1: true }, memberNames: { org1: 'Staff' },
    organizerId: 'org1', world: null, region: null, hub: null, messageId: 'm1',
  };
  const desc = buildTeamEmbed(team).toJSON().description;
  assert.ok(!desc.includes('World:'), 'no world line');
  assert.ok(!desc.includes('Region:'), 'no region line');
  assert.ok(!desc.includes('Party hub:'), 'no hub line');
});

test('buildTeamEmbed shows world with region in parentheses', () => {
  const team = {
    activity: 'toa', status: 'open', size: 4, roleMode: null,
    members: { org1: true }, memberNames: { org1: 'Staff' },
    organizerId: 'org1', region: 'US', world: '420', raidLevel: 'Entry', messageId: 'm1',
  };
  const desc = buildTeamEmbed(team).toJSON().description;
  assert.ok(desc.includes('420 (US)'), `expected world with region, got: ${desc}`);
});

// ─── Embed + components ───────────────────────────────────────────

test('buildTeamEmbed uses Zamorak red and has no em dashes', () => {
  const team = {
    activity: 'toa_expert', status: 'open', size: 4, roleMode: null, roles: null,
    members: { u1: true }, memberNames: { u1: 'Staff', org1: 'Staff' },
    organizerId: 'org1', world: '388', region: 'US', hub: 'oath1', note: 'learners welcome',
    raidLevel: 'High Invo', messageId: 'm1',
  };
  const embed = buildTeamEmbed(team);
  const json = embed.toJSON();
  assert.strictEqual(json.color, ZAMORAK_RED);
  assert.ok(!json.description.includes('—'), 'em dash found in embed');
  assert.ok(!json.title.includes('—'), 'em dash found in title');
  assert.ok(json.description.includes('Raid level: High Invo (350+)'), 'raid level invo label missing');
  assert.ok(json.title.includes('1/4'), 'fill count in title');
});

test('buildTeamEmbed shows ToB pre label in the title', () => {
  const team = {
    activity: 'tob', status: 'open', pre: '5s', roleMode: 'exclusive',
    roles: ['Mage', 'North FZ', 'RDPS', 'MDPS 1', 'MDPS 2'],
    members: {}, memberNames: { org1: 'Staff' }, organizerId: 'org1',
    world: '388', hub: 'oath1', note: null, size: 5, messageId: 'm1',
  };
  const json = buildTeamEmbed(team).toJSON();
  assert.ok(json.title.includes('(5s)'), `title was: ${json.title}`);
});

test('buildTeamEmbed titles the split raid modes', () => {
  for (const [key, short] of [['toa_expert', 'Tombs of Amascut Expert'], ['cox_cm', 'CoX CM'], ['tob_hard', 'ToB Hard Mode']]) {
    const team = {
      activity: key, status: 'open', roleMode: null,
      members: { org1: true }, memberNames: { org1: 'Staff' },
      organizerId: 'org1', messageId: 'm1',
    };
    const title = buildTeamEmbed(team).toJSON().title;
    assert.ok(title.includes(`${short} - Find a Team`), `${key} title was: ${title}`);
  }
});

test('buildListingComponents: role mode gets role buttons plus organizer row', () => {
  const team = {
    activity: 'tob', status: 'open', pre: '4s', roleMode: 'exclusive',
    roles: ['Mage', 'North FZ', 'RDPS', 'MDPS'],
    members: { u1: 'Mage' }, memberNames: { u1: 'Staff' },
    messageId: 'm1',
  };
  const rows = buildListingComponents(team);
  assert.strictEqual(rows.length, 3);
  const roleRow = rows[0].toJSON();
  assert.strictEqual(roleRow.components.length, 4);
  assert.ok(roleRow.components[0].custom_id === 'team:role:m1:0');
  assert.ok(roleRow.components[0].label.includes('Staff'), 'claimed role shows holder');
  const orgRow = rows[1].toJSON();
  assert.deepStrictEqual(orgRow.components.map((c) => c.custom_id), ['team:close:m1', 'team:delete:m1', 'team:specshow:m1']);
  const manageRow = rows[2].toJSON();
  assert.deepStrictEqual(manageRow.components.map((c) => c.custom_id), ['team:teamworld:m1', 'team:teamregion:m1', 'team:teamhub:m1'], 'tob has no Size button');
});

test('buildListingComponents: headcount gets Join/Leave plus organizer row', () => {
  const team = { activity: 'nex', status: 'open', roleMode: null, members: {}, messageId: 'm2' };
  const rows = buildListingComponents(team);
  assert.strictEqual(rows.length, 3);
  assert.deepStrictEqual(
    rows[0].toJSON().components.map((c) => c.custom_id),
    ['team:join:m2', 'team:leave:m2']
  );
  assert.deepStrictEqual(
    rows[2].toJSON().components.map((c) => c.custom_id),
    ['team:teamsize:m2', 'team:teamworld:m2', 'team:teamregion:m2', 'team:teamhub:m2'],
    'nex gets the full manage row'
  );
});

test('buildListingComponents: closed teams get no buttons', () => {
  const team = { activity: 'nex', status: 'closed', roleMode: null, members: {}, messageId: 'm2' };
  assert.deepStrictEqual(buildListingComponents(team), []);
});

// Card style (Surface 15): the panel stands in the new style; its
// words and buttons ride the container.
const panelRows = (payload) => payload.components[0].toJSON().components.filter((x) => x.type === 1);
const panelText = (payload) => payload.components[0].toJSON().components.filter((x) => x.type === 10).map((x) => x.content).join('\n');

test('teamPanelPayload has a red Post a Team button', () => {
  const payload = teamPanelPayload();
  const btn = panelRows(payload)[0].components[0];
  assert.strictEqual(btn.custom_id, 'team:create');
  assert.strictEqual(btn.label, 'Post a Team');
  assert.strictEqual(btn.style, 4); // Danger
  const desc = panelText(payload);
  assert.ok(!desc.includes('—'));
  assert.ok(!/clean|stale/i.test(desc));
});

// ─── Revival rules (Dec 25, 2026): standing, one open listing, no pings ──

const { Collection } = require('discord.js');
function fakeMember(roleIds) {
  const cache = new Collection(roleIds.map((id) => [id, { id }]));
  return { roles: { cache }, permissions: { has: () => false } };
}

test('hasTeamStanding passes member, guest, and friend roles and refuses a fresh join', () => {
  const roles = config.roles;
  assert.strictEqual(hasTeamStanding(fakeMember([roles.member])), true);
  assert.strictEqual(hasTeamStanding(fakeMember([roles.guest])), true);
  assert.strictEqual(hasTeamStanding(fakeMember([roles.friend])), true);
  assert.strictEqual(hasTeamStanding(fakeMember([])), false);
  assert.strictEqual(hasTeamStanding(fakeMember(['1559575596407857182'])), false); // Oath Forsakers alone is not standing
  assert.strictEqual(hasTeamStanding({ member: fakeMember([roles.member]) }), true);
  assert.strictEqual(hasTeamStanding({ member: fakeMember([]) }), false);
  assert.strictEqual(hasTeamStanding(null), false);
  assert.strictEqual(hasTeamStanding({}), false);
});

test('openTeamOf finds only the organizer own open listing', () => {
  const state = {
    teams: {
      a: { organizerId: 'u1', status: 'open' },
      b: { organizerId: 'u1', status: 'closed' },
      c: { organizerId: 'u2', status: 'open' },
    },
  };
  assert.strictEqual(openTeamOf(state, 'u1'), state.teams.a);
  assert.strictEqual(openTeamOf(state, 'u2'), state.teams.c);
  assert.strictEqual(openTeamOf(state, 'u3'), null);
  assert.strictEqual(openTeamOf({ teams: {} }, 'u1'), null);
  assert.strictEqual(openTeamOf(null, 'u1'), null);
});

test('listingPayload without a ping role suppresses every mention', () => {
  const team = {
    activity: 'nex', organizerId: 'u1', memberNames: { u1: 'Poster' },
    members: { u1: true }, roles: null, roleMode: null, pre: null,
    world: null, region: null, hub: null, fc: null, note: null,
    contract: null, scale: null, raidLevel: null, layout: null,
    size: 5, mass: false, status: 'open', createdAt: Date.now(),
    closedAt: null, messageId: 'm1', channelId: 'c1',
  };
  const payload = listingPayload(team, {});
  assert.deepStrictEqual(payload.allowedMentions, { parse: [] });
  const all = JSON.stringify(payload);
  assert.ok(!all.includes('<@&'), 'no role mention rides the listing');
});

test('a full open team marks itself full in the title', () => {
  const team = {
    activity: 'nex', organizerId: 'u1', memberNames: { u1: 'Poster' },
    members: { u1: true, u2: true }, roles: null, roleMode: null, pre: null,
    world: null, region: null, hub: null, fc: null, note: null,
    contract: null, scale: null, raidLevel: null, layout: null,
    size: 2, mass: false, status: 'open', createdAt: Date.now(),
    closedAt: null, messageId: 'm1', channelId: 'c1',
  };
  const title = buildTeamEmbed(team).toJSON().title;
  assert.ok(title.includes('(Full)'), `title was: ${title}`);
});

// ─── Sweep predicate ──────────────────────────────────────────────

test('shouldSweepTeam expires unfilled and closed listings after 24h', () => {
  const now = Date.now();
  const H = 3600 * 1000;
  const open = { status: 'open', size: 4, roleMode: null, members: {}, createdAt: now - 25 * H };
  assert.strictEqual(shouldSweepTeam(open, now), true);
  assert.strictEqual(shouldSweepTeam({ ...open, createdAt: now - 23 * H }, now), false);
  const closed = { status: 'closed', closedAt: now - 25 * H };
  assert.strictEqual(shouldSweepTeam(closed, now), true);
  assert.strictEqual(shouldSweepTeam({ ...closed, closedAt: now - 23 * H }, now), false);
  // Filled teams survive until closed.
  const filled = { status: 'open', size: 1, roleMode: null, members: { u1: true }, createdAt: now - 48 * H };
  assert.strictEqual(shouldSweepTeam(filled, now), false);
});

test('shouldAutoClose fires for filled open teams older than 24h', () => {
  const now = Date.now();
  const H = 3600 * 1000;
  const old = { status: 'open', size: 2, roleMode: null, members: { u1: true, u2: true }, createdAt: now - 25 * H };
  assert.strictEqual(shouldAutoClose(old, now), true);
  assert.strictEqual(shouldAutoClose({ ...old, createdAt: now - 23 * H }, now), false);
  // Unfilled, closed, or role teams without full state do not auto-close.
  assert.strictEqual(shouldAutoClose({ ...old, members: { u1: true } }, now), false);
  assert.strictEqual(shouldAutoClose({ ...old, status: 'closed' }, now), false);
});

test('buildTeamFromData auto-adds the organizer on headcount teams', () => {
  const { team, error } = buildTeamFromData(
    'toa', null,
    { size: 4, tier: 'Normal', region: 'US', world: '388', hub: 'oath1', note: '' },
    org
  );
  assert.ok(!error, error);
  assert.ok(team.members['org1'], 'organizer is in members');
  assert.strictEqual(memberCount(team), 1);
});

test('buildTeamFromData does not auto-add the organizer on role teams', () => {
  const { team, error } = buildTeamFromData(
    'tob', '4s',
    { region: 'US', world: '388', hub: 'oath1', note: '' },
    org
  );
  assert.ok(!error, error);
  assert.deepStrictEqual(team.members, {}, 'organizer picks a role button instead');
});

test('buildTeamEmbed shows role count as 2/4 for ToB', () => {
  const team = {
    activity: 'tob', status: 'open', pre: '4s', roleMode: 'exclusive',
    roles: ['Mage', 'North FZ', 'RDPS', 'MDPS'],
    members: { u1: 'Mage', u2: 'RDPS' },
    memberNames: { u1: 'Staff', u2: 'Sam', org1: 'Staff' },
    organizerId: 'org1', world: '388',
  };
  const json = buildTeamEmbed(team).toJSON();
  assert.ok(json.title.includes('2/4'), `expected 2/4 in embed title, got: ${json.title}`);
});

// ─── Party board ──────────────────────────────────────────────────

test('boardApplies: every activity gets the board (PvM + minigames)', () => {
  assert.ok(boardApplies({ activity: 'toa' }), 'toa');
  assert.ok(boardApplies({ activity: 'nex' }), 'nex');
  assert.ok(boardApplies({ activity: 'cox' }), 'cox');
  assert.ok(boardApplies({ activity: 'tob', roleMode: 'exclusive' }), 'tob roles');
  assert.ok(boardApplies({ activity: 'ba', roleMode: 'exclusive' }), 'ba gets the board');
  assert.ok(boardApplies({ activity: 'yama', roleMode: 'pick' }), 'yama roles');
  assert.ok(boardApplies({ activity: 'wintertodt' }), 'wintertodt gets a level board');
  assert.ok(boardApplies({ activity: 'gotr' }), 'gotr gets a level board');
  assert.ok(boardApplies({ activity: 'zalcano' }), 'zalcano gets a level board');
  assert.ok(boardApplies({ activity: 'wag' }), 'wag gets a level board');
  assert.ok(!boardApplies({ activity: 'nope' }), 'unknown activity');
});

test('boardSkillForTeam maps minigames to their skill, BA/PvM to none', () => {
  assert.strictEqual(boardSkillForTeam({ activity: 'wintertodt' }), 'firemaking');
  assert.strictEqual(boardSkillForTeam({ activity: 'gotr' }), 'runecraft');
  assert.strictEqual(boardSkillForTeam({ activity: 'tempoross' }), 'fishing');
  assert.strictEqual(boardSkillForTeam({ activity: 'zalcano' }), 'mining');
  assert.strictEqual(boardSkillForTeam({ activity: 'wag' }), 'agility');
  assert.strictEqual(boardSkillForTeam({ activity: 'ba' }), null, 'BA keeps the combat board');
  assert.strictEqual(boardSkillForTeam({ activity: 'toa' }), null);
});

test('clogPageForActivity maps minigames to RuneProfile tab+page', () => {
  assert.deepStrictEqual(clogPageForActivity('wintertodt'), ['Bosses', 'Wintertodt']);
  assert.deepStrictEqual(clogPageForActivity('gotr'), ['Minigames', 'Guardians of the Rift']);
  assert.deepStrictEqual(clogPageForActivity('tempoross'), ['Bosses', 'Tempoross']);
  assert.deepStrictEqual(clogPageForActivity('zalcano'), ['Bosses', 'Zalcano']);
  assert.strictEqual(clogPageForActivity('wag'), null, 'WAG has no clog page');
  assert.strictEqual(clogPageForActivity('toa'), null);
});

test('runeprofile parses clog payloads defensively', () => {
  assert.deepStrictEqual(parseClogPage({ name: 'GOTR', obtained: 15, total: 17, items: [] }), { obtained: 15, total: 17 });
  assert.strictEqual(parseClogPage({ obtained: '15', total: 17 }), null, 'string counts rejected');
  assert.strictEqual(parseClogPage({}), null, 'empty rejected');
  const acct = { collectionLog: { obtained: 1000, total: 1717 } };
  assert.deepStrictEqual(parseClogTotal(acct), { obtained: 1000, total: 1717 });
  assert.strictEqual(parseClogTotal({}), null, 'no clog -> null');
  assert.strictEqual(clogCacheKey('TestUser', 'Minigames', 'Guardians of the Rift'), clogCacheKey('testuser', 'Minigames', 'Guardians of the Rift'), 'keys case-fold the username');
});

test('progressBar and prettyMetric format show-off output', () => {
  assert.strictEqual(prettyMetric('tombs_of_amascut_expert'), 'Tombs Of Amascut Expert');
  assert.strictEqual(progressBar(15, 17), '█████████░ 15/17 (88%)');
  assert.strictEqual(progressBar(0, 0), '░░░░░░░░░░ 0/0 (0%)');
});

test('team board body: skill mode carries one column plus the clog column', () => {
  const rows = [
    { name: 'TestUser', stats: [99], specs: [], kc: [1240], badge: 'main', clog: { obtained: 15, total: 17 } },
    { name: 'other', stats: [87], specs: [], kc: [412], badge: null, clog: null },
  ];
  const body = buildTeamBoardBody({ activity: 'wintertodt' }, rows, { kcColumns: [{ metric: 'wintertodt', icon: 'wintertodt' }], skill: 'firemaking', clogColumn: true });
  assert.deepStrictEqual(body.columns, ['firemaking'], 'single skill column');
  assert.strictEqual(body.clogColumn, true, 'clog column on');
  assert.deepStrictEqual(body.rows[0].clog, { obtained: 15, total: 17 }, 'clog counts carried');
  assert.strictEqual(typeof body.kcColumns[0].icon, 'string', 'boss icon ships as base64');
  const wag = buildTeamBoardBody({ activity: 'wag' }, [{ name: 'TestUser', stats: [91], specs: [], kc: [], badge: null }], { kcColumns: [], skill: 'agility', clogColumn: false });
  assert.strictEqual(wag.kcColumns.length, 0, 'WAG body has no KC column');
  assert.strictEqual(wag.clogColumn, false, 'WAG body has no clog column');
});

test('kcColumnsForTeam: minigames use WOM activity metrics, WAG none', () => {
  assert.deepStrictEqual(kcColumnsForTeam({ activity: 'wintertodt' }), [{ metric: 'wintertodt', icon: 'wintertodt' }]);
  assert.deepStrictEqual(kcColumnsForTeam({ activity: 'gotr' }), [{ metric: 'guardians_of_the_rift', icon: 'guardians_of_the_rift' }]);
  assert.deepStrictEqual(kcColumnsForTeam({ activity: 'tempoross' }), [{ metric: 'tempoross', icon: 'tempoross' }]);
  assert.deepStrictEqual(kcColumnsForTeam({ activity: 'zalcano' }), [{ metric: 'zalcano', icon: 'zalcano' }]);
  assert.deepStrictEqual(kcColumnsForTeam({ activity: 'wag' }), [], 'WAG has no WOM tracker');
});

test('specsForActivity: relevance per boss (wiki strategy pages)', () => {
  assert.deepEqual(
    specsForActivity('toa'),
    ['bgs', 'dwh', 'eldermaul', 'tonalztics', 'soulflame', 'zcb', 'voidwaker', 'dragonclaws', 'burningclaws', 'eyeofayak'],
    'toa'
  );
  assert.deepEqual(specsForActivity('toa_expert'), specsForActivity('toa'), 'toa_expert');
  assert.deepEqual(
    specsForActivity('cox'),
    ['bgs', 'dwh', 'eldermaul', 'tonalztics', 'zcb', 'voidwaker', 'dragonclaws', 'zgs'],
    'cox'
  );
  assert.deepEqual(specsForActivity('cox_cm'), specsForActivity('cox'), 'cox_cm');
  assert.deepEqual(
    specsForActivity('tob'),
    ['bgs', 'dwh', 'eldermaul', 'tonalztics', 'zcb', 'voidwaker', 'dragonclaws', 'burningclaws', 'crystalhalberd'],
    'tob'
  );
  assert.deepEqual(specsForActivity('tob_hard'), specsForActivity('tob'), 'tob_hard');
  assert.deepEqual(
    specsForActivity('yama'),
    ['bgs', 'dwh', 'eldermaul', 'accursed', 'soulflame', 'zcb', 'voidwaker', 'dragonclaws', 'burningclaws', 'sgs', 'emberlight', 'eyeofayak'],
    'yama'
  );
  assert.deepEqual(specsForActivity('nex'), ['zcb', 'voidwaker', 'burningclaws'], 'nex');
  assert.deepEqual(specsForActivity('huey'), ['dragonclaws', 'burningclaws', 'crimsonkisten'], 'huey');
  assert.deepEqual(specsForActivity('venenatis'), ['dwh', 'eldermaul', 'webweaver', 'dinhs'], 'venenatis');
  assert.deepEqual(specsForActivity('wintertodt'), [], 'skilling');
  assert.deepEqual(specsForActivity('nope'), [], 'unknown activity');
});

test('kcColumnsForTeam: dual columns for raids, nightmare, wildy', () => {
  assert.deepEqual(kcColumnsForTeam({ activity: 'toa' }).map((c) => c.metric),
    ['tombs_of_amascut', 'tombs_of_amascut_expert']);
  assert.deepEqual(kcColumnsForTeam({ activity: 'toa_expert' }).map((c) => c.metric),
    ['tombs_of_amascut', 'tombs_of_amascut_expert']);
  assert.deepEqual(kcColumnsForTeam({ activity: 'cox' }).map((c) => c.metric),
    ['chambers_of_xeric', 'chambers_of_xeric_challenge_mode']);
  assert.deepEqual(kcColumnsForTeam({ activity: 'tob_hard' }).map((c) => c.metric),
    ['theatre_of_blood', 'theatre_of_blood_hard_mode']);
  assert.deepEqual(kcColumnsForTeam({ activity: 'nm' }).map((c) => c.metric),
    ['nightmare', 'phosanis_nightmare']);
  assert.deepEqual(kcColumnsForTeam({ activity: 'callisto' }).map((c) => c.metric),
    ['artio', 'callisto']);
  assert.deepEqual(kcColumnsForTeam({ activity: 'venenatis' }).map((c) => c.metric),
    ['spindel', 'venenatis']);
  assert.deepEqual(kcColumnsForTeam({ activity: 'vetion' }).map((c) => c.metric),
    ['calvarion', 'vetion']);
  assert.deepEqual(kcColumnsForTeam({ activity: 'yama' }).map((c) => c.metric), ['yama']);
  assert.deepEqual(kcColumnsForTeam({ activity: 'nex' }).map((c) => c.metric), ['nex']);
});

test('bossIconKey maps directly (all icons exist now)', () => {
  assert.equal(bossIconKey('tombs_of_amascut_expert'), 'tombs_of_amascut_expert');
  assert.equal(bossIconKey('chambers_of_xeric_challenge_mode'), 'chambers_of_xeric_challenge_mode');
  assert.equal(bossIconKey('theatre_of_blood_hard_mode'), 'theatre_of_blood_hard_mode');
  assert.equal(bossIconKey('yama'), 'yama');
  assert.equal(bossIconKey('the_hueycoatl'), 'the_hueycoatl');
});

test('team board body accepts a kc per row', () => {
  const body = buildTeamBoardBody({ activity: 'nex' },
    [{ name: 'TestUser', stats: [124, 99, 99, 99, 99, 98, 99, 85], specs: [], kc: 1240 }],
    { kcColumns: [{ metric: 'nex', icon: 'nex' }] });
  assert.deepStrictEqual(body.rows[0].kc, [1240], 'scalar kc becomes a one-column array');
  const empty = buildTeamBoardBody({ activity: 'nex' },
    [{ name: 'Nobody', stats: null, specs: [], kc: null }],
    { kcColumns: [{ metric: 'nex', icon: 'nex' }] });
  assert.strictEqual(empty.rows[0].stats, null, 'no stats stays null');
  assert.deepStrictEqual(empty.rows[0].kc, [null], 'missing kc stays null');
});

test('SPECS has eighteen weapons in three categories with unique ids', () => {
  assert.equal(SPECS.length, 18);
  assert.equal(new Set(SPECS.map((s) => s.id)).size, 18);
  for (const s of SPECS) assert.ok(s.label && s.name && s.cat, s.id);
  const cats = new Set(SPECS.map((s) => s.cat));
  assert.deepEqual([...cats].sort(), ['def', 'off', 'util'], 'three categories');
  assert.equal(SPECS.filter((s) => s.cat === 'def').length, 8, 'defense lowering');
  assert.equal(SPECS.filter((s) => s.cat === 'off').length, 7, 'offensive');
  assert.equal(SPECS.filter((s) => s.cat === 'util').length, 3, 'utility');
});

test('toggleOwnedSpec adds, removes, and ignores bad ids', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const file = path.join(__dirname, '..', 'data', 'specs.json');
  const backup = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  try {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    const u = 'test-user-specs';
    assert.deepEqual(getOwnedSpecs(u), [], 'starts empty');
    assert.deepEqual(toggleOwnedSpec(u, 'dwh'), ['dwh'], 'add dwh');
    assert.deepEqual(toggleOwnedSpec(u, 'bgs'), ['dwh', 'bgs'], 'add bgs');
    assert.deepEqual(getOwnedSpecs(u), ['dwh', 'bgs'], 'persists');
    assert.deepEqual(toggleOwnedSpec(u, 'dwh'), ['bgs'], 'remove dwh');
    assert.deepEqual(toggleOwnedSpec(u, 'nope'), ['bgs'], 'bad id ignored');
    assert.deepEqual(loadSpecs()[u].owned, ['bgs'], 'stored');
  } finally {
    if (backup !== null) fs.writeFileSync(file, backup);
    else if (fs.existsSync(file)) fs.unlinkSync(file);
  }
});

test('spec store migrates the old flat array shape', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const file = path.join(__dirname, '..', 'data', 'specs.json');
  const backup = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  try {
    fs.writeFileSync(file, JSON.stringify({ 'test-user-mig': ['dwh', 'bgs'] }));
    assert.deepEqual(getOwnedSpecs('test-user-mig'), ['dwh', 'bgs'], 'old shape reads as owned');
  } finally {
    if (backup !== null) fs.writeFileSync(file, backup);
    else if (fs.existsSync(file)) fs.unlinkSync(file);
  }
});

test('getShownSpecs defaults to owned and relevant; toggleShownSpec narrows it', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const file = path.join(__dirname, '..', 'data', 'specs.json');
  const backup = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  try {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    const u = 'test-user-show';
    toggleOwnedSpec(u, 'dwh');
    toggleOwnedSpec(u, 'bgs');
    toggleOwnedSpec(u, 'accursed');
    toggleOwnedSpec(u, 'zcb');
    // Default: owned ∩ relevant.
    assert.deepEqual(getShownSpecs(u, 'toa').sort(), ['bgs', 'dwh', 'zcb'].sort(), 'toa default');
    assert.deepEqual(getShownSpecs(u, 'yama').sort(), ['accursed', 'bgs', 'dwh', 'zcb'].sort(), 'yama default');
    assert.deepEqual(getShownSpecs(u, 'nex'), ['zcb'], 'nex default');
    // Narrow the ToA pick; other bosses unaffected.
    toggleShownSpec(u, 'toa', 'zcb');
    assert.deepEqual(getShownSpecs(u, 'toa').sort(), ['bgs', 'dwh'].sort(), 'toa narrowed');
    assert.deepEqual(getShownSpecs(u, 'yama').sort(), ['accursed', 'bgs', 'dwh', 'zcb'].sort(), 'yama untouched');
    toggleShownSpec(u, 'toa', 'zcb');
    assert.deepEqual(getShownSpecs(u, 'toa').sort(), ['bgs', 'dwh', 'zcb'].sort(), 'toa restored');
    // Irrelevant or unowned ids are ignored.
    toggleShownSpec(u, 'nex', 'bgs');
    assert.deepEqual(getShownSpecs(u, 'nex'), ['zcb'], 'bgs not relevant on nex');
    // Dropping ownership clears it from per-boss picks.
    toggleOwnedSpec(u, 'zcb');
    assert.deepEqual(getShownSpecs(u, 'toa').sort(), ['bgs', 'dwh'].sort(), 'ownership drop clears picks');
  } finally {
    if (backup !== null) fs.writeFileSync(file, backup);
    else if (fs.existsSync(file)) fs.unlinkSync(file);
  }
});

test('buildTeamEmbed hides the signed-up line when the board shows', () => {
  const team = {
    activity: 'toa', status: 'open', pre: null,
    members: { u1: true }, memberNames: { u1: 'Staff', org1: 'Staff' },
    organizerId: 'org1', size: 4,
  };
  const withText = buildTeamEmbed(team).toJSON().description;
  assert.ok(withText.includes('**Signed up:**'), 'signed-up line present by default');
  const withBoard = buildTeamEmbed(team, { hideSignedUp: true }).toJSON().description;
  assert.ok(!withBoard.includes('**Signed up:**'), 'signed-up line hidden with board');
});

test('team panel has a Link RSN button', () => {
  const payload = teamPanelPayload();
  const ids = panelRows(payload).flatMap((r) => r.components.map((b) => b.custom_id));
  assert.ok(ids.includes('team:rsn'), `expected team:rsn button, got ${ids.join(',')}`);
});

test('team panel is one row of five (settings holds the defaults)', () => {
  const payload = teamPanelPayload();
  assert.strictEqual(panelRows(payload).length, 1, 'single button row');
  const ids = panelRows(payload)[0].components.map((b) => b.custom_id);
  assert.deepEqual(ids, ['team:create', 'team:rsn', 'team:specs', 'team:settings', 'team:myteams']);
  const desc = panelText(payload);
  assert.ok(!desc.includes('Account Badge'), 'no badge section in panel copy');
  assert.ok(!desc.includes('⛧ Region ⛧'), 'no region section in panel copy');
  assert.ok(desc.includes('⛧ Settings ⛧'), 'settings section present');
});

test('settings panel shows current defaults and five buttons', () => {
  const payload = settingsPanelPayload('test-user-no-defaults');
  const ids = panelRows(payload)[0].components.map((b) => b.custom_id);
  assert.deepEqual(ids, ['team:defregion', 'team:defhub', 'team:deffc', 'team:defworld', 'team:boardmode']);
  const desc = panelText(payload);
  assert.ok(desc.includes('not set'), 'unset values shown');
  assert.ok(desc.includes('Board: Complex'), 'complex is the default board mode');
  const boardBtn = panelRows(payload)[0].components[4];
  assert.strictEqual(boardBtn.label, 'Board: Complex');
});

test('team board body compact mode drops spec rows', () => {
  const rows = [
    { name: 'TestUser', stats: [126, 99, 99, 99, 99, 99, 99, 99], specs: ['bgs', 'voidwaker'], kc: 10, badge: 'ironman' },
  ];
  const full = buildTeamBoardBody({ activity: 'nex' }, rows, {});
  assert.deepStrictEqual(full.rows[0].specs, ['bgs', 'voidwaker'], 'full body keeps the spec ids');
  const compact = buildTeamBoardBody({ activity: 'nex' }, rows, { compact: true });
  assert.deepStrictEqual(compact.rows[0].specs, [], 'compact body drops the spec ids');
  assert.deepStrictEqual(compact.specIcons, {}, 'compact body ships no spec icons');
});

test('combatLevel matches the OSRS formula', () => {
  const maxed = { attack: 99, strength: 99, defence: 99, ranged: 99, magic: 99, hitpoints: 99, prayer: 99 };
  assert.strictEqual(combatLevel(maxed), 126);
  const mid = { attack: 75, strength: 80, defence: 70, ranged: 60, magic: 65, hitpoints: 75, prayer: 70 };
  assert.strictEqual(combatLevel(mid), 95);
  const pure = { attack: 99, strength: 99, defence: 1, ranged: 1, magic: 1, hitpoints: 99, prayer: 99 };
  assert.strictEqual(combatLevel(pure), 101);
});

test('parseStats reads a WOM snapshot defensively', () => {
  const skills = {};
  const lvls = { attack: 99, strength: 99, defence: 99, ranged: 99, magic: 99, hitpoints: 99, prayer: 99 };
  for (const [k, v] of Object.entries(lvls)) skills[k] = { rank: 1, level: v, experience: 13034431 };
  const st = parseStats({ latestSnapshot: { data: { skills } } });
  assert.ok(st, 'parsed');
  assert.strictEqual(st.combat, 126);
  assert.strictEqual(st.attack, 99);
  assert.strictEqual(parseStats({}), null, 'garbage -> null');
  assert.strictEqual(parseStats({ latestSnapshot: {} }), null, 'empty snapshot -> null');
});

test('parseStats pulls minigame skill levels and activity scores', () => {
  const skills = {};
  const lvls = { attack: 99, strength: 99, defence: 99, ranged: 99, magic: 99, hitpoints: 99, prayer: 99,
    firemaking: 99, runecrafting: 80, fishing: 91, mining: 85, agility: 77 };
  for (const [k, v] of Object.entries(lvls)) skills[k] = { rank: 1, level: v, experience: 13034431 };
  const activities = { wintertodt: { score: 1240, rank: 500 }, soul_wars_zeal: { score: 36, rank: 1000 } };
  const st = parseStats({ latestSnapshot: { data: { skills, activities } }, type: 'regular' });
  assert.strictEqual(st.firemaking, 99);
  assert.strictEqual(st.runecraft, 80);
  assert.strictEqual(st.fishing, 91);
  assert.strictEqual(st.mining, 85);
  assert.strictEqual(st.agility, 77);
  assert.strictEqual(st.kc.wintertodt, 1240, 'activity score lands in the kc map');
  assert.strictEqual(st.combat, 126, 'combat level unchanged by extra skills');
});

test('cacheLookup reports fresh/stale and misses cleanly', () => {
  const stats = { combat: 100 };
  const now = Date.now();
  const cache = {
    'freshname': { fetchedAt: now - 1000, stats },
    'stalename': { fetchedAt: now - CACHE_MS - 1000, stats },
    'broken': { fetchedAt: 'not-a-number', stats },
  };
  assert.strictEqual(cacheLookup({}, 'nobody'), null, 'no entry -> null');
  assert.strictEqual(cacheLookup(cache, ''), null, 'empty rsn -> null');
  assert.strictEqual(cacheLookup(cache, 'broken'), null, 'bad fetchedAt -> null');
  const fresh = cacheLookup(cache, 'FreshName');
  assert.ok(fresh && fresh.fresh === true, 'recent entry is fresh (case-insensitive key)');
  assert.strictEqual(fresh.stats, stats);
  const stale = cacheLookup(cache, 'stalename');
  assert.ok(stale && stale.fresh === false, 'expired entry is stale but still returned');
  assert.strictEqual(stale.stats, stats);
});

test('team board body caps rows at 12 and counts the overflow', () => {
  const rows = Array.from({ length: 15 }, (_, i) => (
    { name: `P${i}`, stats: [100, 90, 90, 90, 90, 90, 90, 90], specs: [], kc: [i], badge: null }
  ));
  const body = buildTeamBoardBody({ activity: 'nex' }, rows, { kcColumns: [{ metric: 'nex', icon: 'nex' }] });
  assert.strictEqual(body.rows.length, 12, 'rows capped at 12');
  assert.strictEqual(body.extraCount, 3, 'overflow counted for the footer');
  assert.strictEqual(body.memberCount, 15, 'member count keeps the full roster');
});

test('shortDisplayName truncates long names', () => {
  assert.strictEqual(shortDisplayName('Staff'), 'Staff');
  assert.ok(shortDisplayName('averylongdisplaynameindeed').endsWith('…'), 'truncates with ellipsis');
});

test('getBadge: manual beats WOM beats role', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const file = path.join(__dirname, '..', 'data', 'badges.json');
  const backup = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  try {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    const u = 'test-user-badge';
    const ironMember = { roles: { cache: new Map([['1558540424048803860', {}]]) } };
    const mainMember = { roles: { cache: new Map([['1558540434652008569', {}]]) } };
    // Role fallback.
    assert.strictEqual(getBadge(u, ironMember, null), 'ironsworn', 'iron sworn role');
    assert.strictEqual(getBadge(u, mainMember, null), 'main', 'unbound role');
    assert.strictEqual(getBadge(u, null, null), null, 'no info, no badge');
    // WOM beats role.
    assert.strictEqual(getBadge(u, mainMember, { accountType: 'hardcore' }), 'hc', 'wom hardcore');
    assert.strictEqual(getBadge(u, ironMember, { accountType: 'ultimate' }), 'ult', 'wom ultimate');
    assert.strictEqual(getBadge(u, null, { accountType: 'ironman' }), 'ironman', 'wom ironman');
    assert.strictEqual(getBadge(u, null, { accountType: 'regular' }), 'main', 'wom regular');
    // Stated (manual) beats everything, per account (badges v2).
    setStatedBadge(u, 'Badge Rsn', 'gim');
    assert.strictEqual(getStatedBadge(u, 'Badge Rsn'), 'gim');
    assert.strictEqual(getBadge(u, ironMember, { accountType: 'hardcore' }, 'Badge Rsn'), 'gim', 'stated wins');
    setStatedBadge(u, 'Badge Rsn', null);
    assert.strictEqual(getStatedBadge(u, 'Badge Rsn'), null, 'cleared');
    assert.strictEqual(getBadge(u, ironMember, null), 'ironsworn', 'back to auto');
  } finally {
    if (backup !== null) fs.writeFileSync(file, backup);
    else if (fs.existsSync(file)) fs.unlinkSync(file);
  }
});

test('team board body carries badge and spec icons as base64', () => {
  const rows = [
    { name: 'Irons', stats: [126, 99, 99, 99, 99, 99, 99, 99], specs: ['bgs', 'voidwaker', 'sgs'], kc: 10, badge: 'ironman' },
    { name: 'Mains', stats: [100, 70, 70, 70, 70, 70, 70, 60], specs: [], kc: null, badge: 'main' },
  ];
  const body = buildTeamBoardBody({ activity: 'nex' }, rows, {});
  assert.strictEqual(typeof body.rows[0].badge, 'string', 'ironman badge ships as base64');
  assert.strictEqual(typeof body.rows[1].badge, 'string', 'main badge ships as base64');
  for (const id of ['bgs', 'voidwaker', 'sgs']) {
    assert.strictEqual(typeof body.specIcons[id], 'string', `${id} icon ships as base64`);
  }
  assert.strictEqual(body.title, 'Nex', 'title is the activity name');
});

test('mutateTeams serializes concurrent mutations (no lost updates)', async () => {
  // Simulate two interleaved read-modify-writes. Without the queue the
  // second write would clobber the first.
  const order = [];
  const slow = mutateTeams(() => {
    order.push('slow-start');
    return new Promise((resolve) => setTimeout(() => {
      order.push('slow-end');
      resolve('slow');
    }, 30));
  });
  const fast = mutateTeams(() => {
    order.push('fast');
    return 'fast';
  });
  const [slowRes, fastRes] = await Promise.all([slow, fast]);
  assert.strictEqual(slowRes, 'slow');
  assert.strictEqual(fastRes, 'fast');
  assert.deepEqual(order, ['slow-start', 'slow-end', 'fast'], 'second waits for first');
});

test('mutateTeams chain survives a failure', async () => {
  await mutateTeams(() => { throw new Error('boom'); }).catch(() => {});
  const res = await mutateTeams(() => 'recovered');
  assert.strictEqual(res, 'recovered', 'queue keeps working after a throw');
});

// ─── Report ───────────────────────────────────────────────────────

console.log('==================================================');

test('settings panel shows Clear All only for staff', () => {
  const memberPayload = settingsPanelPayload('test-user-no-defaults', false);
  const memberIds = panelRows(memberPayload)[1].components.map((b) => b.custom_id);
  assert.ok(!memberIds.includes('team:clearall'), 'no clear-all for members');
  const staffPayload = settingsPanelPayload('test-user-no-defaults', true);
  const staffIds = panelRows(staffPayload)[1].components.map((b) => b.custom_id);
  assert.ok(staffIds.includes('team:clearall'), 'clear-all for staff');
});


test('YAMA_CONTRACTS has four contracts, no emojis', () => {
  const { YAMA_CONTRACTS, contractLabel } = require('../src/teams');
  assert.equal(YAMA_CONTRACTS.length, 4);
  assert.equal(contractLabel('catalyst'), 'Contract of Catalyst Acquisition');
  assert.equal(contractLabel('bogus'), null);
});

test('Yama listing has Set Contract button, others do not', () => {
  const { buildListingComponents } = require('../src/teams');
  const yama = { activity: 'yama', status: 'open', messageId: '123', roles: ['Mage', 'Melee'], roleMode: 'pick', members: {} };
  const yamaIds = buildListingComponents(yama).flatMap((r) => r.components.map((b) => b.toJSON().custom_id));
  assert.ok(yamaIds.some((id) => id.startsWith('team:teamcontract:')), 'yama has contract button');
  const nex = { activity: 'nex', status: 'open', messageId: '123', members: {} };
  const nexIds = buildListingComponents(nex).flatMap((r) => r.components.map((b) => b.toJSON().custom_id));
  assert.ok(!nexIds.some((id) => id.startsWith('team:teamcontract:')), 'nex has no contract button');
});

test('decodePng handles palette (type 3) PNGs', () => {
  const { decodePng, encodePng } = require('../src/cards/party-board');
  const zlib = require('zlib');
  // Build a 2x2 palette PNG by hand: palette [red, green], pixels [0,1,1,0]
  const crcTable = [];
  const deflate = zlib.deflateSync;
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(2, 4); ihdr[8] = 8; ihdr[9] = 3;
  const plte = Buffer.from([255, 0, 0, 0, 255, 0]);
  const raw = Buffer.from([0, 0, 1, 0, 1, 0]); // filter byte + 2 indices, two rows
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('PLTE', plte), chunk('IDAT', deflate(raw)), chunk('IEND', Buffer.alloc(0))]);
  const img = decodePng(png);
  assert.strictEqual(img.w, 2); assert.strictEqual(img.h, 2);
  assert.strictEqual(img.rgba[0], 255); assert.strictEqual(img.rgba[1], 0); // red
  assert.strictEqual(img.rgba[4], 0); assert.strictEqual(img.rgba[5], 255); // green
  assert.ok(encodePng(img.w, img.h, img.rgba).length > 0);
});

test('profile card / leaderboard / clog card render PNGs', () => {
  const { renderProfileCard, renderClogLeaderboard, renderClogCard } = require('../src/cards/party-board');
  const isPng = (b) => Buffer.isBuffer(b) && b.toString('ascii', 1, 4) === 'PNG';
  assert.ok(isPng(renderProfileCard({
    name: 'Test', accountLabel: 'IRONMAN', combat: 100, totalLevel: 1500, totalXp: 50000000,
    quests: { done: 100, total: 170 }, achievements: { done: 200, total: 492 },
    combatTasks: { done: 300, total: 599 }, clog: { done: 500, total: 1717 }, clan: 'Clan',
  })), 'profile card renders');
  assert.ok(isPng(renderClogLeaderboard([
    { name: 'A very long name here', obtained: 912, total: 1717 },
    { name: 'two', obtained: 10, total: 1717 },
  ])), 'leaderboard renders');
  assert.ok(isPng(renderClogCard({ title: 'T: X', obtained: 3, total: 10, items: [{ icon: null, qty: 2 }, { icon: null, qty: 1 }] })), 'clog card renders');
  assert.ok(isPng(renderClogLeaderboard([])), 'empty leaderboard renders');
});

test('!clog command pages cover all clog activities', () => {
  const { clogPageForCommand } = require('../src/cards/showoff');
  assert.deepStrictEqual(clogPageForCommand('cox'), ['Raids', 'Chambers of Xeric']);
  assert.deepStrictEqual(clogPageForCommand('yama'), ['Bosses', 'Yama']);
  // RuneProfile merged the paired wildy bosses into combined pages.
  assert.deepStrictEqual(clogPageForCommand('venenatis'), ['Bosses', 'Venenatis and Spindel']);
  assert.deepStrictEqual(clogPageForCommand('callisto'), ['Bosses', 'Callisto and Artio']);
  assert.deepStrictEqual(clogPageForCommand('vetion'), ['Bosses', "Vet'ion and Calvar'ion"]);
  assert.deepStrictEqual(clogPageForCommand('ba'), ['Minigames', 'Barbarian Assault']);
  assert.strictEqual(clogPageForCommand('wag'), null, 'WAG has no clog page');
});

test('kc coverage: every Wise Old Man kill-count metric is reachable', () => {
  const { ACTIVITIES, kcColumnsForTeam } = require('../src/teams');
  const { KC_KEYS } = require('../src/cards/showoff');
  // Reference list: a live Wise Old Man snapshot, 2026-10-30 (all metrics
  // except collections_logged, which is a count, not a kill count).
  const WOM_METRICS = ["abyssal_sire", "alchemical_hydra", "amoxliatl", "araxxor", "artio", "barrows_chests", "bounty_hunter_hunter", "bounty_hunter_rogue", "brutus", "bryophyta", "callisto", "calvarion", "cerberus", "chambers_of_xeric", "chambers_of_xeric_challenge_mode", "chaos_elemental", "chaos_fanatic", "clue_scrolls_all", "clue_scrolls_beginner", "clue_scrolls_easy", "clue_scrolls_elite", "clue_scrolls_hard", "clue_scrolls_master", "clue_scrolls_medium", "colosseum_glory", "commander_zilyana", "corporeal_beast", "crazy_archaeologist", "dagannoth_prime", "dagannoth_rex", "dagannoth_supreme", "deranged_archaeologist", "doom_of_mokhaiotl", "duke_sucellus", "general_graardor", "giant_mole", "grotesque_guardians", "guardians_of_the_rift", "hespori", "kalphite_queen", "king_black_dragon", "kraken", "kreearra", "kril_tsutsaroth", "last_man_standing", "lunar_chests", "mad_angel", "maggot_king", "mimic", "nex", "nightmare", "obor", "phantom_muspah", "phosanis_nightmare", "pvp_arena", "sarachnis", "scorpia", "scurrius", "shellbane_gryphon", "skotizo", "sol_heredit", "soul_wars_zeal", "spindel", "tempoross", "the_corrupted_gauntlet", "the_fractured_archive", "the_gauntlet", "the_hueycoatl", "the_leviathan", "the_royal_titans", "the_whisperer", "theatre_of_blood", "theatre_of_blood_hard_mode", "thermonuclear_smoke_devil", "tombs_of_amascut", "tombs_of_amascut_expert", "tzkal_zuk", "tztok_jad", "vardorvis", "venenatis", "vetion", "vorkath", "wintertodt", "yama", "zalcano", "zulrah"];
  const covered = new Set();
  for (const key of Object.keys(KC_KEYS)) {
    const cols = ACTIVITIES[key] ? kcColumnsForTeam({ activity: key }) : KC_KEYS[key].cols;
    for (const c of cols) covered.add(c.metric);
  }
  const missing = WOM_METRICS.filter((m) => !covered.has(m));
  assert.deepStrictEqual(missing, [], 'metrics with no !kc command');
});

test('clog coverage: every RuneProfile collection log page is reachable', () => {
  const { CLOG_PAGES } = require('../src/cards/showoff');
  // Reference list: the live RuneProfile collection-log index, 2026-10-30.
  const RP_PAGES = ["Bosses :: Abyssal Sire", "Bosses :: Alchemical Hydra", "Bosses :: Amoxliatl", "Bosses :: Araxxor", "Bosses :: Barrows Chests", "Bosses :: Brutus", "Bosses :: Bryophyta", "Bosses :: Callisto and Artio", "Bosses :: Cerberus", "Bosses :: Chaos Elemental", "Bosses :: Chaos Fanatic", "Bosses :: Commander Zilyana", "Bosses :: Corporeal Beast", "Bosses :: Crazy Archaeologist", "Bosses :: Dagannoth Kings", "Bosses :: Deranged Archaeologist", "Bosses :: Doom of Mokhaiotl", "Bosses :: Duke Sucellus", "Bosses :: The Fight Caves", "Bosses :: Fortis Colosseum", "Bosses :: The Gauntlet", "Bosses :: General Graardor", "Bosses :: Giant Mole", "Bosses :: Grotesque Guardians", "Bosses :: Hespori", "Bosses :: The Hueycoatl", "Bosses :: The Inferno", "Bosses :: Kalphite Queen", "Bosses :: King Black Dragon", "Bosses :: Kraken", "Bosses :: Kree'arra", "Bosses :: K'ril Tsutsaroth", "Bosses :: The Leviathan", "Bosses :: The Mad Angel", "Bosses :: Maggot King", "Bosses :: Moons of Peril", "Bosses :: Nex", "Bosses :: The Nightmare", "Bosses :: Obor", "Bosses :: Phantom Muspah", "Bosses :: Royal Titans", "Bosses :: Sarachnis", "Bosses :: Scorpia", "Bosses :: Scurrius", "Bosses :: Shellbane Gryphon", "Bosses :: Skotizo", "Bosses :: Tempoross", "Bosses :: Thermonuclear Smoke Devil", "Bosses :: Vardorvis", "Bosses :: Venenatis and Spindel", "Bosses :: Vet'ion and Calvar'ion", "Bosses :: Vorkath", "Bosses :: The Whisperer", "Bosses :: Wintertodt", "Bosses :: Yama", "Bosses :: Zalcano", "Bosses :: Zulrah", "Raids :: Chambers of Xeric", "Raids :: The Fractured Archive", "Raids :: Theatre of Blood", "Raids :: Tombs of Amascut", "Clues :: Beginner Treasure Trails", "Clues :: Easy Treasure Trails", "Clues :: Medium Treasure Trails", "Clues :: Hard Treasure Trails", "Clues :: Elite Treasure Trails", "Clues :: Master Treasure Trails", "Clues :: Hard Treasure Trails (Rare)", "Clues :: Elite Treasure Trails (Rare)", "Clues :: Master Treasure Trails (Rare)", "Clues :: Shared Treasure Trail Rewards", "Clues :: Scroll Cases", "Minigames :: Barbarian Assault", "Minigames :: Barracuda Trials", "Minigames :: Brimhaven Agility Arena", "Minigames :: Castle Wars", "Minigames :: Fishing Trawler", "Minigames :: Giants' Foundry", "Minigames :: Gnome Restaurant", "Minigames :: Guardians of the Rift", "Minigames :: Hallowed Sepulchre", "Minigames :: Last Man Standing", "Minigames :: Magic Training Arena", "Minigames :: Mahogany Homes", "Minigames :: Mastering Mixology", "Minigames :: Pest Control", "Minigames :: Rogues' Den", "Minigames :: Shades of Mort'ton", "Minigames :: Soul Wars", "Minigames :: Temple Trekking", "Minigames :: Tithe Farm", "Minigames :: Trouble Brewing", "Minigames :: Vale Totems", "Minigames :: Volcanic Mine", "Other :: Aerial Fishing", "Other :: All Pets", "Other :: Boat Paints", "Other :: Camdozaal", "Other :: Champion's Challenge", "Other :: Chompy Bird Hunting", "Other :: Colossal Wyrm Agility", "Other :: Creature Creation", "Other :: Cyclopes", "Other :: Elder Chaos Druids", "Other :: Forestry", "Other :: Fossil Island Notes", "Other :: Glough's Experiments", "Other :: Hunter Guild", "Other :: Lost Schematics", "Other :: Monkey Backpacks", "Other :: Motherlode Mine", "Other :: My Notes", "Other :: Ocean Encounters", "Other :: Random Events", "Other :: Revenants", "Other :: Rooftop Agility", "Other :: Sailing Miscellaneous", "Other :: Sea Treasures", "Other :: Shayzien Armour", "Other :: Shooting Stars", "Other :: Skilling Pets", "Other :: Slayer", "Other :: Tormented Demons", "Other :: TzHaar", "Other :: Miscellaneous"];
  const have = new Set(Object.values(CLOG_PAGES).map((p) => p[0] + ' :: ' + p[1]));
  const missing = RP_PAGES.filter((p) => !have.has(p));
  assert.deepStrictEqual(missing, [], 'pages with no !clog command');
  const invalid = [...have].filter((p) => !RP_PAGES.includes(p));
  assert.deepStrictEqual(invalid, [], 'page names RuneProfile does not have');
});

test('slash autocomplete filters kc and clog choices', () => {
  const { kcAutocompleteChoices, clogAutocompleteChoices } = require('../src/cards/showoff');
  assert.deepStrictEqual(kcAutocompleteChoices('zulrah'), [{ name: 'Zulrah', value: 'zulrah' }]);
  assert.ok(kcAutocompleteChoices('').length <= 25, 'kc autocomplete respects the 25 cap');
  assert.deepStrictEqual(clogAutocompleteChoices('venenatis'), [{ name: 'Venenatis and Spindel', value: 'venenatis' }]);
  assert.ok(clogAutocompleteChoices('').length <= 25, 'clog autocomplete respects the 25 cap');
});

test('RuneProfile parsers: skills, CA, diaries, clog items', () => {
  const rp = require('../src/cards/runeprofile');
  const sk = rp.parseSkills({ data: [{ name: 'Attack', level: 99 }, { name: 'Hitpoints', level: 92 }] });
  assert.strictEqual(sk.levels.attack, 99);
  assert.strictEqual(sk.levels.hitpoints, 92);
  const ca = rp.parseCombatAchievements({ data: [{ name: 'Easy', completed: 5, total: 10 }, { name: 'Hard', completed: 3, total: 4 }] });
  assert.deepStrictEqual(ca, { done: 8, total: 14 });
  const di = rp.parseDiaries({ data: [{ area: 'Ardougne', tiers: [{ tier: 'Easy', completed: 2, total: 3 }] }, { area: 'Desert', tiers: [{ tier: 'Easy', completed: 1, total: 1 }] }] });
  assert.deepStrictEqual(di, { done: 3, total: 4 });
  const page = rp.parseClogPageItems({ obtained: 2, total: 3, items: [{ id: 1, name: 'A', quantity: 2 }, { id: 'x', name: 'Bad' }] });
  assert.strictEqual(page.items.length, 1);
});

test('KC card renders with WOM boss icon', () => {
  const { renderKcCard, getBossIcon } = require('../src/cards/party-board');
  const icon = getBossIcon('yama');
  assert.ok(icon && icon.w > 0, 'yama WOM icon loads');
  const buf = renderKcCard({ title: 'T: Yama', entries: [{ icon, label: 'Yama', value: '438 KC' }] });
  assert.strictEqual(buf.toString('ascii', 1, 4), 'PNG');
  const noIcon = renderKcCard({ title: 'T: X', entries: [{ icon: null, label: 'Artio', value: '10 KC' }] });
  assert.strictEqual(noIcon.toString('ascii', 1, 4), 'PNG');
});

test('takeActivity folds two-word activities, !kc title clamps', () => {
  const { takeActivity } = require('../src/cards/showoff');
  const args = ['TOA', 'expert', 'TestUser'];
  assert.strictEqual(takeActivity(args, { toa_expert: 1 }), 'toa_expert');
  assert.deepStrictEqual(args, ['TestUser'], 'consumes both words');
  const { fitTitle } = require('../src/cards/party-board');
  const long = 'A very long name here: Tombs of Amascut Normal';
  const out = fitTitle(long, 700);
  assert.ok(out.endsWith('...') && out.length < long.length, 'long title trims');
  assert.strictEqual(fitTitle('TestUser: Yama', 700), 'TestUser: Yama', 'short title untouched');
});

test('wom parseStats leaves missing minigame skills null (not 1)', () => {
  const { parseStats } = require('../src/cards/wom');
  const playerJson = { username: 'x', latestSnapshot: { data: { skills: { attack: { level: 70 }, defence: { level: 65 }, strength: { level: 80 }, ranged: { level: 75 }, prayer: { level: 60 }, magic: { level: 78 }, hitpoints: { level: 70 }, firemaking: { level: 90 } } } } };
  const st = parseStats(playerJson);
  assert.strictEqual(st.firemaking, 90);
  assert.strictEqual(st.runecraft, null, 'missing skill renders as dash, not 1');
});

test('clog index parser dedupes items by id', () => {
  const { parseClogIndex } = require('../src/cards/runeprofile');
  const json = { tabs: [
    { name: 'Bosses', pages: [{ name: 'Yama', items: [{ id: 1, name: 'A' }, { id: 2, name: 'B' }] }] },
    { name: 'Other', pages: [{ name: 'Dup', items: [{ id: 2, name: 'B' }, { id: 3, name: 'C' }] }] },
  ] };
  const out = parseClogIndex(json);
  assert.strictEqual(out.items.length, 3, 'duplicate id collapsed');
  assert.deepStrictEqual(out.items.map((i) => i.id), [1, 2, 3]);
  assert.strictEqual(parseClogIndex({}), null);
  assert.strictEqual(parseClogIndex({ tabs: [] }), null);
});

test('showoff lookups are cache-first: repeats within 24h make no HTTP call', async () => {
  const fs = require('node:fs');
  const wom = require('../src/cards/wom');
  const rp = require('../src/cards/runeprofile');
  const realFetch = globalThis.fetch;
  let calls = 0;
  const skills = { attack: { level: 50 }, defence: { level: 45 }, strength: { level: 55 }, ranged: { level: 40 }, prayer: { level: 44 }, magic: { level: 52 }, hitpoints: { level: 48 } };
  globalThis.fetch = async (url) => {
    calls += 1;
    if (String(url).includes('wiseoldman')) {
      return { status: 200, ok: true, json: async () => ({ username: 'cacheguard', type: 'regular', latestSnapshot: { data: { skills, bosses: {}, activities: {} } } }) };
    }
    return { status: 200, ok: true, json: async () => ({ username: 'cacheguard', collectionLog: { obtained: 5, total: 100 } }) };
  };
  try {
    await wom.getStats('CacheGuard');
    await wom.getStats('CacheGuard');
    await rp.getClogTotal('CacheGuard');
    await rp.getClogTotal('CacheGuard');
    assert.strictEqual(calls, 2, 'one fetch per source; the repeats read the 24h cache');
  } finally {
    globalThis.fetch = realFetch;
    for (const f of ['data/wom-cache-v3.json', 'data/rp-cache-v2.json']) {
      try {
        const c = JSON.parse(fs.readFileSync(f, 'utf8'));
        for (const k of Object.keys(c)) if (k.includes('cacheguard')) delete c[k];
        fs.writeFileSync(f, JSON.stringify(c));
      } catch { /* cache file may not exist yet */ }
    }
  }
});

test('item icon fetcher tries RuneLite static cache by id first', async () => {
  const fs = require('node:fs');
  const { getItemIcon, iconPath } = require('../src/cards/item-icons');
  const { encodePng } = require('../src/cards/party-board');
  const id = 999999001;
  fs.rmSync(iconPath(id), { force: true });
  const tiny = encodePng(2, 2, Buffer.from(new Uint8Array(2 * 2 * 4).fill(255)));
  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url) => {
    seen.push(String(url));
    return { ok: true, status: 200, arrayBuffer: async () => tiny.buffer.slice(tiny.byteOffset, tiny.byteOffset + tiny.byteLength) };
  };
  try {
    const p = await getItemIcon(id, 'Anything');
    assert.ok(p && fs.existsSync(p), 'icon cached to disk');
    assert.ok(seen[0].includes('static.runelite.net/cache/item/icon/999999001.png'), 'RuneLite first');
    assert.strictEqual(seen.length, 1, 'no wiki call when RuneLite answers');
  } finally {
    globalThis.fetch = realFetch;
    fs.rmSync(iconPath(id), { force: true });
  }
});

test('/kc slash payload renders a card; slash commands register', async () => {
  const fs = require('node:fs');
  const so = require('../src/cards/showoff');
  assert.deepStrictEqual(so.commands.map((c) => c.data.name), ['kc', 'clog', 'profile', 'compare', 'skills', 'total', 'gains', 'dry', 'leaderboard']);
  const { commands } = require('../src/commands');
  assert.strictEqual(commands.length, 15, '6 non-showoff commands (27 before the Dec 10, 2026 cleanup retired the ten /setup-* commands into /setup + Repost panels, /poll-close and /calendar-sync into buttons, and merged /strikes + /clear-strikes into /modrecord; /reset-application was retired Dec 9, 2026; /connect and /lore were removed Dec 10, 2026; /modmail was added Dec 10, 2026; /poll was removed entirely Dec 10, 2026; /bounty was removed Dec 10, 2026, contract posting moved to Staff Controls then Owner Controls Dec 11, 2026; /warn and /modrecord were removed Dec 11, 2026 with the strike system; /note was added Dec 11, 2026 — staff notes replace strikes; /activity was added Dec 11, 2026 — the member activity card; /character was added Dec 13, 2026 — the character card + maker, moved here from the OSRS Fitness bot; /character was removed Dec 14, 2026 — owner order, not ready; its module and pet sync stay; the Dec 14, 2026 restructure then removed /setup, /panel-text, /comp-roster, /note, /modmail, /seniority-hold, /unlink, /force-unlink, /roster and /staff-help — every one lives on a button now: Staff Controls, Owner Controls, the /profile card, the /leaderboard Roster view; /pb was retired Dec 16, 2026 - it could never answer, no clan plugin and its flag file never existed; /note returned Dec 19, 2026 at the owner\'s order, rebuilt on the person picker; /comp was added Dec 19, 2026 — the live comp hub; /character returned Dec 21, 2026 on the Dec 19, 2026 ruling — the maker is ready; /poll was rebuilt Dec 30, 2026 at the owner\'s order — the clan poll with the Suggest button and the drawn card) + 9 showoff commands');
  assert.ok(commands.some((c) => c.data.name === 'character'), 'the character command is registered');
  assert.deepStrictEqual(commands.map((c) => c.data.name).sort(),
    ['activity', 'character', 'clog', 'comp', 'compare', 'dry', 'gains', 'help', 'kc', 'leaderboard', 'note', 'poll', 'profile', 'skills', 'total'],
    'exactly the fifteen commands after the Dec 16, 2026 /pb retirement, the Dec 19, 2026 /note return and the /comp addition, the Dec 21, 2026 /character return, and the Dec 30, 2026 /poll rebuild');
  const skills = { attack: { level: 50 }, defence: { level: 45 }, strength: { level: 55 }, ranged: { level: 40 }, prayer: { level: 44 }, magic: { level: 52 }, hitpoints: { level: 48 } };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ status: 200, ok: true, json: async () => ({ username: 'kcpay', type: 'regular', latestSnapshot: { data: { skills, bosses: { yama: { kills: 438 } }, activities: {} } } }), arrayBuffer: async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer });
  try {
    const payload = await so.kcPayload('yama', 'Kc Pay');
    assert.ok(payload.files && payload.files.length === 1, 'kc payload carries one card file');
    const wag = await so.kcPayload('wag', 'Kc Pay');
    assert.ok(/No kill count/.test(wag.content), 'wag explains itself');
  } finally {
    globalThis.fetch = realFetch;
    try {
      const f = 'data/wom-cache-v3.json';
      const c = JSON.parse(fs.readFileSync(f, 'utf8'));
      for (const k of Object.keys(c)) if (k.includes('kc pay')) delete c[k];
      fs.writeFileSync(f, JSON.stringify(c));
    } catch { /* ignore */ }
  }
});

console.log(`Results: ${passed} passed, ${failed} failed`);

test('showoff unlinked payload is one short line plus the Link RSN button', () => {
  const so = require('../src/cards/showoff');
  const p = so.unlinkedPayload();
  assert.strictEqual(p.content, 'No RSN linked yet. Press below to link yours.');
  assert.strictEqual(p.components.length, 1, 'one action row');
  assert.strictEqual(p.components[0].components[0].data.custom_id, 'team:rsn', 'button is the existing Link RSN handler');
});

test('showoff cooldown: one notice per window, shared !/slash bucket', () => {
  const so = require('../src/cards/showoff');
  const uid = 'cooldown-tester';
  assert.strictEqual(so.checkCooldown(uid, 'kc', 1_000_000).wait, 0, 'first use is free');
  so.noteUse(uid, 'kc', 1_000_000);
  const mid = so.checkCooldown(uid, 'kc', 1_004_000);
  assert.strictEqual(mid.wait, 6);
  assert.strictEqual(mid.notify, true, 'first notice fires');
  const again = so.checkCooldown(uid, 'kc', 1_005_000);
  assert.strictEqual(again.notify, false, 'repeat inside window is silent');
  assert.strictEqual(so.checkCooldown(uid, 'kc', 1_010_001).wait, 0, 'window expires');
});

test('wom parseStats drops the -1 unranked sentinel from KC', () => {
  const wom = require('../src/cards/wom');
  const skills = {};
  for (const sk of ['attack','defence','strength','hitpoints','ranged','prayer','magic']) skills[sk] = { level: 99 };
  const player = {
    type: 'ironman',
    latestSnapshot: { data: {
      skills,
      bosses: { yama: { kills: 438 }, the_fractured_archive: { kills: -1 } },
      activities: { wintertodt: { score: 120 } },
    } },
  };
  const stats = wom.parseStats(player);
  assert.strictEqual(stats.kc.yama, 438);
  assert.ok(!('the_fractured_archive' in stats.kc), 'unranked -1 is absent, not -1');
  assert.strictEqual(stats.kc.wintertodt, 120);
});

test('wom parseStats retains EHB, EHP and lastChangedAt from the payload', () => {
  const wom = require('../src/cards/wom');
  const skills = {};
  for (const sk of ['attack','defence','strength','hitpoints','ranged','prayer','magic']) skills[sk] = { level: 99, experience: 13034431, ehp: 100.5 };
  skills.fishing = { level: 80, experience: 1986068 };
  const player = {
    type: 'ironman',
    lastChangedAt: '2026-11-08T04:05:22.000Z',
    latestSnapshot: { data: {
      skills,
      bosses: { yama: { kills: 438, ehb: 91.25 }, the_fractured_archive: { kills: -1, ehb: 3 } },
      activities: { wintertodt: { score: 120 } },
      computed: { ehp: { value: 1234.5 }, ehb: { value: 456.75 } },
    } },
  };
  const stats = wom.parseStats(player);
  assert.strictEqual(stats.ehb.yama, 91.25, 'per-boss EHB kept beside KC');
  assert.ok(!('the_fractured_archive' in stats.ehb), 'unranked boss has no EHB entry, same as KC');
  assert.strictEqual(stats.skills.attack.ehp, 100.5, 'per-skill EHP kept beside XP');
  assert.strictEqual(stats.skills.fishing.ehp, null, 'missing EHP reads null, never a fake number');
  assert.strictEqual(stats.ehpTotal, 1234.5, 'computed EHP total kept');
  assert.strictEqual(stats.ehbTotal, 456.75, 'computed EHB total kept');
  assert.strictEqual(stats.lastChangedAt, '2026-11-08T04:05:22.000Z', 'lastChangedAt kept');
  const bare = wom.parseStats({ type: 'regular', latestSnapshot: { data: { skills } } });
  assert.deepStrictEqual(bare.ehb, {}, 'no boss EHB in payload -> empty map');
  assert.strictEqual(bare.ehpTotal, null, 'no computed totals -> null');
  assert.strictEqual(bare.lastChangedAt, null, 'no lastChangedAt -> null');
});

test('wom cacheLookup: notFound entries go stale on the short TTL', () => {
  const wom = require('../src/cards/wom');
  const now = Date.now();
  const cache = {
    ghost: { fetchedAt: now - 7 * 3600 * 1000, stats: { notFound: true } },
    real: { fetchedAt: now - 7 * 3600 * 1000, stats: { combat: 100 } },
  };
  assert.strictEqual(wom.cacheLookup(cache, 'ghost').fresh, false, 'notFound older than 6h is stale');
  assert.strictEqual(wom.cacheLookup(cache, 'real').fresh, true, 'real stats stay fresh for 24h');
});

test('utils clampDesc caps at the Discord embed limit', () => {
  const { clampDesc } = require('../src/utils');
  assert.strictEqual(clampDesc('short'), 'short');
  const long = clampDesc('x'.repeat(5000));
  assert.strictEqual(long.length, 4096);
  assert.ok(long.endsWith('…'));
  assert.strictEqual(clampDesc(null), null);
});

test('party-board decodePng rejects oversized dimensions', () => {
  const { decodePng } = require('../src/cards/party-board');
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(99999, 0);
  ihdr.writeUInt32BE(10, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(13, 0);
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    lenBuf, Buffer.from('IHDR', 'ascii'), ihdr, Buffer.alloc(4),
  ]);
  assert.throws(() => decodePng(png), /dimensions out of range/);
});

test('seniority rank headers interpolate the role id (no literal placeholders)', () => {
  const sen = require('../src/ranks/seniority');
  for (const [key, ann] of Object.entries(sen.RANK_ANNOUNCEMENTS)) {
    assert.ok(!ann.header.includes('${'), key + ' header must not contain a literal placeholder');
    assert.ok(/<@&\d+>/.test(ann.header), key + ' header carries a role mention');
  }
});

testChain.then(() => {
  console.log(`Results: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
});
