// Member role routing tests (Nov 28, 2026): the Apply panel's two
// buttons, the Ironman / Main tap on both tracks, approval grants,
// the guest-holder block line, role-watch reading the Member role,
// and the Become a Member guards and promotion. Stubs only, no
// Discord connection. These write to data/: run them through the sandbox
// runner (bash tools/run-suites.sh tests), never bare against a live data/.
const assert = require('node:assert');
const config = require('../src/config');
const recruit = require('../src/recruit');
const roleWatch = require('../src/role-watch');
const notInClan = require('../src/not-in-clan');
const tickets = require('../src/tickets');

const R = config.roles;
let passed = 0;
let failed = 0;
async function t(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok - ${name}`); }
  catch (e) { failed += 1; console.log(`  FAIL - ${name}: ${e.message}`); }
}

function roleCache(ids) {
  const m = new Map(ids.map((id) => [id, { id }]));
  const cache = { has: (id) => m.has(id), some: (fn) => [...m.values()].some(fn), get: (id) => m.get(id), keys: () => m.keys() };
  return { cache, m };
}
function memberWith(ids) {
  const { cache, m } = roleCache(ids);
  const log = { added: [], removed: [] };
  return {
    id: 'u1',
    roles: {
      cache,
      add: async (r) => { const id = (r && r.id) || r; log.added.push(id); m.set(id, { id }); },
      remove: async (id) => { log.removed.push(id); m.delete(id); },
    },
    log,
  };
}
function buttonInteraction(customId, roleIds, userId = 'u1') {
  const member = memberWith(roleIds);
  const i = {
    customId, member, user: { id: userId }, guildId: config.guildId, replies: [], modal: null,
    reply: async (p) => { i.replies.push(p); },
    update: async (p) => { i.replies.push(p); },
    showModal: async (m) => { i.modal = m; },
  };
  return i;
}

(async () => {
  console.log('\nApply panel');
  await t('config carries the Member role id', () => {
    assert.strictEqual(R.member, '1576431386410221789');
  });
  await t('panel: two red buttons, exact labels, no emoji; exact embed body', async () => {
    const sent = [];
    const channel = {
      // Unique channel id per run (Dec 16, 2026): panel-store keys its
      // record by channel id, and residue in data/panel-messages.json
      // from earlier direct runs made postOrEdit try to edit a dead
      // message instead of sending a fresh panel.
      id: `chan-panel-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, guild: { name: 'Oath Forsaken' },
      messages: { fetch: async () => null },
      send: async (p) => { sent.push(p); return { id: 'm1' }; },
    };
    // /setup-applications retired Dec 10, 2026: the panel posts via
    // recruit.setupApplications, which /setup dispatches to.
    const { PermissionFlagsBits } = require('discord.js');
    await recruit.setupApplications({
      memberPermissions: { has: (f) => f === PermissionFlagsBits.Administrator },
      deferReply: async () => {}, editReply: async () => {}, channel,
    });
    assert.strictEqual(sent.length, 1);
    const embed = sent[0].embeds[0].toJSON();
    assert.strictEqual(embed.title, '⛧ Clan Application ⛧');
    assert.strictEqual(
      embed.description,
      `<:initiate:1558454896095797259> **Member** - As a member you have access to our full Discord, WOM comps and a personalized profile on our website, and you're an official member in our CC.\n\n` +
      `<:guest:${config.recruit.guestEmojiId}> **Guest** - As a guest you have access to our Discord, you can view our website, and you can guest in our CC.`
    );
    const btns = sent[0].components[0].components.map((b) => b.toJSON());
    assert.deepStrictEqual(btns.map((b) => [b.custom_id, b.label, b.style, b.emoji]), [
      ['apply:type:member', 'Join as Member', 4, undefined],
      ['apply:type:guest', 'Join as Guest', 4, undefined],
    ]);
  });

  console.log('\nPanel block list');
  const ownedBlock = 'You are already a member of the clan.';
  for (const [name, id] of [['Member', R.member], ['Friend of the Clan', R.friend], ['staff', R.staff[0]]]) {
    await t(`${name} is blocked with the member line`, async () => {
      const i = buttonInteraction('apply:type:member', [id]);
      await recruit.handleApplyButton(i);
      assert.strictEqual(i.replies[0].content, ownedBlock);
    });
  }
  await t('Guest holder gets the Become a Member line with a real channel mention', async () => {
    const i = buttonInteraction('apply:type:member', [R.guest, R.iron]);
    await recruit.handleApplyButton(i);
    assert.strictEqual(i.replies[0].content,
      `You already have the Guest role. To join the clan, press Become a Member in <#${config.tickets.panelChannelId}>.`);
  });
  await t('Guest who also holds Member gets the member line', async () => {
    const i = buttonInteraction('apply:type:guest', [R.guest, R.member]);
    await recruit.handleApplyButton(i);
    assert.strictEqual(i.replies[0].content, ownedBlock);
  });
  for (const [name, id] of [['Iron Sworn', R.iron], ['Unbound', R.main]]) {
    await t(`${name} alone no longer blocks the panel`, async () => {
      recruit.pendingApps.clear();
      const i = buttonInteraction('apply:type:member', [id], 'blk-' + name);
      await recruit.handleApplyButton(i);
      assert.strictEqual(i.replies[0].content, 'What game mode do you play?');
    });
  }

  console.log('\nIronman / Main routing');
  await t('member button stages the pick and shows the existing screen', async () => {
    recruit.pendingApps.clear();
    const i = buttonInteraction('apply:type:member', [], 'm-1');
    await recruit.handleApplyButton(i);
    assert.strictEqual(i.replies[0].content, 'What game mode do you play?');
    const ids = i.replies[0].components[0].components.map((b) => b.toJSON());
    assert.deepStrictEqual(ids.map((b) => [b.custom_id, b.label, b.style]),
      [[ 'apply:pickkind:ironman', 'Ironman', 2 ], [ 'apply:pickkind:main', 'Main', 2 ]]);
    assert.strictEqual(recruit.pendingApps.get('m-1').type, 'member');
  });
  await t('member + Main tap: type becomes main, modal is the Main application', async () => {
    recruit.pendingApps.clear();
    await recruit.handleApplyButton(buttonInteraction('apply:type:member', [], 'm-2'));
    const i = buttonInteraction('apply:pickkind:main', [], 'm-2');
    await recruit.handleApplyButton(i);
    assert.strictEqual(recruit.pendingApps.get('m-2').type, 'main');
    assert.strictEqual(i.modal.toJSON().title, 'Main Application');
    assert.strictEqual(i.modal.toJSON().custom_id, 'apply:modal:main:none');
  });
  await t('member + Ironman tap: type becomes iron, kind-of-iron screen, then Ironman modal', async () => {
    recruit.pendingApps.clear();
    await recruit.handleApplyButton(buttonInteraction('apply:type:member', [], 'm-3'));
    const i = buttonInteraction('apply:pickkind:ironman', [], 'm-3');
    await recruit.handleApplyButton(i);
    assert.strictEqual(recruit.pendingApps.get('m-3').type, 'iron');
    assert.strictEqual(i.replies[0].content, 'What kind of iron are you?');
    const j = buttonInteraction('apply:pick:hc', [], 'm-3');
    await recruit.handleApplyButton(j);
    assert.strictEqual(j.modal.toJSON().title, 'Ironman Application');
  });
  await t('guest + Main tap keeps type guest and remembers main for the label', async () => {
    recruit.pendingApps.clear();
    await recruit.handleApplyButton(buttonInteraction('apply:type:guest', [], 'g-1'));
    const i = buttonInteraction('apply:pickkind:main', [], 'g-1');
    await recruit.handleApplyButton(i);
    const p = recruit.pendingApps.get('g-1');
    assert.strictEqual(p.type, 'guest');
    assert.strictEqual(p.gameMode, 'main');
    assert.strictEqual(i.modal.toJSON().title, 'Guest Application');
  });
  await t('guest + Ironman tap remembers iron', async () => {
    recruit.pendingApps.clear();
    await recruit.handleApplyButton(buttonInteraction('apply:type:guest', [], 'g-2'));
    await recruit.handleApplyButton(buttonInteraction('apply:pickkind:ironman', [], 'g-2'));
    await recruit.handleApplyButton(buttonInteraction('apply:pick:auto', [], 'g-2'));
    const p = recruit.pendingApps.get('g-2');
    assert.strictEqual(p.type, 'guest');
    assert.strictEqual(p.gameMode, 'iron');
  });
  await t('gameModeOf: member types carry it, guests need the staged pick', () => {
    assert.strictEqual(recruit.gameModeOf('iron', null), 'iron');
    assert.strictEqual(recruit.gameModeOf('main', null), 'main');
    assert.strictEqual(recruit.gameModeOf('guest', { gameMode: 'main' }), 'main');
    assert.strictEqual(recruit.gameModeOf('guest', null), null);
  });
  await t('old Apply as Ironman / Apply as Main buttons still route', async () => {
    recruit.pendingApps.clear();
    const a = buttonInteraction('apply:type:iron', [], 'o-1');
    await recruit.handleApplyButton(a);
    assert.strictEqual(a.replies[0].content, 'What kind of iron are you?');
    const b = buttonInteraction('apply:type:main', [], 'o-2');
    await recruit.handleApplyButton(b);
    assert.strictEqual(b.modal.toJSON().title, 'Main Application');
  });

  console.log('\nApproval grants');
  function approveInteraction(type, answers) {
    const store = require('../src/store');
    const target = memberWith([R.guest === undefined ? 'x' : 'none']);
    const added = target.log.added;
    const posts = [];
    const thread = {
      id: 'th-' + type + Math.random(), name: 'App', isThread: () => true,
      setName: async () => {}, setLocked: async () => {}, setArchived: async () => {},
      fetchStarterMessage: async () => null, send: async () => {},
    };
    const guild = {
      id: 'g-approve', channels: { cache: { get: () => ({ send: async (p) => { posts.push(p); } }) } },
      members: { fetch: async () => target },
      roles: { cache: { get: (id) => (id === config.roles.oathForsakersId ? { id } : null) } },
    };
    store.setApplicationAnswers(guild.id, 'u-approve', answers);
    const i = {
      customId: `apply:approve:u-approve:${type}:none`, guildId: guild.id, guild, channel: thread,
      user: { id: 'staff1', tag: 'staff#1' }, client: { guilds: { cache: new Map() } },
      member: { roles: { cache: roleCache([R.staff[0]]).cache } },
      memberPermissions: { has: () => true },
      deferReply: async () => {}, editReply: async () => {}, reply: async () => {},
    };
    return { i, added, target };
  }
  await t('member approval: Member + label + Initiate + Oath Forsakers', async () => {
    const { i, added } = approveInteraction('iron', { rsn: '', nickname: '', gameMode: 'iron' });
    await recruit.handleApplyButton(i);
    assert.ok(added.includes(R.member), 'Member');
    assert.ok(added.includes(R.iron), 'Iron Sworn label');
    assert.ok(!added.includes(R.guest), 'no Guest');
    assert.ok(added.includes(config.seniorityRanks.find((r) => r.minMonths === 0).roleId), 'Initiate');
    assert.ok(added.includes(config.roles.oathForsakersId), 'Oath Forsakers');
  });
  await t('main member approval: Member + Unbound', async () => {
    const { i, added } = approveInteraction('main', { rsn: '', nickname: '', gameMode: 'main' });
    await recruit.handleApplyButton(i);
    assert.ok(added.includes(R.member) && added.includes(R.main) && !added.includes(R.iron));
  });
  for (const [mode, label, other] of [['iron', R.iron, R.main], ['main', R.main, R.iron]]) {
    await t(`guest approval (${mode}): Guest + label + Oath Forsakers, no Member, no Initiate`, async () => {
      const { i, added } = approveInteraction('guest', { rsn: '', nickname: '', gameMode: mode });
      await recruit.handleApplyButton(i);
      assert.deepStrictEqual(added.sort(), [R.guest, label, config.roles.oathForsakersId].sort());
      assert.ok(!added.includes(other));
    });
  }
  await t('guest approval with no recorded pick grants Guest + Oath Forsakers', async () => {
    const { i, added } = approveInteraction('guest', { rsn: '', nickname: '' });
    await recruit.handleApplyButton(i);
    assert.deepStrictEqual(added.sort(), [R.guest, config.roles.oathForsakersId].sort());
  });

  console.log('\nRole watch and not-in-clan');
  const cls = (standing, ids) => roleWatch.classify({ standing, roleIds: new Set(ids), isBot: false });
  await t('recorded guest holding Iron Sworn or Unbound never promotes', () => {
    assert.strictEqual(cls('guest', [R.guest, R.iron]), null);
    assert.strictEqual(cls('guest', [R.guest, R.main]), null);
  });
  await t('recorded guest gaining Member promotes (manual fallback)', () => {
    assert.strictEqual(cls('guest', [R.guest, R.iron, R.member]), 'promote');
  });
  await t('recorded member holding Member (with a label) is consistent', () => {
    assert.strictEqual(cls('member', [R.member, R.iron]), null);
  });
  await t('record already written by the button: Member + member standing does nothing', () => {
    assert.strictEqual(cls('member', [R.member, R.main]), null);
  });
  await t('recorded member holding only a label reads as a lost member role', () => {
    assert.strictEqual(cls('member', [R.iron]), 'demotion');
    assert.strictEqual(cls('member', [R.guest, R.iron]), 'demote');
  });
  await t('no record + Member flags; no record + label only does not', () => {
    assert.strictEqual(cls(null, [R.member]), 'norecord');
    assert.strictEqual(cls(null, [R.iron]), null);
  });
  await t('standing record + Friend and no access role flags as friend; Friend with an access role or no record does not', () => {
    assert.strictEqual(cls('guest', [R.friend]), 'friend');
    assert.strictEqual(cls('member', [R.friend]), 'friend');
    assert.strictEqual(cls('guest', [R.friend, R.guest]), null);
    assert.strictEqual(cls('member', [R.friend, R.member]), null);
    assert.strictEqual(cls(null, [R.friend]), null);
  });
  await t('access roles are Member and Guest only', () => {
    assert.deepStrictEqual(roleWatch.MEMBER_ROLE_IDS, [R.member]);
    assert.ok(!roleWatch.ACCESS_ROLE_IDS.includes(R.iron) && !roleWatch.ACCESS_ROLE_IDS.includes(R.main));
  });
  await t('not-in-clan: Member counts as standing, labels do not', () => {
    const ids = notInClan.standingRoleIds();
    assert.ok(ids.has(R.member) && ids.has(R.guest) && ids.has(R.friend));
    assert.ok(!ids.has(R.iron) && !ids.has(R.main));
    const marker = config.roles.notInClanYetId;
    assert.strictEqual(notInClan.shouldRemoveMarker({ isBot: false, roleIds: new Set([marker, R.member]) }), true);
    assert.strictEqual(notInClan.shouldRemoveMarker({ isBot: false, roleIds: new Set([marker, R.iron]) }), false);
  });

  console.log('\nBecome a Member');
  function ticketInteraction(customId, roleIds, values) {
    const member = memberWith(roleIds);
    const posts = [];
    const guildRoles = new Map([R.member, R.iron, R.main, R.guest].map((id) => [id, { id }]));
    const i = {
      customId, member, values, user: { id: 'u-tix' }, replies: [], posts,
      guild: {
        id: 'g-tix', roles: { cache: { get: (id) => guildRoles.get(id) } },
        channels: { cache: { get: () => ({ send: async (p) => { posts.push(p); } }) } },
      },
      reply: async (p) => { i.replies.push(p); },
      update: async (p) => { i.replies.push(p); },
      deferReply: async () => {}, deferUpdate: async () => {},
      editReply: async (p) => { i.replies.push(p); },
    };
    return i;
  }
  // The picker asks the clan application's two questions (merge
  // session 2 step 6, Dec 20, 2026): game mode first, then the kind
  // of iron for an Ironman tap, with recruit's own labels.
  const ids = (p) => p.components.map((r) => r.toJSON().components.map((b) => [b.custom_id, b.label]));
  await t('labelled guest is NOT told they are a member (game mode question opens)', async () => {
    const i = ticketInteraction('ticket:create:member', [R.guest, R.iron]);
    await tickets.handleTicketButton(i);
    assert.strictEqual(i.replies[0].content, 'What game mode do you play?');
    assert.deepStrictEqual(ids(i.replies[0]), [[['member:kind:ironman', 'Ironman'], ['member:kind:main', 'Main']]]);
    assert.strictEqual(i.replies[0].ephemeral, true);
  });
  await t('the picker questions are recruit\'s own wording and options', async () => {
    const same = (a, b) => assert.deepStrictEqual(
      a.components.map((r) => r.toJSON().components.map((c) => [c.label, c.emoji && c.emoji.name, c.style])),
      b.components.map((r) => r.toJSON().components.map((c) => [c.label, c.emoji && c.emoji.name, c.style])));
    const door = ticketInteraction('ticket:create:member', [R.guest]);
    await tickets.handleTicketButton(door);
    same(door.replies[0], recruit.guestKindPayload());
    const iron = ticketInteraction('member:kind:ironman', [R.guest]);
    await tickets.handleMemberButton(iron);
    assert.strictEqual(iron.replies[0].content, 'What kind of iron are you?');
    assert.strictEqual(iron.replies[0].content, recruit.modePickPayload().content);
    same(iron.replies[0], recruit.modePickPayload());
    assert.deepStrictEqual(ids(iron.replies[0]), [
      [['member:pick:ironman', 'Ironman'], ['member:pick:hc', 'Hardcore Ironman'], ['member:pick:ult', 'Ultimate Ironman']],
      [['member:pick:gim', 'Group Ironman'], ['member:pick:ugim', 'Unranked Group Ironman'], ['member:pick:hcgim', 'Hardcore Group Ironman'], ['member:pick:auto', 'Not sure']],
    ]);
    assert.strictEqual(iron.member.log.added.length, 0, 'the iron question changes no roles');
  });
  await t('a crafted pick outside the iron options does nothing', async () => {
    for (const id of ['member:pick:main', 'member:pick:bogus', 'member:kind:bogus']) {
      const i = ticketInteraction(id, [R.guest]);
      await tickets.handleMemberButton(i);
      assert.strictEqual(i.replies.length, 0, id);
      assert.strictEqual(i.member.log.added.length, 0, id);
    }
  });
  await t('a menu left from the old one-step picker sends them back to the button', async () => {
    const i = ticketInteraction('member:select', [R.guest], ['iron']);
    await tickets.handleMemberSelect(i);
    assert.strictEqual(i.replies[0].content, 'That pick timed out. Press Become a Member and pick again.');
    assert.strictEqual(i.member.log.added.length, 0);
  });
  await t('holding Member is told they are already a member', async () => {
    const i = ticketInteraction('ticket:create:member', [R.guest, R.member]);
    await tickets.handleTicketButton(i);
    assert.strictEqual(i.replies[0].content, 'You are already a member of the clan.');
  });
  // The finished pick: Main is one tap, an iron is the kind-of-iron tap.
  const pickId = (pick) => (pick === 'iron' ? 'member:pick:ironman' : 'member:kind:main');
  await t('pick guard reads Member too', async () => {
    const i = ticketInteraction(pickId('iron'), [R.member]);
    await tickets.handleMemberButton(i);
    assert.strictEqual(i.replies[0].content, 'You are already a member of the clan.');
  });
  for (const [pick, held, want, drop] of [
    ['iron', [R.guest, R.main], R.iron, R.main],
    ['main', [R.guest, R.main], R.main, R.iron],
    ['main', [R.guest], R.main, R.iron],
  ]) {
    await t(`promotion (${pick}, held ${held.length - 1 ? 'other label' : 'no label'}): Member on, Guest off, label follows, Initiate on`, async () => {
      const i = ticketInteraction(pickId(pick), held);
      await tickets.handleMemberButton(i);
      const { added, removed } = i.member.log;
      const initiate = config.seniorityRanks.find((r) => r.minMonths === 0).roleId;
      assert.ok(added.includes(R.member), 'Member on');
      assert.ok(removed.includes(R.guest), 'Guest off');
      assert.ok(i.member.roles.cache.has(want), 'label held');
      assert.ok(!i.member.roles.cache.has(drop), 'other label off');
      assert.ok(added.includes(initiate), 'Initiate on');
      assert.ok(!added.includes(config.roles.oathForsakersId), 'Oath Forsakers untouched');
      assert.ok(!removed.includes(config.roles.oathForsakersId), 'Oath Forsakers untouched');
    });
  }
  await t('Friend holder is NOT gated out (game mode question opens)', async () => {
    const i = ticketInteraction('ticket:create:member', [R.friend]);
    await tickets.handleTicketButton(i);
    assert.strictEqual(i.replies[0].content, 'What game mode do you play?');
  });
  await t('holding neither Guest nor Friend is gated out', async () => {
    const i = ticketInteraction('ticket:create:member', [R.iron]);
    await tickets.handleTicketButton(i);
    assert.strictEqual(i.replies[0].content, 'This is for guests looking to join. Apply first if you have not.');
  });
  await t('promotion from Friend: Member on, Friend off, label + Initiate on, standing recorded', async () => {
    const store = require('../src/store');
    const i = ticketInteraction(pickId('iron'), [R.friend]);
    await tickets.handleMemberButton(i);
    const { added, removed } = i.member.log;
    const initiate = config.seniorityRanks.find((r) => r.minMonths === 0).roleId;
    assert.ok(added.includes(R.member), 'Member on');
    assert.ok(removed.includes(R.friend), 'Friend off');
    assert.ok(i.member.roles.cache.has(R.iron), 'label held');
    assert.ok(added.includes(initiate), 'Initiate on');
    const rec = store.getMembership('g-tix')[i.member.id];
    assert.strictEqual(rec && rec.standing, 'member');
  });
  await t('all three Become-a-Member gates read the Guest-or-Friend helper', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'tickets.js'), 'utf8');
    assert.strictEqual((src.match(/!holdsGuestOrFriend\(member, types\)/g) || []).length, 3);
    assert.ok(!/!member\.roles\.cache\.has\(types\.guest\.roleId\)/.test(src), 'no raw guest-only gate left');
  });
  await t('promotion queues the CC checklist entry and records member standing', async () => {
    const store = require('../src/store');
    const i = ticketInteraction(pickId('iron'), [R.guest, R.iron]);
    await tickets.handleMemberButton(i);
    const rec = store.getMembership('g-tix')[i.member.id];
    assert.strictEqual(rec && rec.standing, 'member');
    const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'tickets.js'), 'utf8');
    // Session 2 (classes 2/6): the entry resolves both ranks - the
    // held rank and the ladder's real bottom rung - instead of the
    // old hardcoded 'None' -> 'Initiate' literals.
    assert.ok(src.includes('bottomRankEntry()') && src.includes('heldRankShortOf(member)'), 'entry resolves its ranks');
    assert.ok(!/addCcEntry\(guild, member\.id, 'None', 'Initiate'\)/.test(src), 'no hardcoded rank pair left');
  });

  console.log('\nBecome a Member: the pick\'s writes');
  // The same gameMode and per-RSN badge writes recruit's flow makes:
  // gameMode on the application record, the badge on the record's
  // names, the badge stated per linked RSN; 'main' for Main and no
  // stated badge for "Not sure".
  async function promoteWithRecord(userId, taps) {
    const store = require('../src/store');
    const teams = require('../src/teams');
    const rsn = `Fake Rsn ${userId.slice(-4)}`;
    teams.addRsn(userId, rsn);
    store.setApplicationAnswers('g-tix', userId, {
      rsn, gameMode: null, prelink: { names: [{ name: rsn, badge: null }], linkState: 'typed', dropped: [] },
    });
    let last = null;
    for (const id of taps) {
      last = ticketInteraction(id, [R.guest]);
      last.member.id = userId; last.user.id = userId;
      await tickets.handleMemberButton(last);
    }
    return { rsn, i: last, rec: store.getApplicationAnswers('g-tix', userId), badge: teams.getStatedBadge(userId, rsn) };
  }
  for (const [label, taps, gameMode, badge] of [
    ['Main', ['member:kind:main'], 'main', 'main'],
    ['Hardcore Ironman', ['member:kind:ironman', 'member:pick:hc'], 'iron', 'hc'],
    ['Not sure', ['member:kind:ironman', 'member:pick:auto'], 'iron', null],
  ]) {
    await t(`${label}: RSN confirm, then gameMode ${gameMode} and badge ${badge} written`, async () => {
      const userId = `u-pick-${gameMode}-${badge}-${Date.now() % 100000}`;
      const { rsn, i, rec, badge: stated } = await promoteWithRecord(userId, [...taps, 'member:confirm']);
      assert.match(i.replies[i.replies.length - 1].content, /^Welcome aboard!/);
      assert.strictEqual(rec.gameMode, gameMode);
      assert.deepStrictEqual(rec.prelink.names, [{ name: rsn, badge }]);
      assert.strictEqual(stated || null, badge);
    });
  }
  await t('RSN confirm shows the name on file before anything changes', async () => {
    const userId = `u-pick-confirm-${Date.now() % 100000}`;
    const { rsn, i, rec } = await promoteWithRecord(userId, ['member:kind:ironman', 'member:pick:ult']);
    assert.strictEqual(i.replies[0].content, `Joining as ${config.recruit.types.iron.label}. Your RSN on file is **${rsn}**. Is that still your name?`);
    assert.strictEqual(i.member.log.added.length, 0, 'no role yet');
    assert.strictEqual(rec.gameMode, null, 'nothing written before the confirm');
  });
  await t('a failed promotion writes no gameMode or badge', async () => {
    const store = require('../src/store');
    const teams = require('../src/teams');
    const userId = `u-pick-fail-${Date.now() % 100000}`;
    const rsn = 'Fake Rsn Fail';
    teams.addRsn(userId, rsn);
    store.setApplicationAnswers('g-tix', userId, { rsn, gameMode: null, prelink: { names: [{ name: rsn, badge: null }], linkState: 'typed', dropped: [] } });
    const i = ticketInteraction('member:pick:gim', [R.guest]);
    i.member.id = userId; i.user.id = userId;
    i.member.roles.add = async () => { throw new Error('Missing Permissions (injected)'); };
    i.client = {};
    await tickets.handleMemberButton(i);
    const confirm = ticketInteraction('member:confirm', [R.guest]);
    confirm.member.id = userId; confirm.user.id = userId;
    confirm.member.roles.add = async () => { throw new Error('Missing Permissions (injected)'); };
    confirm.client = {};
    await tickets.handleMemberButton(confirm);
    assert.ok(!JSON.stringify(confirm.replies).includes('Welcome aboard'));
    assert.strictEqual(store.getApplicationAnswers('g-tix', userId).gameMode, null);
    assert.strictEqual(teams.getStatedBadge(userId, rsn) || null, null);
  });

  console.log('\nGates');
  await t('bounty / bump / suggestions gates list Member + Friend, not the labels', () => {
    const fs = require('fs');
    const read = (f) => fs.readFileSync(require('path').join(__dirname, '..', 'src', f), 'utf8');
    for (const f of ['bounty.js', 'bump-tool.js', 'suggestions.js']) {
      const src = read(f);
      assert.ok(/config\.roles\.member, config\.roles\.friend/.test(src), f);
      assert.ok(!/config\.roles\.(iron|main)\b/.test(src), `${f} still reads a label`);
    }
    // (launch-countdown.js carried the same assertion until the
    // module was deleted, Dec 15, 2026, deep review §4.)
  });

  console.log(`\nResults: ${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
})();
