// Logic smoke suite: everything that acts on people or writes data,
// plus every exact-wording check. Membership standing and holds,
// seniority sync, RSN links and the staff link panel, website
// controls, leaver cleanup, WOM sync alerts, role watch and the role
// sync panel, sync-settled, the application pre-link flow, card
// Refresh charge rules, the help menu copy, the /total fixture block
// and the approval skills-card block.
//
// What this suite touches (be exact, nothing is hidden):
//   READS   src/ and config.json of the tree it sits in.
//   WRITES  data/*.json in THAT tree: membership.json, rsn-links.json,
//           cc-checklist.json, seniority-assigned.json,
//           seniority-holds.json, tenure.json, sync-settled.json,
//           cleanup-cases.json, departed.json, luck-tuning.json and
//           more, always with fake 99000... ids. Scratch folders go
//           under the OS temp dir. Several sections still snapshot
//           and restore the files they touch; in the sandbox that is
//           belt and braces, since the whole tree is thrown away.
//   POSTS   nothing to Discord (fake guilds, members and threads).
//
// It must NEVER run against a live data/ folder. It refuses to start
// unless data/.smoke-sandbox exists, which only tools/run-suites.sh
// creates, in a throwaway copy of src/ + tools/ with fixture data:
//   bash tools/run-suites.sh logic
// Killing a run mid-way leaves nothing real damaged: the runner also
// checksums the real data/ before and after and fails if it moved.
//
const fs = require('fs');
const path = require('path');
const DATA_GUARD = path.join(__dirname, '..', 'data');
if (!fs.existsSync(path.join(DATA_GUARD, '.smoke-sandbox'))) {
  console.error('SMOKE LOGIC: refusing to run: ' + DATA_GUARD + ' is not a sandbox (no .smoke-sandbox marker).\n'
    + 'This suite writes data files. Run it through tools/run-suites.sh.');
  process.exit(2);
}
const S = require(path.join(__dirname, '..', 'src', 'cards', 'showoff.js'));
const DATA = path.join(__dirname, '..', 'data');
// Fixtures are derived from the bot's own data files at runtime:
// the smoke runs against live caches, and the repo carries no real
// account names or user IDs. OWNER is a linked user with at least
// two accounts whose types are stated; PRIMARY is the account most
// sections render; ALT is another of the owner's accounts; OTHER is
// a second linked user; PARTNER is that user's account (compare
// partner and name-lookup target); SPACED is an account whose name
// contains a space.
const T = require(path.join(__dirname, '..', 'src', 'teams.js'));
const RL = require(path.join(__dirname, '..', 'src', 'rsn-links.js'));
const GD = require(path.join(__dirname, '..', 'src', 'guide', 'guide.js'));
const L = require(path.join(__dirname, '..', 'src', 'cards', 'luck.js'));
function readDataJson(name) {
  try { return JSON.parse(fs.readFileSync(path.join(DATA, name), 'utf8')); } catch { return null; }
}
const linksFile = readDataJson('rsn-links.json') || {};
const gainsFile = readDataJson('wom-gains.json') || {};
function linkedRsns(uid) {
  try { const e = RL.getRsnEntry(uid); return (e && e.rsns) || []; } catch { return []; }
}
function pickFixtures() {
  const uids = Object.keys(linksFile);
  let owner = null;
  for (const uid of uids) {
    const rsns = linkedRsns(uid);
    if (rsns.length < 2) continue;
    const stated = rsns.filter((r) => T.getStatedBadge(uid, r));
    if (stated.length < 2) continue;
    const primary = stated.find((r) => {
      const g = gainsFile[String(r).toLowerCase()];
      return g && g.week && g.year && !S.isCold(r);
    });
    if (!primary) continue;
    owner = { uid, primary, alt: stated.find((r) => r !== primary) };
    break;
  }
  let other = null;
  for (const uid of uids) {
    if (owner && uid === owner.uid) continue;
    const rsns = linkedRsns(uid);
    if (!rsns.length) continue;
    const first = rsns[0];
    if (T.getStatedBadge(uid, first) && !S.isCold(first)) { other = { uid, primary: first }; break; }
  }
  if (!owner || !other) return null;
  const spaced = [owner.alt, other.primary, owner.primary].find((r) => r && r.includes(' ')) || owner.primary;
  return { OWNER_ID: owner.uid, PRIMARY: owner.primary, ALT: owner.alt,
    OTHER_ID: other.uid, PARTNER: other.primary, SPACED: spaced };
}
const FX = pickFixtures();
if (!FX) { console.error('SMOKE FIXTURES: could not derive linked test accounts from the data files'); process.exit(1); }
const OWNER = FX.OWNER_ID;
const OTHER_USER = FX.OTHER_ID;
const PRIMARY = FX.PRIMARY;
const ALT = FX.ALT;
const PARTNER = FX.PARTNER;
const SPACED = FX.SPACED;
let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; fails.push(name); console.log('FAIL', name, extra || ''); }
}
function compsOf(payload) {
  let rows = payload.components || [];
  // Card style: buttons ride inside the one container; read its rows.
  if (rows.length === 1 && rows[0] && rows[0].toJSON && rows[0].toJSON().type === 17) {
    rows = rows[0].toJSON().components.filter((x) => x.type === 1);
    return rows.map((j) => (j.components || []).map((c) => ({
      id: c.custom_id || '', label: c.label || c.placeholder || '', style: c.style, url: c.url || '',
    })));
  }
  return rows.map((r) => {
    const j = r.toJSON ? r.toJSON() : r;
    return (j.components || []).map((c) => ({
      id: c.custom_id || '', label: c.label || c.placeholder || '', style: c.style,
    }));
  });
}
function textsOf(payload) {
  const rows = payload.components || [];
  if (rows.length === 1 && rows[0] && rows[0].toJSON) {
    return rows[0].toJSON().components.filter((x) => x.type === 10).map((x) => x.content).join('\n');
  }
  return '';
}
function flat(p) { return compsOf(p).flat(); }
function pickOptionCount(payload, prefix) {
  for (const row of (payload && payload.components) || []) {
    const j = row.toJSON ? row.toJSON() : row;
    for (const c of j.components || []) {
      if ((c.custom_id || '').startsWith(prefix)) return (c.options || []).length;
    }
  }
  return 0;
}
// Ground truth for the dry category buttons: a category holds
// units for this account when its Full clog page renders a
// drill-in picker with at least one page on it.
async function dryCatsWithUnits(rsn) {
  const cats = [];
  for (const c of ['Bosses', 'Clues', 'Minigames', 'Other']) {
    const p = await S.dryListPayload(rsn, null, 'full', c);
    if (p && p.files && pickOptionCount(p, 'drypick:') > 0) cats.push(c);
  }
  return cats;
}
function fakeIx(customId, messageComponents, userId) {
  const ix = {
    customId, user: { id: userId || OWNER },
    message: { components: messageComponents || [] },
    last: null, replied: null,
    update: async (msg) => { ix.last = msg; },
    reply: async (msg) => { ix.replied = msg; },
  };
  return ix;
}
const hasFile = (p) => !!(p && p.files && p.files[0]);
const timings = [];
async function t(name, fn, needFile = true) {
  let p = null, threw = null;
  const started = Date.now();
  try { p = await fn(); } catch (e) { threw = e; }
  timings.push({ name, ms: Date.now() - started });
  ok(name, !threw && (needFile ? hasFile(p) : (hasFile(p) || typeof (p && p.content) === 'string')),
    threw ? threw.message : (p && p.content ? String(p.content).slice(0, 100) : 'no file/content'));
  return p;
}


// Offline guard (set by tools/run-suites.sh as SMOKE_OFFLINE=1): the
// sandboxed suites run on fixture data only, so any request to a host
// other than the local card stub fails at once instead of reaching
// RuneProfile / Wise Old Man. Without it a cold fixture name queues
// behind RuneProfile's 2.5 s request pacing and one section can wait
// minutes on live 404s. A direct run in the bot container leaves it
// unset and behaves exactly as before.
if (process.env.SMOKE_OFFLINE === '1') {
  const realFetch = global.fetch;
  global.fetch = (url, opts) => {
    const u = String(url && url.url ? url.url : url);
    if (/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(u)) return realFetch(url, opts);
    // /profile shows the website's own card, so the offline run serves a real picture for it.
    if (/\/members\/[^/]+-card\.png$/.test(u)) {
      return Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13]).buffer });
    }
    return Promise.reject(new TypeError('smoke offline: blocked ' + u.slice(0, 80)));
  };
}

// Per-section timing: sec() closes the previous section with its
// wall time and opens the next, so slow sections show in the log.
let secName = null, secStart = 0;
const secTimes = [];
function sec(name) {
  const now = Date.now();
  if (secName) {
    secTimes.push({ name: secName, ms: now - secStart });
    console.log(`SECTION-TIME ${secName}: ${now - secStart}ms`);
  }
  secName = name; secStart = now;
}
(async () => {
  sec('Q. luck tuning file');
  // ── Q. Luck tuning file (Nov 4, 2026): the rate
  // factors, pet exemptions, and unscored list read from
  // data/luck-tuning.json at load. A present file applies
  // (rateScale merges over the defaults); a malformed or
  // absent file falls back to the built-in defaults and
  // never throws. The live file is restored byte-for-byte
  // afterwards.
  {
    const RAW = require(path.join(__dirname, '..', 'src', 'cards', 'luck-data.json'));
    const rawRate = (id) => RAW.items[String(id)].sources[0].rate;
    const luckPath = path.join(__dirname, '..', 'src', 'cards', 'luck.js');
    const tunePath = path.join(DATA, 'luck-tuning.json');
    const row = (rep, name) => rep && rep.missing.find((m) => m.name === name);
    const hornOf = (mod) => row(mod.dryReport(
      { yama: 438 }, [{ id: 30759, quantity: 0 }], 'full'), 'Soulflame horn');
    const wandOf = (mod) => row(mod.dryReport(
      { the_hueycoatl: 62 }, [{ id: 30070, quantity: 0 }], 'full'), 'Dragon hunter wand');
    const freshLuck = () => {
      delete require.cache[require.resolve(luckPath)];
      return require(luckPath);
    };
    let saved = null;
    try { saved = fs.readFileSync(tunePath, 'utf8'); } catch { saved = null; }
    try {
      fs.writeFileSync(tunePath, JSON.stringify({ rateScale: { yama: 0.5 } }));
      const applied = freshLuck();
      const aHorn = hornOf(applied);
      const aWand = wandOf(applied);
      ok('tuning file: a present file applies its rate factor',
        !!aHorn && Math.abs(aHorn.rate - rawRate(30759) * 0.5) < 1e-12,
        aHorn && String(aHorn.rate));
      ok('tuning file: rateScale merges over the defaults',
        !!aWand && Math.abs(aWand.rate - rawRate(30070) / 3) < 1e-12
          && !applied.scoredIds().has(33382),
        aWand && String(aWand.rate));
      fs.writeFileSync(tunePath, 'not json{{{');
      let malformed = null; let threw = false;
      try { malformed = freshLuck(); } catch { threw = true; }
      const mHorn = malformed && hornOf(malformed);
      ok('tuning file: a malformed file falls back to defaults, never throws',
        !threw && !!mHorn && Math.abs(mHorn.rate - 1 / 375) < 1e-9
          && !malformed.scoredIds().has(33382),
        threw ? 'threw' : (mHorn && String(mHorn.rate)));
      fs.rmSync(tunePath, { force: true });
      const absent = freshLuck();
      const nHorn = hornOf(absent);
      ok('tuning file: an absent file falls back to defaults',
        !!nHorn && Math.abs(nHorn.rate - 1 / 375) < 1e-9
          && !absent.scoredIds().has(33382),
        nHorn && String(nHorn.rate));
    } finally {
      if (saved === null) fs.rmSync(tunePath, { force: true });
      else fs.writeFileSync(tunePath, saved);
      freshLuck();
    }
  }

  sec('R. application pre-link');
  // Application pre-link flow (Nov 5, 2026; reworked Nov 6, 2026):
  // the account type pick before the form, the typed-name record and
  // background check at submit (no Wise Old Man gate since Dec 3), the
  // approval pre-link, and the under-30 join flag. Pure and payload checks
  // only: the live decision matrix (verified-other skip, unchecked
  // retry) writes link data, so it runs in an isolated data sandbox
  // pre-deploy, not against the live caches here.
  {
    const R = require(path.join(__dirname, '..', 'src', 'applications', 'recruit.js'));
    const U = require(path.join(__dirname, '..', 'src', 'utils.js'));
    const recruitSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'applications', 'recruit.js'), 'utf8');
    const indexSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));

    // Age ask is gone: no select step, no config question, no routing.
    const typeQs = Object.values(cfg.recruit.types).map((t) => (t.questions || []).map((q) => q.id));
    ok('prelink: config has no age question', typeQs.every((ids) => !ids.includes('age')), JSON.stringify(typeQs));
    ok('prelink: modal fields are rsn, nickname, heard', typeQs.every((ids) => JSON.stringify(ids) === JSON.stringify(['rsn', 'nickname', 'heard'])), JSON.stringify(typeQs));

    // Staff card: house red always, Link state field present.
    ok('prelink: card colour is always house red', recruitSrc.includes('setColor(ZAMORAK_RED)'));
    ok('prelink: link state field on the card', recruitSrc.includes("name: 'Link state'") && recruitSrc.includes('linkStateFieldText'));

    // RSN parser: commas and slashes, dedupe, cap of 5.
    ok('prelink: parser splits commas and slashes', JSON.stringify(R.parseRsnList('A One, B Two / a one')) === JSON.stringify(['A One', 'B Two']));
    ok('prelink: parser caps at 5 names', R.parseRsnList('a,b,c,d,e,f').length === 5);

    // The WOM check with a stubbed lookup: found, missing, partial, error.
    const stub = async (name) => {
      const k = name.toLowerCase();
      if (k === 'found name') return { combat: 80, displayName: 'Found Name', username: 'found name' };
      if (k === 'err name') return null;
      return { notFound: true };
    };
    const cAll = await R.checkApplicationRsns(['found name'], stub);
    ok('prelink: found name carries WOM spelling', cAll.found.length === 1 && cAll.found[0].canonical === 'Found Name');
    const cNone = await R.checkApplicationRsns(['ghost name'], stub);
    ok('prelink: missing name drops as notFound', cNone.found.length === 0 && cNone.dropped[0].reason === 'notFound');
    ok('prelink: fail safe link state reads for staff (stored states keep their text)',
      R.linkStateFieldText('failsafe', 0) === 'Fail safe: name not on Wise Old Man after two tries - let through unchecked');
    ok('prelink: fail safe stores no badge',
      R.recordBadgeFor({ linkState: 'failsafe', type: 'iron', badgePicked: true, badge: 'ironman' }) === null);
    const cInv = await R.checkApplicationRsns(['bad!name'], stub);
    ok('prelink: shape-bad name drops as invalid', cInv.found.length === 0 && cInv.dropped[0].reason === 'invalid');
    const cPart = await R.checkApplicationRsns(['found name', 'ghost name'], stub);
    ok('prelink: partial text still reads for stored applications', R.linkStateFieldText('partial', 1) === 'Partial: 1 name(s) dropped at check');
    ok('prelink: unchecked text still reads for stored applications', R.linkStateFieldText('unchecked', 0) === 'Unchecked: Wise Old Man unreachable at submit');
    const cErr = await R.checkApplicationRsns(['err name'], stub);
    ok('prelink: lookup error is lookupFailed, nothing dropped', cErr.lookupFailed === true && cErr.dropped.length === 0 && cErr.found[0].verified === false);

    // New flow (Dec 3, 2026): no Wise Old Man gate on apply.
    ok('prelink: typed link state uses the existing default text', R.linkStateFieldText('typed', 0) === 'Links on approval');
    ok('prelink: typed record keeps the badge pick', R.recordBadgeFor({ type: 'iron', linkState: 'typed', badgePicked: true, badge: 'hc' }) === 'hc'
      && R.recordBadgeFor({ type: 'main', linkState: 'typed', badgePicked: false, badge: null }) === 'main'
      && R.recordBadgeFor({ type: 'guest', linkState: 'typed', badgePicked: true, badge: null }) === null);
    ok('prelink: gate code is gone from recruit', ['handleFixModalSubmit', 'notFoundPayload', 'confirmPayload', 'handleConfirm', 'letThroughFailsafe',
      'handleFixName', 'buildFixModal', 'noteRsnCheck', 'rsnFailCounts', 'apply:fixname', 'apply:confirm', 'apply:fixmodal', 'FAILSAFE_PING_USER_ID']
      .every((w) => !recruitSrc.includes(w)));
    ok('prelink: gate exports are gone', ['noteRsnCheck', 'confirmPayload', 'notFoundPayload', 'buildFixModal', 'linkStateOf'].every((k) => R[k] === undefined)
      && typeof R.checkApplicationRsns === 'function');
    ok('prelink: submit stores linkState typed with no dropped names',
      recruitSrc.includes("linkState: 'typed'") && recruitSrc.includes('dropped: [],') && recruitSrc.includes('const sent = await finalizeApplication(interaction, p);'));
    ok('prelink: background check runs only after a sent application',
      recruitSrc.indexOf('const sent = await finalizeApplication') > -1
      && recruitSrc.indexOf('const sent = await finalizeApplication') < recruitSrc.indexOf('checkNamesInBackground(interaction.client'));
    ok('prelink: approval re-looks up typed like unchecked',
      recruitSrc.includes("pre.linkState === 'typed' || pre.linkState === 'unchecked' || pre.linkState === 'failsafe'"));

    // Background check -> panel case, with the panel call stubbed.
    {
      const WSA = require(path.join(__dirname, '..', 'src', 'wom-sync', 'wom-sync-alerts.js'));
      const realAdd = WSA.addApplicantNameCase;
      const calls = [];
      WSA.addApplicantNameCase = async (client, arg) => { calls.push({ client, arg }); return true; };
      const cl = { id: 'client' };
      try {
        await R.checkNamesInBackground(cl, 'u1', 'Found Name, ghost name, bad!name', ['Found Name', 'ghost name', 'bad!name'], stub);
        ok('applyflow: one case per applicant with the typed string and dropped names',
          calls.length === 1 && calls[0].client === cl && calls[0].arg.userId === 'u1'
          && calls[0].arg.typed === 'Found Name, ghost name, bad!name'
          && JSON.stringify(calls[0].arg.names) === JSON.stringify(['ghost name', 'bad!name']), JSON.stringify(calls));
        calls.length = 0;
        await R.checkNamesInBackground(cl, 'u2', 'Found Name', ['Found Name'], stub);
        ok('applyflow: nothing dropped files nothing', calls.length === 0);
        await R.checkNamesInBackground(cl, 'u3', 'err name', ['err name'], stub);
        ok('applyflow: lookupFailed names count as nothing', calls.length === 0);
        await R.checkNamesInBackground(cl, 'u4', 'Found Name, err name', ['Found Name', 'err name'], stub);
        ok('applyflow: found plus lookupFailed files nothing', calls.length === 0);
        await R.checkNamesInBackground(cl, 'u5', 'err name, ghost name', ['err name', 'ghost name'], stub);
        ok('applyflow: lookupFailed beside a dropped name is not listed',
          calls.length === 1 && JSON.stringify(calls[0].arg.names) === JSON.stringify(['ghost name']));
        calls.length = 0;
        const thrower = async () => { throw new Error('boom'); };
        const origErr = console.error; console.error = () => {};
        let thrown = false;
        try { await R.checkNamesInBackground(cl, 'u6', 'x', ['x'], thrower); } catch { thrown = true; } finally { console.error = origErr; }
        ok('applyflow: a lookup error files nothing and never throws', !thrown && calls.length === 0);
        WSA.addApplicantNameCase = async () => { throw new Error('panel down'); };
        console.error = () => {};
        let thrown2 = false; let res2;
        try { res2 = await R.checkNamesInBackground(cl, 'u7', 'ghost name', ['ghost name'], stub); } catch { thrown2 = true; } finally { console.error = origErr; }
        ok('applyflow: a panel failure never throws', !thrown2 && res2 === false);
        ok('applyflow: empty parse skips the check', (await R.checkNamesInBackground(cl, 'u8', ',', [], stub)) === false);
      } finally {
        WSA.addApplicantNameCase = realAdd;
      }
    }

    // Deny-with-reason records Apply stats too (Dec 9, 2026 fix): the
    // modal submit path used to decide without a stats entry, while the
    // plain deny in handleDecision recorded one. Both paths now record
    // exactly once, with the same entry shape. Driven through the real
    // routers with fake interactions, against the sandbox data files.
    {
      const store = require(path.join(__dirname, '..', 'src', 'store.js'));
      const DG = '990000000000000201';
      const DSTAFF = '990000000000000203';
      const seedApp = (uid, submittedAt) => {
        const data = readDataJson('applications.json') || {};
        data[DG] ??= {};
        data[DG][uid] = { channelId: null, submitted: true, submittedAt, answers: { rsn: 'Smoke Name', nickname: 'Smoke', heard: 'smoke' } };
        fs.writeFileSync(path.join(DATA, 'applications.json'), JSON.stringify(data, null, 2));
      };
      const fakeThread = (id, name) => ({
        id, name,
        isThread: () => true,
        setName: async function (n) { this.name = n; },
        fetchStarterMessage: async () => null,
        setLocked: async () => {},
        setArchived: async () => {},
        send: async () => {},
      });
      const staffMember = { roles: { cache: [] }, permissions: { has: () => true } };
      const fakeGuild = (target) => ({
        id: DG, name: 'Oath Forsaken',
        members: { fetch: async () => target },
        channels: { cache: { get: () => null } },
      });
      const statsFor = (uid) => store.getApplicationStats(DG).filter((e) => e.userId === uid);

      // Deny with reason, through the real modal router.
      const DU1 = '990000000000000202';
      seedApp(DU1, 1796000000000);
      let dm1 = null;
      const target1 = { id: DU1, send: async (m) => { dm1 = m; } };
      const modalIx = {
        customId: `apply:denyreasonmodal:${DU1}:guest:none`,
        guildId: DG,
        user: { id: DSTAFF, tag: 'staff#0001' },
        member: staffMember,
        fields: { getTextInputValue: () => 'smoke reason' },
        deferReply: async () => {},
        editReply: async () => {},
        reply: async () => {},
        channel: fakeThread('990000000000000204', 'Guest App from smokeuser'),
        guild: fakeGuild(target1),
        client: {},
      };
      await R.handleModalSubmit(modalIx);
      const s1 = statsFor(DU1);
      ok('denystats: deny-with-reason records one stats entry', s1.length === 1, JSON.stringify(s1));
      ok('denystats: entry shape matches the plain decision record',
        s1.length === 1 && s1[0].type === 'guest' && s1[0].decision === 'deny'
        && s1[0].decidedBy === DSTAFF && s1[0].submittedAt === 1796000000000
        && typeof s1[0].decidedAt === 'number', JSON.stringify(s1));
      ok('denystats: deny-with-reason still DMs the reason and clears the application',
        typeof dm1 === 'string' && dm1.includes('smoke reason') && store.getApplicationFull(DG, DU1) === null);
      // A second submit on the decided thread records nothing more.
      await R.handleModalSubmit(modalIx);
      ok('denystats: decided thread cannot record twice', statsFor(DU1).length === 1);

      // Plain deny, through the real button router: exactly one entry.
      const DU2 = '990000000000000205';
      seedApp(DU2, 1796000001000);
      const target2 = { id: DU2, send: async () => {} };
      const btnIx = {
        customId: `apply:deny:${DU2}:iron:none`,
        guildId: DG,
        user: { id: DSTAFF, tag: 'staff#0001' },
        member: staffMember,
        deferReply: async () => {},
        editReply: async () => {},
        reply: async () => {},
        channel: fakeThread('990000000000000206', 'Ironman App from smokeuser2'),
        guild: fakeGuild(target2),
        client: {},
      };
      await R.handleApplyButton(btnIx);
      const s2 = statsFor(DU2);
      ok('denystats: plain deny still records exactly one entry',
        s2.length === 1 && s2[0].decision === 'deny' && s2[0].type === 'iron'
        && s2[0].decidedBy === DSTAFF && s2[0].submittedAt === 1796000001000, JSON.stringify(s2));
    }

    // Account type pick (Nov 6, 2026): buttons before the form. Iron
    // applications get the kind-of-iron screen; guests get the game
    // mode screen first, Ironman before Main. Badge pick ids are the
    // teams BADGES ids.
    ok('prelink: badge ids cover the iron family and main',
      JSON.stringify(T.BADGES.map((b) => b.id)) === JSON.stringify(['ironman', 'hc', 'ult', 'gim', 'ugim', 'hcgim', 'main']),
      JSON.stringify(T.BADGES.map((b) => b.id)));
    const mp = R.modePickPayload();
    const mpJson = JSON.stringify(mp.components.map((r) => r.toJSON()));
    ok('prelink: iron pick screen asks the approved question', mp.content === 'What kind of iron are you?', mp.content);
    const pickLabels = ['"label":"Ironman"', '"label":"Hardcore Ironman"', '"label":"Ultimate Ironman"', '"label":"Group Ironman"', '"label":"Unranked Group Ironman"', '"label":"Hardcore Group Ironman"', '"label":"Not sure"'];
    ok('prelink: iron pick offers full names in order',
      pickLabels.every((s, i) => mpJson.indexOf(s) > -1 && (i === 0 || mpJson.indexOf(s) > mpJson.indexOf(pickLabels[i - 1]))), mpJson);
    ok('prelink: iron pick routes every badge id plus auto',
      ['ironman', 'hc', 'ult', 'gim', 'ugim', 'hcgim', 'auto'].every((id) => mpJson.includes(`apply:pick:${id}`)), mpJson);
    const gk = R.guestKindPayload();
    const gkJson = JSON.stringify(gk.components.map((r) => r.toJSON()));
    ok('prelink: guest pick screen asks the approved question', gk.content === 'What game mode do you play?', gk.content);
    ok('prelink: guest pick puts Ironman before Main',
      gkJson.indexOf('apply:pickkind:ironman') > -1 && gkJson.indexOf('apply:pickkind:main') > gkJson.indexOf('apply:pickkind:ironman'), gkJson);
    ok('prelink: guest pick carries the mode emojis', gkJson.includes(cfg.recruit.ironEmojiId) && gkJson.includes(cfg.recruit.mainEmojiId), gkJson);
    ok('prelink: approved flow copy in place', recruitSrc.includes('You already have an application in. Staff will get to it.')
      && recruitSrc.includes('That step timed out. Start again from the application panel.')
      && recruitSrc.includes('Application sent. Staff will review it.'));

    // The form modal keeps its three fields. The record badge honours
    // the up-front pick and never applies one to an unchecked application.
    const formModal = R.buildFormModal('iron').toJSON();
    ok('prelink: form modal keeps rsn, nickname, heard', formModal.components.length === 3 && formModal.custom_id === 'apply:modal:iron:none', String(formModal.custom_id));
    // Nickname warning (Nov 8, 2026): the nickname box in every type's
    // form carries the locked placeholder. The RSN box carries the
    // ruled placeholder (Dec 25, 2026); the heard box carries none.
    const nickText = 'This becomes your server nickname: Name [RSN]. Example: Mike [Durial321]';
    const rsnText = 'Your in-game name. More than one? List them with commas between.';
    const nickOk = ['iron', 'main', 'guest'].every((tp) => {
      const m = R.buildFormModal(tp).toJSON();
      const byId = {};
      for (const row of m.components) for (const c of (row.type === 18 ? [row.component] : row.components)) byId[c.custom_id] = c;
      return byId.nickname && byId.nickname.placeholder === nickText && byId.rsn.placeholder === rsnText && !byId.heard.placeholder;
    });
    ok('nickname warning: placeholder on the nickname box, all types', nickOk);
    ok('prelink: main records main without a pick', R.recordBadgeFor({ type: 'main', linkState: 'verified', badgePicked: false, badge: null }) === 'main');
    ok('prelink: the up-front pick applies to the record', R.recordBadgeFor({ type: 'iron', linkState: 'verified', badgePicked: true, badge: 'hc' }) === 'hc');
    ok('prelink: Not sure stores no badge', R.recordBadgeFor({ type: 'guest', linkState: 'partial', badgePicked: true, badge: null }) === null);
    ok('prelink: unchecked applies no badge', R.recordBadgeFor({ type: 'iron', linkState: 'unchecked', badgePicked: true, badge: 'hc' }) === null
      && R.recordBadgeFor({ type: 'main', linkState: 'unchecked', badgePicked: false, badge: null }) === null);

    // Pre-link decision order in source: the verified-owner check
    // runs before any link write, and failures post to the thread.
    const preStart = recruitSrc.indexOf('async function runApprovalPrelink');
    const preEnd = recruitSrc.indexOf('async function handleDecision');
    const preSrc = recruitSrc.slice(preStart, preEnd);
    ok('prelink: verified owner checked before linking', preSrc.indexOf('verifiedOwnerOf(rsn)') > -1 && preSrc.indexOf('verifiedOwnerOf(rsn)') < preSrc.indexOf('addRsn(userId, rsn)'));
    ok('prelink: failures are logged with the tag', preSrc.includes('[recruit-prelink]'));
    ok('prelink: staff notice goes to the application thread', recruitSrc.includes('Approval still went through.'));
    ok('prelink: first listed name set active after linking', preSrc.includes('setActiveRsn(userId, pre.names[0].name)'));

    // Welcome posts: linked members are not told to link.
    ok('prelink: initiate welcome swaps the link bullet', U.buildInitiateWelcome('111', ['Found Name']).includes('**Your RSN is already linked:** **Found Name**')
      && U.buildInitiateWelcome('111').includes('Run /profile and hit **Link RSN**'));
    ok('promotion welcome: exact approved wording, real Initiate emoji, literal label',
      U.buildPromotionWelcome('123456789012345678') ===
        '<:initiate:1558454896095797259> Initiate\n⛧ ━━━━━━━━━━ ⛧\n\n<@123456789012345678> has now become a member of Oath Forsaken.\n\n⛧ Welcome officially to the Forsaken ⛧');
    ok('prelink: guest welcome only adds the line when linked', U.buildGuestWelcome('111', ['Found Name']).includes('**Your RSN is already linked:** **Found Name**')
      && !U.buildGuestWelcome('111').includes('already linked'));

    // Approval next-steps message: only the welcome's own step
    // lines, in the welcome's order, nothing else.
    const nsMember = U.buildApprovalNextSteps('111');
    const nsMemberLines = nsMember.split('\n');
    ok('next-steps: member message is exactly the initiate welcome step lines',
      nsMemberLines.length === 4
      && nsMemberLines.every((l) => U.buildInitiateWelcome('111').split('\n').includes(l))
      && nsMember.includes('**Drop an intro**')
      && nsMember.includes('**Pick what you would like to be pinged for**')
      && nsMember.includes('Run /profile and hit **Link RSN**')
      && nsMember.includes('when you\'re ready for a clan chat invite')
      && !nsMember.includes('has joined Oath Forsaken'));
    ok('next-steps: linked member swaps in the already-linked line',
      U.buildApprovalNextSteps('111', ['Found Name']).includes('**Your RSN is already linked:** **Found Name**')
      && !U.buildApprovalNextSteps('111', ['Found Name']).includes('Run /profile'));
    const nsGuest = U.buildApprovalNextSteps('111', null, true);
    ok('next-steps: guest message is exactly the guest welcome step lines',
      nsGuest.split('\n').every((l) => U.buildGuestWelcome('111').split('\n').includes(l))
      && nsGuest.includes('Join the clan chat as a guest any time')
      && !nsGuest.includes('clan chat invite'));

    // Join flag age math: 29 days flags, 30 does not.
    const nowMs = Date.UTC(2026, 10, 5);
    const mkUser = (days) => ({ id: '42', tag: 'newbie', createdAt: new Date(nowMs - days * 86400000) });
    ok('prelink: join flag fires at 29 days', !!R.youngAccountFlag(mkUser(29), nowMs));
    ok('prelink: join flag silent at 30 days', R.youngAccountFlag(mkUser(30), nowMs) === null);
    ok('prelink: join flag text', R.youngAccountFlag(mkUser(3), nowMs).text === 'New account flagged: <@42> (newbie). Discord account is 3 days old, under the 30 day mark. Flagged at join.');
    ok('prelink: join flag wired in the join handler', indexSrc.includes('youngAccountFlag(member.user)'));
  }

  sec('S. cc checklist wiring');
  // CC checklist Initiate entries (Nov 6, 2026): approvals and
  // seniority first assignments both queue a None -> Initiate
  // entry, so staff set the in-game CC rank for new members too.
  // Wiring checks only: addEntry writes the live checklist file
  // and posts to the checklist thread, so it stays out of this
  // read-only sweep.
  {
    const recruitSrc3 = fs.readFileSync(path.join(__dirname, '..', 'src', 'applications', 'recruit.js'), 'utf8');
    const senioritySrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'ranks', 'seniority.js'), 'utf8');
    const eventsSrc3 = fs.readFileSync(path.join(__dirname, '..', 'src', 'events.js'), 'utf8');
    // Stage 6: the tenure seed moved out of recruit into
    // seniority.seedOnApproval, announced via application.decided.
    ok('ccinit: seniority imports the checklist addEntry', senioritySrc.includes("require('../cc-checklist')"));
    ok('ccinit: approval announces application.decided to the tenure seed',
      recruitSrc3.includes("events.emit('application.decided'") && eventsSrc3.includes('seniority.seedOnApproval'));
    // The checklist call must sit in the non-guest tenure block,
    // after the tenure role add.
    const tenureAt = senioritySrc.indexOf("if (type !== 'guest') {");
    const roleAddAt = senioritySrc.indexOf("'New member tenure rank'", tenureAt);
    // Session 2 (classes 2/6): the entry resolves the held rank and
    // the ladder's real bottom rung instead of the 'None'/'Initiate'
    // literals; the wiring contract (queued in the tenure block,
    // after the role add) is unchanged.
    const ccCallAt = senioritySrc.indexOf("addCcEntry(guild, target.id, heldRank || 'None', rankShortName(entry.name), undefined, { ping: false })", tenureAt);
    ok('ccinit: approval queues a None -> Initiate entry after the tenure role add',
      tenureAt >= 0 && roleAddAt > tenureAt && ccCallAt > roleAddAt);
    ok('ccinit: seniority first assignments include Initiate', !senioritySrc.includes("newRankName !== 'Initiate'"));
  }

  sec('T. membership standing + holds + seniority sync');
  // Recorded membership standing (Nov 6, 2026 ruling): approval is
  // the membership decision and gets recorded in data/membership.json;
  // the seniority sync reads that record alongside the WOM group list
  // and never strips or deranks anyone. The store, the backfill seed,
  // and a dry-run sync run here against fixture data files with fake
  // ids and names; every file the fixtures touch is restored byte for
  // byte afterwards, and the module caches are reset so later checks
  // see the real data again.
  {
    const storeM = require(path.join(__dirname, '..', 'src', 'store.js'));
    const membershipM = require(path.join(__dirname, '..', 'src', 'membership.js'));
    const cfgM = require(path.join(__dirname, '..', 'src', 'config.js'));
    const { MONTH_MS } = require(path.join(__dirname, '..', 'src', 'utils.js'));
    const RIDS = cfgM.seniority.rankIds;
    const GID = cfgM.guildId;
    const recruitSrc4 = fs.readFileSync(path.join(__dirname, '..', 'src', 'applications', 'recruit.js'), 'utf8');
    const senioritySrc4 = fs.readFileSync(path.join(__dirname, '..', 'src', 'ranks', 'seniority.js'), 'utf8');
    const indexSrc4 = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');

    // Wiring: the approval path writes standing once (denials write
    // nothing), after the role grants; the sync has no strip path or
    // grace window left; startup seeds standing before the first sync.
    ok('standing: approval records standing through the store',
      recruitSrc4.includes("store.setMembershipStanding(guild.id, userId, type === 'guest' ? 'guest' : 'member', 'approval')"));
    ok('standing: exactly one standing write in recruit (denials record nothing)',
      (recruitSrc4.match(/setMembershipStanding\(/g) || []).length === 1);
    ok('standing: the standing write sits after the approval role grants',
      recruitSrc4.indexOf('setMembershipStanding(') > recruitSrc4.indexOf("'New member tenure rank'"));
    ok('standing: sync strip path and grace window are gone',
      !senioritySrc4.includes('strip seniority') && !senioritySrc4.includes('GRACE_MS'));
    ok('standing: sync keeps an assigned record and honors staff removals',
      senioritySrc4.includes('getSeniorityAssigned') && senioritySrc4.includes('assignedRecords[m.id]'));
    const seedAt = indexSrc4.indexOf('seedMembership(client)');
    const firstSyncAt = indexSrc4.indexOf("step('seniority', () => syncSeniority(client))");
    ok('standing: startup seeds standing before the first sync', seedAt >= 0 && firstSyncAt > seedAt);

    // Snapshot every data file the fixtures touch.
    const touched = ['wom-group.json', 'rsn-links.json', 'tenure.json', 'membership.json', 'seniority-holds.json', 'seniority-assigned.json', 'seniority.json'];
    const saved = {};
    for (const name of touched) {
      const p = path.join(DATA, name);
      saved[name] = fs.existsSync(p) ? fs.readFileSync(p) : null;
    }
    const writeFixture = (name, obj) => fs.writeFileSync(path.join(DATA, name), JSON.stringify(obj));
    const restoreAll = () => {
      for (const name of touched) {
        const p = path.join(DATA, name);
        if (saved[name] === null) { try { fs.unlinkSync(p); } catch {} }
        else fs.writeFileSync(p, saved[name]);
      }
    };

    const U = {
      womMember: '990000000000000101',
      rankHolder: '990000000000000102',
      plainGuest: '990000000000000103',
      nonMemberRank: '990000000000000104',
      memberHigh: '990000000000000105',
      memberLow: '990000000000000106',
      memberTop: '990000000000000107',
      memberFirst: '990000000000000108',
      recordMember: '990000000000000109',
      recordGuest: '990000000000000110',
      memberRemoved: '990000000000000111',
      memberSeeded: '990000000000000112',
    };
    try {
      writeFixture('wom-group.json', [
        { rsn: 'Fake Wom' }, { rsn: 'Fake High' }, { rsn: 'Fake Low' },
        { rsn: 'Fake Asc' }, { rsn: 'Fake First' },
      ]);
      writeFixture('rsn-links.json', {
        [U.womMember]: { rsns: ['Fake Wom'], verified: ['Fake Wom'] },
        [U.memberHigh]: { rsns: ['Fake High'], verified: ['Fake High'] },
        [U.memberLow]: { rsns: ['Fake Low'], verified: ['Fake Low'] },
        [U.memberTop]: { rsns: ['Fake Top'] },
        [U.memberFirst]: { rsns: ['Fake First'], verified: ['Fake First'] },
      });
      writeFixture('seniority-holds.json', {});
      writeFixture('membership.json', {});

      // (e) Store round-trip: the exact write the approval path makes,
      // under a throwaway guild so no real record set is disturbed.
      const TG = '990000000000009999';
      ok('standing: unknown guild reads as an empty record set',
        Object.keys(storeM.getMembership(TG)).length === 0);
      storeM.setMembershipStanding(TG, U.womMember, 'member', 'approval');
      storeM.setMembershipStanding(TG, U.plainGuest, 'guest', 'approval');
      const roundTrip = storeM.getMembership(TG);
      ok('standing: member approval writes a member record',
        !!roundTrip[U.womMember] && roundTrip[U.womMember].standing === 'member'
        && roundTrip[U.womMember].via === 'approval' && typeof roundTrip[U.womMember].at === 'number',
        JSON.stringify(roundTrip[U.womMember]));
      ok('standing: guest approval writes a guest record',
        !!roundTrip[U.plainGuest] && roundTrip[U.plainGuest].standing === 'guest'
        && roundTrip[U.plainGuest].via === 'approval');

      // Hold round-trip: setting a hold stamps when it was set
      // (Nov 26, 2026); a legacy `true` value still reads as held.
      storeM.setSeniorityHold(TG, U.womMember, true);
      const holdsRaw = JSON.parse(fs.readFileSync(path.join(DATA, 'seniority-holds.json'), 'utf8'));
      ok('holds: setting a hold stamps the time',
        !!holdsRaw[TG] && typeof (holdsRaw[TG][U.womMember] || {}).at === 'number',
        JSON.stringify(holdsRaw[TG] || null));
      ok('holds: a stamped hold reads as held',
        storeM.getSeniorityHolds(TG).has(U.womMember) && storeM.getSeniorityHolds(TG).has(U.womMember));
      ok('holds: the records getter returns the stamp',
        typeof (storeM.getSeniorityHoldRecords(TG)[U.womMember] || {}).at === 'number');
      writeFixture('seniority-holds.json', { [TG]: { [U.plainGuest]: true } });
      ok('holds: a legacy unstamped hold still reads as held',
        storeM.getSeniorityHolds(TG).has(U.plainGuest) && !storeM.getSeniorityHolds(TG).has(U.womMember));
      ok('holds: the records getter keeps a legacy hold as true',
        storeM.getSeniorityHoldRecords(TG)[U.plainGuest] === true);
      storeM.setSeniorityHold(TG, U.plainGuest, false);
      ok('holds: releasing a hold removes it',
        !storeM.getSeniorityHolds(TG).has(U.plainGuest) && storeM.getSeniorityHolds(TG).size === 0);
      writeFixture('seniority-holds.json', {});

      // (f) Backfill seed: WOM-derived members and current rank
      // holders become recorded members; a plain guest does not; an
      // existing record set is never overwritten.
      writeFixture('membership.json', {});
      const seededCount = membershipM.seedBackfill(GID, [U.rankHolder]);
      const seededMap = storeM.getMembership(GID);
      ok('standing: backfill seeds the WOM-derived member',
        seededCount >= 2 && !!seededMap[U.womMember] && seededMap[U.womMember].standing === 'member'
        && seededMap[U.womMember].via === 'backfill', JSON.stringify(Object.keys(seededMap)));
      ok('standing: backfill seeds a rank holder who is not on the WOM list',
        !!seededMap[U.rankHolder] && seededMap[U.rankHolder].standing === 'member'
        && seededMap[U.rankHolder].via === 'backfill');
      ok('standing: backfill leaves a plain guest unrecorded', !(U.plainGuest in seededMap));
      writeFixture('membership.json', {
        [GID]: { [U.plainGuest]: { standing: 'guest', at: 1, via: 'approval' } },
      });
      const reseeded = membershipM.seedBackfill(GID, [U.rankHolder]);
      const afterReseed = storeM.getMembership(GID);
      ok('standing: backfill never overwrites an existing record set',
        reseeded === 0 && Object.keys(afterReseed).length === 1
        && afterReseed[U.plainGuest].standing === 'guest');

      // (a)-(d) Dry-run sync over fake guild members. Tenure and
      // seniority are re-required fresh so the tenure module reads
      // the fixture ledger instead of any cached live one.
      writeFixture('membership.json', {
        [GID]: {
          [U.recordMember]: { standing: 'member', at: 1, via: 'approval' },
          [U.recordGuest]: { standing: 'guest', at: 1, via: 'approval' },
          [U.memberRemoved]: { standing: 'member', at: 1, via: 'approval' },
          [U.memberSeeded]: { standing: 'member', at: 1, via: 'approval' },
          [U.memberLow]: { standing: 'member', at: 1, via: 'approval' },
          [U.memberFirst]: { standing: 'member', at: 1, via: 'approval' },
        },
      });
      writeFixture('seniority-assigned.json', {
        [GID]: { [U.memberRemoved]: { rank: 'Initiate', at: 1 } },
      });
      writeFixture('seniority.json', {
        generatedAt: 'fixture',
        ranks: { [U.memberSeeded]: { rank: 'Initiate', months: 0.1, stretchStart: null, bankedMs: 0 } },
      });
      writeFixture('tenure.json', {
        users: {
          [U.memberLow]: { bankedMs: 4 * MONTH_MS, stretchStart: null, stretches: [] },
          [U.recordMember]: { bankedMs: 4 * MONTH_MS, stretchStart: null, stretches: [] },
        },
        seededAt: 'fixture',
      });
      const roleCalls = [];
      const mkMember = (id, heldIds) => {
        const held = new Set(heldIds);
        return {
          id,
          user: { id, bot: false, tag: `fake${id.slice(-3)}` },
          joinedTimestamp: Date.now() - 40 * 86400000,
          roles: {
            cache: { has: (rid) => held.has(rid) },
            add: async (rid) => { roleCalls.push(['add', id, rid]); },
            remove: async (rid) => { roleCalls.push(['remove', id, rid]); },
          },
        };
      };
      const fakeMembers = [
        mkMember(U.womMember, [RIDS.initiate]),
        mkMember(U.rankHolder, [RIDS.devout]),
        mkMember(U.plainGuest, []),
        mkMember(U.nonMemberRank, [RIDS.devout]),
        mkMember(U.memberHigh, [RIDS.devout]),
        mkMember(U.memberLow, [RIDS.initiate]),
        mkMember(U.memberTop, [RIDS.godslayer]),
        mkMember(U.memberFirst, []),
        mkMember(U.recordMember, [RIDS.initiate]),
        mkMember(U.recordGuest, [RIDS.acolyte]),
        mkMember(U.memberRemoved, []),
        mkMember(U.memberSeeded, []),
      ];
      const fakeGuild = {
        id: GID,
        members: { fetch: async () => new Map(fakeMembers.map((m) => [m.id, m])) },
        channels: { cache: { get: () => null } },
      };
      const fakeClient = { guilds: { cache: { get: (id) => (id === GID ? fakeGuild : null) } } };
      const tenurePath = require.resolve(path.join(__dirname, '..', 'src', 'ranks', 'tenure.js'));
      const seniorityPath = require.resolve(path.join(__dirname, '..', 'src', 'ranks', 'seniority.js'));
      delete require.cache[tenurePath];
      delete require.cache[seniorityPath];
      const SEN = require(seniorityPath);
      require(path.join(__dirname, '..', 'src', 'guild-cache.js')).invalidateCache();
      const changes = await SEN.syncSeniority(fakeClient, { dryRun: true });
      const joined = changes.join('\n');
      const entryFor = (id) => changes.find((c) => c.startsWith(`fake${id.slice(-3)}:`));
      ok('standing: (a) a non-member holding a rank is not stripped',
        !entryFor(U.nonMemberRank) && !joined.includes('strip') && roleCalls.length === 0,
        joined || '(no changes)');
      ok('standing: (b) a member above their tenure rank is left untouched',
        !entryFor(U.memberHigh), joined);
      ok('standing: (c) a member below their tenure rank is swapped up only',
        entryFor(U.memberLow) === `fake${U.memberLow.slice(-3)}: Initiate → Devout`, joined);
      ok('standing: (d) a Godslayer holder is untouched', !entryFor(U.memberTop), joined);
      ok('standing: a recorded member not on the WOM list still ranks up',
        entryFor(U.recordMember) === `fake${U.recordMember.slice(-3)}: Initiate → Devout`, joined);
      ok('standing: a recorded guest is skipped, rank and all',
        !entryFor(U.recordGuest), joined);
      ok('standing: a member with no rank gets the first assignment',
        entryFor(U.memberFirst) === `fake${U.memberFirst.slice(-3)}: None → Initiate (initial)`, joined);
      ok('standing: a member whose rank staff removed is never re-assigned',
        !entryFor(U.memberRemoved), joined);
      ok('standing: a removal from before the assigned record is honored via the last publish',
        !entryFor(U.memberSeeded), joined);
      // Reset the module caches so later checks bind to the real data.
      delete require.cache[tenurePath];
      delete require.cache[seniorityPath];
      require(seniorityPath);
    } finally {
      restoreAll();
    }
  }

  sec('U. staff rsn link + h1/h2');
  // Staff RSN link (Nov 6, 2026): the staff-chat repair panel and
  // the website request merge's quiet flag. The check pipeline and
  // the merge run against fixtures and a scratch folder with
  // recording writers: the sweep stays read-only against live data
  // while still proving which writer each path lands on. Fake ids
  // and names throughout, per the repo rule.
  {
    const SL = require(path.join(__dirname, '..', 'src', 'staff', 'staff-link.js'));
    const LR = require(path.join(__dirname, '..', 'src', 'website', 'link-requests.js'));
    const slSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'staff', 'staff-link.js'), 'utf8');
    const lrSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'website', 'link-requests.js'), 'utf8');
    const indexSrc2 = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
    const buttonsSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'buttons.js'), 'utf8');

    // The Link an RSN button now lives on the Staff Controls panel:
    // Danger, the exact label and customId, routed to this module.
    const SC = require(path.join(__dirname, '..', 'src', 'staff', 'staff-controls.js'));
    const panelJson = JSON.stringify(SC.buildButtons().map((r) => r.toJSON()));
    ok('stafflink: Staff Controls button is labelled Link an RSN', panelJson.includes('"label":"Link an RSN"') && panelJson.includes('stafflink:open'), panelJson);
    ok('stafflink: Staff Controls button is Danger', panelJson.includes('"style":4'), panelJson);
    ok('stafflink: button routed in buttons.js', buttonsSrc.includes("kind === 'stafflink'"));
    ok('stafflink: user select and modal routed in index.js',
      indexSrc2.includes('stafflink:member') && indexSrc2.includes("modalKind === 'stafflink'"));
    ok('stafflink: standing panel surface is gone',
      !('commands' in SL) && !('panelPayload' in SL) && !('refreshStaffLinkPanel' in SL) && !('panelHome' in SL)
      && !slSrc.includes('refreshStaffLinkPanel') && !slSrc.includes('link-rsn-panel'));

    // Wiring rules in source: the gate is the shared staff helper
    // on every surface, and the only link writer named is the
    // quiet one (addRsn must never appear in the module).
    ok('stafflink: staff gate on button, select, modal',
      (slSrc.match(/isStaff\(interaction\)/g) || []).length >= 3);
    ok('stafflink: writes only through linkRsnQuiet', slSrc.includes('linkRsnQuiet(targetId, check.rsn)') && !slSrc.includes('addRsn('));
    ok('stafflink: audit line posts to the joins/leaves log', slSrc.includes('config.channels.joinsLeaves') && slSrc.includes('Staff link:'));

    // Check pipeline with fixtures, in the ruled order.
    const fxLinks = {
      '111111111': { rsns: ['Target Main'], active: 'Target Main', verified: [], womIds: {} },
      '222222222': { rsns: ['Other Name'], active: 'Other Name', verified: ['Claimed Name'], womIds: {} },
    };
    const fxStats = async (name) => {
      const k = name.toLowerCase();
      if (k === 'new name') return { displayName: 'New Name', username: 'new name' };
      if (k === 'err name') return null;
      return { notFound: true };
    };
    const fxVOwner = (rsn) => (rsn.toLowerCase() === 'claimed name' ? '222222222' : null);
    const fxBase = { targetId: '111111111', links: fxLinks, statsFn: fxStats, verifiedOwnerFn: fxVOwner };
    let chk = await SL.checkStaffLink({ ...fxBase, rawRsn: 'bad!name' });
    ok('stafflink: shape-bad name refused', !chk.ok && chk.code === 'shape', JSON.stringify(chk));
    chk = await SL.checkStaffLink({ ...fxBase, rawRsn: 'waytoolongname' });
    ok('stafflink: overlong name refused on shape', !chk.ok && chk.code === 'shape');
    chk = await SL.checkStaffLink({ ...fxBase, rawRsn: 'Claimed Name' });
    ok('stafflink: verified owner refusal', !chk.ok && chk.code === 'verified', JSON.stringify(chk));
    chk = await SL.checkStaffLink({ ...fxBase, rawRsn: 'Other Name' });
    ok('stafflink: name linked to another member refused', !chk.ok && chk.code === 'owned', JSON.stringify(chk));
    chk = await SL.checkStaffLink({ ...fxBase, rawRsn: 'target  main' });
    ok('stafflink: already linked to the target is a no-op', !chk.ok && chk.code === 'already', JSON.stringify(chk));
    chk = await SL.checkStaffLink({ ...fxBase, rawRsn: 'Ghost Name' });
    ok('stafflink: name missing on Wise Old Man refused', !chk.ok && chk.code === 'missing', JSON.stringify(chk));
    chk = await SL.checkStaffLink({ ...fxBase, rawRsn: 'Err Name' });
    ok('stafflink: Wise Old Man unreachable refused, never unchecked', !chk.ok && chk.code === 'unreachable', JSON.stringify(chk));
    chk = await SL.checkStaffLink({ ...fxBase, rawRsn: '  New   Name ' });
    ok('stafflink: found name passes with the Wise Old Man spelling', chk.ok && chk.rsn === 'New Name', JSON.stringify(chk));

    // Check order: shape beats verified, verified beats the WOM
    // lookup (the stub would call the name missing).
    chk = await SL.checkStaffLink({ ...fxBase, rawRsn: 'claimed!' });
    ok('stafflink: shape is checked first', !chk.ok && chk.code === 'shape');
    chk = await SL.checkStaffLink({ ...fxBase, rawRsn: 'Claimed Name', statsFn: async () => ({ notFound: true }) });
    ok('stafflink: verified is checked before Wise Old Man', !chk.ok && chk.code === 'verified');

    // Quiet-flag merge: recording writers prove the routing, and
    // the writers' own source proves the active-name behaviour
    // (quiet never moves an existing active; addRsn sets it).
    const os = require('os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-linkreq-'));
    const calls = [];
    const deps = {
      dir,
      addRsn: (did, rsn) => calls.push(['add', did, rsn]),
      linkRsnQuiet: (did, rsn) => calls.push(['quiet', did, rsn]),
      verifiedOwnerOf: (rsn) => (rsn === 'Claimed Name' ? '222222222' : null),
    };
    fs.writeFileSync(path.join(dir, 'a.json'), JSON.stringify({ discordId: '123456789', rsn: 'Quiet Name', quiet: true }));
    fs.writeFileSync(path.join(dir, 'b.json'), JSON.stringify({ discordId: '123456789', rsn: 'Loud Name' }));
    fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ discordId: '123456789', rsn: 'False Name', quiet: false }));
    fs.writeFileSync(path.join(dir, 'd.json'), JSON.stringify({ discordId: '123456789', rsn: 'Claimed Name', quiet: true }));
    const merged = LR.mergeSiteLinkRequests(deps);
    ok('stafflink: merge applied the three valid requests', merged === 3, String(merged));
    ok('stafflink: quiet request applies linkRsnQuiet', JSON.stringify(calls[0]) === JSON.stringify(['quiet', '123456789', 'Quiet Name']), JSON.stringify(calls));
    ok('stafflink: flagless request still applies addRsn', JSON.stringify(calls[1]) === JSON.stringify(['add', '123456789', 'Loud Name']));
    ok('stafflink: quiet false still applies addRsn', JSON.stringify(calls[2]) === JSON.stringify(['add', '123456789', 'False Name']));
    ok('stafflink: verified-to-another request dropped, quiet or not', calls.length === 3 && fs.readdirSync(dir).length === 0);
    fs.rmSync(dir, { recursive: true, force: true });
    const rsnSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'rsn-links.js'), 'utf8');
    const quietBody = rsnSrc.slice(rsnSrc.indexOf('function linkRsnQuiet'), rsnSrc.indexOf('function setActiveRsn'));
    const addBody = rsnSrc.slice(rsnSrc.indexOf('function addRsn'), rsnSrc.indexOf('function linkRsnQuiet'));
    ok('stafflink: linkRsnQuiet leaves an existing active name alone',
      !/^\s*entry\.active = rsn;/m.test(quietBody) && quietBody.includes('if (!entry.active) entry.active = rsn;'), quietBody.slice(0, 200));
    ok('stafflink: addRsn moves the active name', /^\s*entry\.active = rsn;/m.test(addBody));
    ok('stafflink: merge routes quiet in source', lrSrc.includes('req.quiet === true') && lrSrc.includes('applyQuiet(did, rsn)'));

    // Security fix H1/H2 (Nov 24, 2026): the merge drops a request for a
    // name linked (verified or not) to another member, and markVerified
    // never stamps a name already on another member's list.
    {
      const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-linkreq2-'));
      const calls2 = [];
      const holders = { 'Held Name': '222222222', 'Own Name': '123456789' };
      const deps2 = {
        dir: dir2,
        addRsn: (did, rsn) => calls2.push(['add', did, rsn]),
        linkRsnQuiet: (did, rsn) => calls2.push(['quiet', did, rsn]),
        verifiedOwnerOf: () => null,
        otherLinkHolderOf: (rsn, did) => (holders[rsn] && holders[rsn] !== did ? holders[rsn] : null),
      };
      fs.writeFileSync(path.join(dir2, 'a.json'), JSON.stringify({ discordId: '123456789', rsn: 'Held Name' }));
      fs.writeFileSync(path.join(dir2, 'b.json'), JSON.stringify({ discordId: '123456789', rsn: 'Held Name', quiet: true }));
      fs.writeFileSync(path.join(dir2, 'c.json'), JSON.stringify({ discordId: '123456789', rsn: 'Own Name' }));
      fs.writeFileSync(path.join(dir2, 'd.json'), JSON.stringify({ discordId: '123456789', rsn: 'Free Name' }));
      const errs = console.error; console.error = () => {};
      let merged2;
      try { merged2 = LR.mergeSiteLinkRequests(deps2); } finally { console.error = errs; }
      ok('h1: any-owner merge drops unverified-held names, keeps own and free',
        merged2 === 2 && calls2.length === 2 && calls2[0][2] === 'Own Name' && calls2[1][2] === 'Free Name' && fs.readdirSync(dir2).length === 0,
        JSON.stringify(calls2));
      fs.rmSync(dir2, { recursive: true, force: true });

      const tFile = path.join(DATA, 'rsn-links.json');
      const tSaved = fs.existsSync(tFile) ? fs.readFileSync(tFile) : null;
      const errs2 = console.error; console.error = () => {};
      try {
        fs.writeFileSync(tFile, JSON.stringify({
          '990000000000000201': { rsns: ['Squat Name'] },
          '990000000000000202': { rsns: ['Mine Name'] },
        }));
        ok('h2: otherLinkHolderOf finds an unverified holder',
          RL.otherLinkHolderOf('squat name', '990000000000000202') === '990000000000000201'
          && RL.otherLinkHolderOf('Squat Name', '990000000000000201') === null);
        ok('h2: markVerified refuses a name on another member\'s list',
          RL.markVerified('990000000000000202', 'Squat Name', 5) === false
          && !RL.loadRsnLinks()['990000000000000202'].rsns.includes('Squat Name')
          && !(RL.loadRsnLinks()['990000000000000201'].verified || []).includes('Squat Name'));
        ok('h2: markVerified still stamps a free name and the holder\'s own name',
          RL.markVerified('990000000000000202', 'Free Name', 6) === true
          && RL.markVerified('990000000000000202', 'Mine Name', 7) === true
          && RL.loadRsnLinks()['990000000000000202'].verified.includes('Mine Name'));
      } finally {
        console.error = errs2;
        if (tSaved === null) { try { fs.unlinkSync(tFile); } catch {} } else fs.writeFileSync(tFile, tSaved);
      }
    }

    // M1/M2.3: snapshot builder shape and the leave hook.
    {
      const PC = require(path.join(__dirname, '..', 'src', 'website', 'plugin-connect.js'));
      const fakeGuild = {
        id: 'G1',
        roles: { cache: new Map([['G1', { id: 'G1', name: '@everyone' }], ['R1', { id: 'R1', name: 'Member' }]]) },
      };
      const fakeMembers = new Map([['U1', { id: 'U1', roles: { cache: new Map([['G1', {}], ['R1', {}]]) } }]]);
      const snap = PC.buildRolesSnapshot(fakeGuild, fakeMembers);
      ok('m1: snapshot has generatedAt, members->role ids, role names',
        typeof snap.generatedAt === 'string' && JSON.stringify(snap.members) === '{"U1":["R1"]}' && snap.roles.R1 === 'Member');
      const idxSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
      ok('m2: guildMemberRemove revokes the connect code', /GuildMemberRemove[\s\S]{0,200}revokeCodeFor\(member\.id\)/.test(idxSrc));
      ok('m1: snapshot published at startup and on a 5-minute loop',
        idxSrc.includes("step('roles-snapshot', () => publishRolesSnapshot(client))") && /roles-snapshot[^\n]*5 \* 60 \* 1000/.test(idxSrc));
    }
  }

  sec('V. not-in-clan marker');
  // Not in the Clan Yet marker (Nov 6, 2026): granted on join beside
  // the Oath Forsakers role, removed on approval, and removed by the
  // member-update watch when any standing role lands. The predicate
  // matrix runs on config role ids; the wiring checks read source.
  {
    const NC = require(path.join(__dirname, '..', 'src', 'reminders', 'not-in-clan.js'));
    const cfgN = require(path.join(__dirname, '..', 'src', 'config.js'));
    const indexSrcN = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
    const recruitSrcN = fs.readFileSync(path.join(__dirname, '..', 'src', 'applications', 'recruit.js'), 'utf8');
    const marker = '1568425058823569468';

    const standing = NC.standingRoleIds();
    ok('notinclan: standing set covers every family',
      standing.has(cfgN.roles.member) && standing.has(cfgN.roles.guest)
        && Object.values(cfgN.seniority.rankIds).every((id) => standing.has(id))
        && standing.has(cfgN.roles.friend)
        && cfgN.roles.staff.every((id) => standing.has(id)),
      [...standing].join(','));

    // Predicate matrix: marker+standing → true for one id drawn from
    // each standing family; every other shape → false.
    const fam = {
      'member': cfgN.roles.member,
      'seniority ladder': cfgN.seniority.rankIds.godslayer,
      'friend of the clan': cfgN.roles.friend,
      'staff': cfgN.roles.staff[0],
    };
    for (const [name, id] of Object.entries(fam)) {
      ok(`notinclan: watch fires with ${name} standing`,
        NC.shouldRemoveMarker({ isBot: false, roleIds: new Set([marker, id]) }) === true);
    }
    ok('notinclan: marker alone does not fire',
      NC.shouldRemoveMarker({ isBot: false, roleIds: new Set([marker]) }) === false);
    ok('notinclan: standing alone does not fire (marker already gone)',
      NC.shouldRemoveMarker({ isBot: false, roleIds: new Set([fam['seniority ladder']]) }) === false);
    ok('notinclan: bot user never fires',
      NC.shouldRemoveMarker({ isBot: true, roleIds: new Set([marker, fam.staff]) }) === false);
    ok('notinclan: unrelated roles do not fire',
      NC.shouldRemoveMarker({ isBot: false, roleIds: new Set([marker, cfgN.roles.oathForsakersId]) }) === false);

    ok('notinclan: approval path removes the marker',
      fs.readFileSync(path.join(__dirname, '..', 'src', 'reminders', 'not-in-clan.js'), 'utf8').includes("target.roles.remove(markerId, 'Approved; no longer waiting')")
        && recruitSrcN.includes("events.emit('application.decided'")
        && fs.readFileSync(path.join(__dirname, '..', 'src', 'events.js'), 'utf8').includes('reminders.removeMarker'));
    ok('notinclan: join path grants the marker',
      indexSrcN.includes("require('./reminders/not-in-clan')") && indexSrcN.includes("member.roles.add(markerRole, 'New joiner; not in the clan yet')"));
    ok('notinclan: update watch is wired in index',
      indexSrcN.includes('handleNotInClanUpdate(newMember)'));
    ok('notinclan: watch removal is logged once and errors are not swallowed',
      fs.readFileSync(path.join(__dirname, '..', 'src', 'reminders', 'not-in-clan.js'), 'utf8').includes('[not-in-clan] Removed the Not in the Clan Yet marker')
        && fs.readFileSync(path.join(__dirname, '..', 'src', 'reminders', 'not-in-clan.js'), 'utf8').includes("console.error('[not-in-clan] Marker removal failed:'"));
  }

  sec('W. card refresh');
  // Card Refresh (Nov 6, 2026): the charge rules in refresh.js,
  // driven through runRefresh with recording update stubs and a
  // scratch state file: no network, no live data writes. Fake
  // ids and names throughout, per the repo rule. The handler's
  // response sequence is covered separately below, through a
  // recording fake interaction and the handler's deps seam.
  {
    const R = require(path.join(__dirname, '..', 'src', 'refresh.js'));
    const os = require('os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-refresh-'));
    const file = path.join(dir, 'refresh-state.json');
    const NOW = Date.UTC(2026, 10, 6, 12, 0, 0);
    let pulls = [];
    const okPull = async (rsn) => { pulls.push(rsn); return true; };
    const badPull = async () => { pulls.push('x'); return false; };
    const UID = '111111111';
    const UID2 = '222222222';
    // Forged or stale refresh ids end quietly, before any defer.
    for (const bad of ['refresh:kc::', 'refresh:dry:zulrah:', 'refresh:hub:garbage', 'refresh:nope:x:y']) {
      let threw = false;
      try { await S.handleRefreshButton({ customId: bad, user: { id: UID }, reply: async () => {} }); } catch { threw = true; }
      ok(`refresh: malformed id survives: ${bad}`, !threw);
    }

    // A charged pull: one spend, the count drops, the name locks.
    pulls = [];
    let r = await R.runRefresh({ userId: UID, rsn: 'Testiron', updateFn: okPull, now: NOW, file });
    ok('refresh: success spends one and reports 19 left', r.outcome === 'ok' && r.remaining === 19, JSON.stringify(r));
    ok('refresh: success pulled exactly once', pulls.length === 1 && pulls[0] === 'Testiron', JSON.stringify(pulls));
    ok('refresh: spend recorded in the state file', R.loadState(file).users[UID].used === 1);
    r = await R.runRefresh({ userId: UID2, rsn: 'testiron', updateFn: okPull, now: NOW + 1000, file });
    ok('refresh: name lock blocks a second refresh inside 5 minutes',
      r.outcome === 'locked' && r.minutes === 5, JSON.stringify(r));
    ok('refresh: a locked tap pulls nothing and charges nobody',
      pulls.length === 1 && !R.loadState(file).users[UID2]);
    r = await R.runRefresh({ userId: UID, rsn: 'Othertest', updateFn: okPull, now: NOW + 2000, file });
    ok('refresh: a second name spends a second refresh', r.outcome === 'ok' && r.remaining === 18, JSON.stringify(r));
    r = await R.runRefresh({ userId: UID, rsn: 'Testiron', updateFn: okPull, now: NOW + R.LOCK_MS + 1, file });
    ok('refresh: the lock expires after 5 minutes', r.outcome === 'ok' && r.remaining === 17, JSON.stringify(r));

    // A failed pull: no charge, no lock, a retry goes through.
    const f2 = path.join(dir, 'state-fail.json');
    pulls = [];
    r = await R.runRefresh({ userId: UID, rsn: 'Failname', updateFn: badPull, now: NOW, file: f2 });
    ok('refresh: a failed pull reports failed', r.outcome === 'failed', JSON.stringify(r));
    ok('refresh: a failed pull charges nothing and locks nothing',
      !R.loadState(f2).users[UID] && !R.loadState(f2).locks.failname, JSON.stringify(R.loadState(f2)));
    r = await R.runRefresh({ userId: UID, rsn: 'Failname', updateFn: okPull, now: NOW + 1, file: f2 });
    ok('refresh: a retry after failure is allowed', r.outcome === 'ok' && r.remaining === 19, JSON.stringify(r));

    // Out of allowance: refused before any pull.
    const f3 = path.join(dir, 'state-empty.json');
    fs.writeFileSync(f3, JSON.stringify({ users: { [UID]: { day: R.dayKey(NOW), used: R.DAILY_LIMIT } }, locks: {} }));
    pulls = [];
    r = await R.runRefresh({ userId: UID, rsn: 'Anyname', updateFn: okPull, now: NOW, file: f3 });
    ok('refresh: out of allowance refuses with no pull', r.outcome === 'empty' && pulls.length === 0, JSON.stringify(r));
    ok('refresh: remaining reads zero at the cap', R.remainingIn(R.loadState(f3), UID, NOW) === 0);
    fs.writeFileSync(f3, JSON.stringify({ users: { [UID]: { day: R.dayKey(NOW - 86400000), used: R.DAILY_LIMIT } }, locks: {} }));
    r = await R.runRefresh({ userId: UID, rsn: 'Anyname', updateFn: okPull, now: NOW, file: f3 });
    ok('refresh: a new UTC day restores the allowance', r.outcome === 'ok' && r.remaining === R.DAILY_LIMIT - 1, JSON.stringify(r));

    // Simultaneous taps on one name: the second waits, uncharged.
    const f4 = path.join(dir, 'state-busy.json');
    let release;
    const gate = new Promise((res) => { release = res; });
    const slowPull = async () => { await gate; return true; };
    const first = R.runRefresh({ userId: UID, rsn: 'Busyname', updateFn: slowPull, now: NOW, file: f4 });
    r = await R.runRefresh({ userId: UID2, rsn: 'Busyname', updateFn: okPull, now: NOW, file: f4 });
    ok('refresh: a tap during a pull is told busy', r.outcome === 'busy', JSON.stringify(r));
    release();
    const firstDone = await first;
    ok('refresh: the first pull completes and charges once',
      firstDone.outcome === 'ok' && R.loadState(f4).users[UID].used === 1 && !R.loadState(f4).users[UID2],
      JSON.stringify(firstDone));

    // The handler's response sequence (Nov 6, 2026 fix): the
    // tapper must see a reply at once. A fake interaction
    // records every call in order; the pull is a recording
    // stub through the handler's deps seam; state stays in
    // the scratch dir, so no live count is spent. The rebuild
    // runs the real kc payload for the fixture name, the same
    // build the card checks below use.
    const encPrimary = PRIMARY.replace(/ /g, '_');
    const kcTap = `refresh:kc:zulrah:${encPrimary}`;
    const mkInteraction = (customId, userId, log) => ({
      customId,
      user: { id: userId },
      reply: async (o) => { log.push(['reply', o.content]); },
      editReply: async (o) => { log.push(['editReply', o.content]); },
      followUp: async (o) => { log.push(['followUp', o.content]); },
      message: { edit: async (o) => { log.push(['message.edit', o]); } },
    });

    // A working tap: ACK reply first, pull after it, the card
    // edited on its own message, the result line last.
    const f5 = path.join(dir, 'state-handler.json');
    const log5 = [];
    await S.handleRefreshButton(mkInteraction(kcTap, OWNER, log5),
      { updateFn: async (name) => { log5.push(['pull', name]); return true; }, now: NOW, file: f5 });
    const kinds5 = log5.map((e) => e[0]);
    ok('refresh: the ACK reply is the first response',
      log5.length > 0 && log5[0][0] === 'reply' && log5[0][1] === 'Refreshing that name now.',
      JSON.stringify(kinds5));
    ok('refresh: the ACK is issued before the pull starts',
      kinds5.indexOf('pull') > kinds5.indexOf('reply') && kinds5.indexOf('reply') === 0,
      JSON.stringify(kinds5));
    ok('refresh: the handler pull runs exactly once, on the card name',
      log5.filter((e) => e[0] === 'pull').length === 1
        && log5.find((e) => e[0] === 'pull')[1] === PRIMARY, JSON.stringify(kinds5));
    const cardEdit = log5.find((e) => e[0] === 'message.edit');
    ok('refresh: the card is edited on its own message with the new image',
      !!cardEdit && !!cardEdit[1].files && cardEdit[1].files.length > 0, JSON.stringify(kinds5));
    ok('refresh: the result line edits the reply, after the card edit',
      log5[log5.length - 1][0] === 'editReply'
        && log5[log5.length - 1][1] === 'Refreshed. You have 19 refreshes left today.'
        && kinds5.indexOf('editReply') > kinds5.indexOf('message.edit'),
      JSON.stringify(log5.map((e) => (typeof e[1] === 'string' ? e[1] : e[0]))));
    ok('refresh: the handler spend landed in the scratch state',
      R.loadState(f5).users[OWNER].used === 1, JSON.stringify(R.loadState(f5)));

    // A locked name: answered by the first reply, no pull.
    const f6 = path.join(dir, 'state-locked-tap.json');
    fs.writeFileSync(f6, JSON.stringify({ users: {}, locks: { [PRIMARY.toLowerCase()]: NOW + R.LOCK_MS } }));
    const log6 = [];
    let pulls6 = 0;
    await S.handleRefreshButton(mkInteraction(kcTap, UID2, log6),
      { updateFn: async () => { pulls6 += 1; return true; }, now: NOW, file: f6 });
    ok('refresh: a locked tap is answered at once, with no pull',
      log6.length === 1 && log6[0][0] === 'reply'
        && log6[0][1] === 'That name was just refreshed. It is locked for about 5 more minutes.'
        && pulls6 === 0, JSON.stringify(log6));

    // An empty tapper: answered by the first reply, no pull.
    const f7 = path.join(dir, 'state-empty-tap.json');
    fs.writeFileSync(f7, JSON.stringify({ users: { [UID2]: { day: R.dayKey(NOW), used: R.DAILY_LIMIT } }, locks: {} }));
    const log7 = [];
    let pulls7 = 0;
    await S.handleRefreshButton(mkInteraction(kcTap, UID2, log7),
      { updateFn: async () => { pulls7 += 1; return true; }, now: NOW, file: f7 });
    ok('refresh: an empty tapper is answered at once, with no pull',
      log7.length === 1 && log7[0][0] === 'reply'
        && log7[0][1] === 'You are out of refreshes for today. Cards keep working off the saved numbers.'
        && pulls7 === 0, JSON.stringify(log7));

    // A name mid-pull: answered by the first reply, no pull.
    const f8 = path.join(dir, 'state-busy-tap.json');
    let release8;
    const gate8 = new Promise((res) => { release8 = res; });
    const firstPull = R.runRefresh({ userId: UID, rsn: PRIMARY, updateFn: async () => { await gate8; return true; }, now: NOW, file: f8 });
    const log8 = [];
    let pulls8 = 0;
    await S.handleRefreshButton(mkInteraction(kcTap, UID2, log8),
      { updateFn: async () => { pulls8 += 1; return true; }, now: NOW, file: f8 });
    ok('refresh: a busy tap is answered at once, with no second pull',
      log8.length === 1 && log8[0][0] === 'reply'
        && log8[0][1] === 'That name is being refreshed right now. Give it a few seconds.'
        && pulls8 === 0, JSON.stringify(log8));
    release8();
    await firstPull;

    // A failed pull: the ACK is edited into the failure line,
    // the card is never edited, and nothing is charged.
    const f9 = path.join(dir, 'state-failed-tap.json');
    const log9 = [];
    await S.handleRefreshButton(mkInteraction(kcTap, UID2, log9),
      { updateFn: async () => { log9.push(['pull', 'x']); return false; }, now: NOW, file: f9 });
    ok('refresh: a failed pull edits the ACK into the failure line',
      log9.length === 3 && log9[0][0] === 'reply' && log9[0][1] === 'Refreshing that name now.'
        && log9[2][0] === 'editReply'
        && log9[2][1] === 'The update did not go through. Nothing was spent, try again in a bit.',
      JSON.stringify(log9.map((e) => (typeof e[1] === 'string' ? e[1] : e[0]))));
    ok('refresh: a failed tap charges nothing and locks nothing',
      !R.loadState(f9).users[UID2] && !R.loadState(f9).locks[PRIMARY.toLowerCase()],
      JSON.stringify(R.loadState(f9)));
    fs.rmSync(dir, { recursive: true, force: true });

    // The age line's wording, from fixed stamps.
    ok('refresh: age line reads just now', S.updatedAgoText(NOW, NOW) === 'Updated just now');
    ok('refresh: age line reads minutes', S.updatedAgoText(NOW - 12 * 60000, NOW) === 'Updated 12 minutes ago');
    ok('refresh: age line reads one hour', S.updatedAgoText(NOW - 3600000, NOW) === 'Updated 1 hour ago');
    ok('refresh: age line reads hours', S.updatedAgoText(NOW - 3 * 3600000, NOW) === 'Updated 3 hours ago');
    ok('refresh: age line reads one day', S.updatedAgoText(NOW - 86400000, NOW) === 'Updated 1 day ago');
    ok('refresh: age line is empty with no stamp', S.updatedAgoText(null, NOW) === null);

    // The kc and dry cards carry the button and the age line. The
    // profile hub no longer does: its age line and rank progress
    // moved into the card picture as the rank band (Dec 26, 2026).
    const kcP = await S.kcPayload('zulrah', PRIMARY, OWNER);
    const kcBtn = flat(kcP).find((c) => c.id.startsWith('refresh:kc:zulrah:'));
    ok('refresh: kc card carries the Refresh button', !!kcBtn, JSON.stringify(flat(kcP).map((c) => c.id)));
    ok('refresh: kc button label is Refresh', !!kcBtn && kcBtn.label === 'Refresh', kcBtn && kcBtn.label);
    ok('refresh: kc card carries the Updated line', typeof kcP.content === 'string' && kcP.content.startsWith('Updated '), String(kcP.content));
    const dryP = await S.dryPayload('zulrah', PRIMARY, OWNER);
    ok('refresh: dry card carries the Refresh button',
      flat(dryP).some((c) => c.id.startsWith('refresh:dry:zulrah:')), JSON.stringify(flat(dryP).map((c) => c.id)));
    ok('refresh: dry card carries the Updated line', typeof dryP.content === 'string' && dryP.content.startsWith('Updated '), String(dryP.content));
    const hubP = await S.hubPayload(PRIMARY, OWNER, {});
    ok('refresh: profile hub carries the Refresh button',
      flat(hubP).some((c) => c.id.startsWith('refresh:hub:')), JSON.stringify(flat(hubP).map((c) => c.id)));
    ok('refresh: profile hub carries no Updated line or rank text over the picture',
      hubP.content === undefined || (typeof hubP.content === 'string' && !hubP.content.startsWith('Updated ') && !hubP.content.includes('Rank progress')),
      String(hubP.content));
  }

  sec('X. website controls');
  // Website controls (Nov 6, 2026): the staff-chat panel that
  // edits the recorded membership standing by hand. The handlers
  // run against a fixture membership.json with fake ids; the
  // file is restored byte for byte afterwards.
  {
    const WC = require(path.join(__dirname, '..', 'src', 'staff', 'website-controls.js'));
    const storeW = require(path.join(__dirname, '..', 'src', 'store.js'));
    const cfgW = require(path.join(__dirname, '..', 'src', 'config.js'));
    const { Collection } = require('discord.js');
    const wcSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'staff', 'website-controls.js'), 'utf8');
    const wcIndexSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');

    // The Set standing button now lives on the Owner Controls panel
    // (webctl:open, Primary); this module has no standing panel left.
    const OC = require(path.join(__dirname, '..', 'src', 'staff', 'owner-controls.js'));
    const wcPanelJson = JSON.stringify(OC.buildButtons().map((r) => r.toJSON()));
    ok('webctl: Owner Controls carries the Set standing button on webctl:open',
      wcPanelJson.includes('"label":"Set standing"') && wcPanelJson.includes('webctl:open'), wcPanelJson);
    ok('webctl: user select routed in index.js', wcIndexSrc.includes("interaction.customId === 'webctl:member'"));
    ok('webctl: standing panel surface is gone',
      !('commands' in WC) && !('panelPayload' in WC) && !('panelHome' in WC) && !('refreshWebsiteControlsPanel' in WC)
      && !wcSrc.includes('website-controls-panel') && !wcSrc.includes('refreshRoleSyncRow'));
    ok('webctl: owner gate on every button path and the select, no staff gate left',
      (wcSrc.match(/isOwner\(interaction\)/g) || []).length >= 4 && !wcSrc.includes('isStaff'));
    ok('webctl: audit line posts to the mod-log', wcSrc.includes('config.channels.modLog') && wcSrc.includes('Website controls:'));

    // Writes against a fixture record file.
    const memPath = path.join(DATA, 'membership.json');
    const memSaved = fs.existsSync(memPath) ? fs.readFileSync(memPath) : null;
    const WG = '990000000000009101';
    const WG2 = '990000000000009102';
    const WU1 = '990000000000000201';
    const WU2 = '990000000000000202';
    const WU3 = '990000000000000203';
    // staff[0] is the owner role itself; a staff-only tap needs another staff role.
    const STAFF_ROLE = cfgW.roles.staff.find((r) => r !== cfgW.roles.owner);
    const OWNER_ROLE = cfgW.roles.owner;
    const fakeIx = ({ staff, owner, customId, guildId = WG }) => {
      const cache = new Collection();
      if (staff && STAFF_ROLE) cache.set(STAFF_ROLE, { id: STAFF_ROLE });
      if (owner) cache.set(OWNER_ROLE, { id: OWNER_ROLE });
      const replies = [];
      return {
        customId,
        guildId,
        member: { roles: { cache }, permissions: { has: () => false } },
        user: { id: '990000000000000900', tag: 'fake-staff' },
        guild: { channels: { cache: { get: (id) => (id === cfgW.channels.modLog ? { send: async () => {} } : null) } } },
        replies,
        reply: async (p) => { replies.push(p); },
      };
    };
    try {
      fs.writeFileSync(memPath, JSON.stringify({
        [WG]: {
          [WU1]: { standing: 'member', at: 1, via: 'approval' },
          [WU2]: { standing: 'guest', at: 1, via: 'approval' },
        },
        [WG2]: { [WU3]: { standing: 'member', at: 1, via: 'backfill' } },
      }));

      // The gate refuses a staff (non-owner) id on the open button and
      // on a standing button, and writes nothing.
      const denied = fakeIx({ staff: true, customId: 'webctl:open' });
      await WC.handleWebsiteControlsButton(denied);
      ok('webctl: gate rejects a staff-only user on the open button',
        denied.replies.length === 1 && denied.replies[0].content === 'Owner only.', JSON.stringify(denied.replies));
      const deniedSet = fakeIx({ staff: true, customId: `webctl:set:guest:${WU1}` });
      await WC.handleWebsiteControlsButton(deniedSet);
      ok('webctl: gate rejects a staff-only user on a standing button',
        deniedSet.replies.length === 1 && deniedSet.replies[0].content === 'Owner only.' && storeW.getMembership(WG)[WU1].standing === 'member');

      // Current standing reads truthfully for all three states,
      // and the picker step carries the three write buttons.
      ok('webctl: current standing reads member, guest, and no record',
        WC.currentStanding(WG, WU1) === 'member' && WC.currentStanding(WG, WU2) === 'guest' && WC.currentStanding(WG, WU3) === null);
      const spMember = WC.standingPayload(WG, WU1);
      const spNone = WC.standingPayload(WG, WU3);
      const spJson = JSON.stringify(spMember.components.map((r) => r.toJSON()));
      ok('webctl: standing lines are truthful for a record and for no record',
        spMember.content === `<@${WU1}> is recorded as a member.` && spNone.content === `<@${WU3}> has no standing record.`,
        `${spMember.content} / ${spNone.content}`);
      ok('webctl: picker step carries the standing buttons and the two clan actions',
        spJson.includes(`webctl:set:member:${WU1}`) && spJson.includes(`webctl:set:guest:${WU1}`)
        && spJson.includes(`webctl:remove:${WU1}`) && spJson.includes(`webctl:friend:${WU1}`)
        && !spJson.includes('webctl:set:clear'), spJson);

      // Set guest overwrites a member record, via the panel.
      const setGuest = fakeIx({ owner: true, customId: `webctl:set:guest:${WU1}` });
      await WC.handleWebsiteControlsButton(setGuest);
      const afterGuest = storeW.getMembership(WG);
      ok('webctl: set guest overwrites the record via the panel',
        afterGuest[WU1].standing === 'guest' && afterGuest[WU1].via === 'panel'
        && setGuest.replies[0].content === `Standing for <@${WU1}> is now guest.`, JSON.stringify(afterGuest[WU1]));

      // Set member writes a guest record up to member.
      const setMember = fakeIx({ owner: true, customId: `webctl:set:member:${WU2}` });
      await WC.handleWebsiteControlsButton(setMember);
      ok('webctl: set member writes the record',
        storeW.getMembership(WG)[WU2].standing === 'member'
        && setMember.replies[0].content === `Standing for <@${WU2}> is now member.`);

      // Move to Friend deletes only that entry: the other member
      // in the guild and the other guild's record both survive.
      const friend = fakeIx({ owner: true, customId: `webctl:friend:${WU1}` });
      await WC.handleWebsiteControlsButton(friend);
      const afterFriend = JSON.parse(fs.readFileSync(memPath, 'utf8'));
      ok('webctl: Move to Friend deletes only that entry',
        !(WU1 in (afterFriend[WG] || {})) && afterFriend[WG][WU2].standing === 'member'
        && afterFriend[WG2][WU3].standing === 'member'
        && friend.replies[0].content === `The record for <@${WU1}> was cleared. They show as a Friend of the Clan while they hold the Friend role.`,
        JSON.stringify(afterFriend));

      // Moving a member with no record changes nothing and
      // says so.
      const friendNone = fakeIx({ owner: true, customId: `webctl:friend:${WU1}` });
      await WC.handleWebsiteControlsButton(friendNone);
      ok('webctl: Move to Friend with no record is a truthful no-op',
        friendNone.replies[0].content === `There is no record for <@${WU1}>. Nothing changed.`, JSON.stringify(friendNone.replies));
    } finally {
      if (memSaved === null) { try { fs.unlinkSync(memPath); } catch {} }
      else fs.writeFileSync(memPath, memSaved);
    }
  }

  sec('Y. leaver cleanup');
  // Leaver cleanup (Nov 26, 2026): a departure opens a case that
  // runs the reversible removal steps (record marked left, link
  // parked in the case, checklist closed plus a Remove CC rank
  // entry, departed snapshot). Dec 9, 2026 ruling: a server leave
  // announces itself with the checklist entry alone (no cleanup
  // paragraph, no Restore button - it mirrors a join entry), and
  // a rejoin restores the leave case automatically; a panel
  // removal keeps its paragraph + Restore button, and its undo
  // stays a staff tap. The flows run against fixture data files
  // with a fake guild and thread; every touched file is restored
  // byte for byte afterwards.
  {
    const LC = require(path.join(__dirname, '..', 'src', 'leavers', 'leaver-cleanup.js'));
    const storeC = require(path.join(__dirname, '..', 'src', 'store.js'));
    const cfgCl = require(path.join(__dirname, '..', 'src', 'config.js'));
    const { Collection } = require('discord.js');
    const indexSrcCl = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
    const GIDCL = cfgCl.guildId;
    const THREADCL = cfgCl.ccChecklist.threadId;
    const IRONCL = cfgCl.roles.member;
    const INITIATECL = cfgCl.seniorityRanks.find((r) => r.minMonths === 0).roleId;
    const UCL = { leaver: '990000000000000401', stayer: '990000000000000402' };

    // Wiring: the case opens on leave after the WOM snapshot, the
    // rejoin handler runs on join, the button is routed.
    ok('cleanup: index opens the case on leave, after the WOM snapshot',
      indexSrcCl.indexOf('onCleanupLeave(client, member)') > indexSrcCl.indexOf('onWomSyncLeave(client, member)'));
    ok('cleanup: index runs the cleanup rejoin handler on join', indexSrcCl.includes('onCleanupRejoin(client, member)'));

    const touchedCl = ['membership.json', 'rsn-links.json', 'cc-checklist.json', 'cleanup-cases.json', 'departed.json', 'seniority-assigned.json'];
    const savedCl = {};
    for (const name of touchedCl) {
      const p = path.join(DATA, name);
      savedCl[name] = fs.existsSync(p) ? fs.readFileSync(p) : null;
    }
    const writeFixtureCl = (name, obj) => fs.writeFileSync(path.join(DATA, name), JSON.stringify(obj));
    const restoreCl = () => {
      for (const name of touchedCl) {
        const p = path.join(DATA, name);
        if (savedCl[name] === null) { try { fs.unlinkSync(p); } catch {} }
        else fs.writeFileSync(p, savedCl[name]);
      }
    };
    writeFixtureCl('membership.json', {
      [GIDCL]: {
        [UCL.leaver]: { standing: 'member', at: Date.now() - 48 * 3600 * 1000, via: 'approval' },
        [UCL.stayer]: { standing: 'member', at: Date.now() - 48 * 3600 * 1000, via: 'approval' },
      },
    });
    writeFixtureCl('rsn-links.json', {
      [UCL.leaver]: { rsns: ['Leaver Rsn'], verified: ['Leaver Rsn'], active: 'Leaver Rsn' },
      [UCL.stayer]: { rsns: ['Stayer Rsn'], active: 'Stayer Rsn' },
    });
    // The leaver starts with two stale jobs on the checklist: a
    // userId rank entry and an RSN-keyed title entry (filed while
    // their RSN was unlinked). The leave sweep must clear BOTH.
    writeFixtureCl('cc-checklist.json', {
      entries: [
        { id: `${UCL.leaver}:Initiate:1`, userId: UCL.leaver, oldRank: 'None', newRank: 'Initiate', at: 1, held: false },
        { id: 'rsn:leaver rsn:SOTW Winner:1', rsn: 'Leaver Rsn', rsnKey: 'leaver rsn', oldRank: 'None', newRank: 'SOTW Winner', at: 1, held: false },
      ],
      messageId: null, page: 0,
    });
    writeFixtureCl('seniority-assigned.json', { [GIDCL]: { [UCL.leaver]: { rank: 'Initiate', at: 1 } } });
    try { fs.unlinkSync(path.join(DATA, 'cleanup-cases.json')); } catch {}
    try { fs.unlinkSync(path.join(DATA, 'departed.json')); } catch {}

    const sentCl = [];
    const fakeThreadCl = {
      send: async (opts) => { sentCl.push(opts); return { id: `cleanup-fake-${sentCl.length}` }; },
      messages: { fetch: async () => null },
    };
    // The restore offers resolve their Leaver cases thread by
    // name under the staff hub parent (Dec 25, 2026); this fake
    // is every channel in the stub world, so it carries the
    // parent's thread facade too, naming itself as that thread.
    fakeThreadCl.name = 'Leaver cases';
    fakeThreadCl.threads = {
      fetchActive: async () => ({ threads: new Map([['cleanup-fake-thread', fakeThreadCl]]) }),
      fetchArchived: async () => ({ threads: new Map() }),
    };
    const leaverRolesCl = new Collection([[IRONCL, { id: IRONCL }], [INITIATECL, { id: INITIATECL }]]);
    const fakeLeaverCl = {
      id: UCL.leaver, displayName: 'Leaver', user: { username: 'leaver', bot: false },
      roles: { cache: leaverRolesCl },
    };
    const fakeGuildCl = {
      id: GIDCL,
      channels: { cache: new Map([[THREADCL, fakeThreadCl]]) },
      roles: { cache: new Map([[IRONCL, { id: IRONCL }], [INITIATECL, { id: INITIATECL }]]) },
      members: {
        // The leaver has LEFT: a fetch for them rejects Unknown
        // Member, like Discord. (The fix-pass presence re-check in
        // onMemberLeave tells "already back" apart from "gone" by
        // exactly this.)
        fetch: async (id) => {
          if (id === UCL.leaver) { const e = new Error('Unknown Member'); e.code = 10007; throw e; }
          return null;
        },
        cache: new Map(),
      },
    };
    fakeLeaverCl.guild = fakeGuildCl;
    const fakeClientCl = {
      channels: { fetch: async () => fakeThreadCl },
      guilds: { cache: new Map([[GIDCL, fakeGuildCl]]) },
    };
    // Link the guild back to the client so the cc-checklist
    // refresh + ping sends resolve the fake thread too (they go
    // through guild.client); their sends land in sentCl alongside
    // the leaver-cleanup posts.
    fakeGuildCl.client = fakeClientCl;
    const readJsonCl = (name) => JSON.parse(fs.readFileSync(path.join(DATA, name), 'utf8'));
    try {
      const openedCl = await LC.onMemberLeave(fakeClientCl, fakeLeaverCl);
      const caseCl = LC.getCase(UCL.leaver);
      ok('cleanup: a server leave opens a case with the full snapshot',
        openedCl === true && !!caseCl && caseCl.priorStanding === 'member'
        && caseCl.priorLink.rsns.includes('Leaver Rsn') && caseCl.priorRank === 'Initiate'
        && caseCl.priorRoleIds.includes(IRONCL) && caseCl.priorRoleIds.includes(INITIATECL),
        JSON.stringify(caseCl));
      ok('cleanup: the case marks the record left and parks the link',
        storeC.getMembership(GIDCL)[UCL.leaver].standing === 'left'
        && !(UCL.leaver in readJsonCl('rsn-links.json')));
      const entriesCl = readJsonCl('cc-checklist.json').entries;
      ok('cleanup: the case adds one Remove CC rank entry',
        entriesCl.length === 1 && entriesCl[0].userId === UCL.leaver
        && entriesCl[0].newRank === 'Remove' && entriesCl[0].oldRank === 'Initiate',
        JSON.stringify(entriesCl));
      ok('cleanup: the leave sweep clears the leaver\'s other entries, RSN-keyed included (Dec 9 gate)',
        !entriesCl.some((e) => !e.userId) && !entriesCl.some((e) => e.newRank === 'Initiate'),
        JSON.stringify(entriesCl));
      // The Dec 9 ruling covers the cleanup paragraph post. The
      // case card (Dec 24, 2026, leaver tracking design B) is a
      // separate surface in the same thread - its render carries
      // a "Roles left the server" proof line - so card renders
      // are filtered out here and pinned by the card's own tests.
      const cardTextOf = (m) => {
      if (!m) return '';
      if (typeof m.content === 'string' && m.content) return m.content;
      try {
        const c = (m.components || [])[0];
        const j = c && typeof c.toJSON === 'function' ? c.toJSON() : c;
        const t = ((j && j.components) || []).find((x) => x.type === 10);
        return t ? t.content : '';
      } catch { return ''; }
    };
    const isCardRender = (m) => /^\*\*Leaver case —|^\*\*[^\n]+\nLeft <t:|^## [^\n]+\nLeft <t:/.test(cardTextOf(m));
    const noticesCl = sentCl.filter((m) => !isCardRender(m));
      ok('cleanup: a leave posts no cleanup paragraph and no restore button (Dec 9 ruling)',
        !noticesCl.some((m) => typeof m.content === 'string' && m.content.includes('left the server'))
        && !noticesCl.some((m) => JSON.stringify(m.components || []).includes(`cleanup:restore:${UCL.leaver}`)),
        JSON.stringify(noticesCl.map((m) => m.content)));
      ok('cleanup: the leave announcement is the join-shaped one-line ping (Remove CC rank)',
        sentCl.some((m) => typeof m.content === 'string' && m.content.includes('New CC update needed')
          && m.content.includes(`<@${UCL.leaver}>`) && m.content.includes('Remove CC rank')),
        JSON.stringify(sentCl.map((m) => m.content)));
      ok('cleanup: the departure is snapshotted for the WOM alert',
        !!readJsonCl('departed.json')[UCL.leaver]);
      const openedAgainCl = await LC.onMemberLeave(fakeClientCl, fakeLeaverCl);
      ok('cleanup: a second leave opens no second case', openedAgainCl === false && !!LC.getCase(UCL.leaver));

      // Rejoin: a leave case restores itself - no offer post, no
      // staff tap. Standing, link, roles and rank eligibility all
      // come back and the case closes (Dec 9, 2026 ruling).
      const rejoinRolesCl = new Collection();
      const rejoinAddedCl = [];
      const fakeRejoinCl = {
        id: UCL.leaver, displayName: 'Leaver', user: { username: 'leaver', bot: false },
        roles: { cache: rejoinRolesCl, add: async (id) => { rejoinAddedCl.push(id); rejoinRolesCl.set(id, { id }); } },
        guild: fakeGuildCl,
      };
      const sentBeforeRejoinCl = sentCl.length;
      const rejoinedCl = await LC.onMemberRejoin(fakeClientCl, fakeRejoinCl);
      ok('cleanup: a rejoin with an open leave case restores automatically',
        rejoinedCl === true
        && storeC.getMembership(GIDCL)[UCL.leaver].standing === 'member'
        && readJsonCl('rsn-links.json')[UCL.leaver].rsns.includes('Leaver Rsn')
        && rejoinAddedCl.includes(IRONCL) && rejoinAddedCl.includes(INITIATECL)
        && !(UCL.leaver in (readJsonCl('seniority-assigned.json')[GIDCL] || {}))
        && !LC.getCase(UCL.leaver),
        JSON.stringify(rejoinAddedCl));
      ok('cleanup: the auto-restore posts no restore offer',
        !sentCl.slice(sentBeforeRejoinCl).some((m) => typeof m.content === 'string' && m.content.includes('back in the server')),
        JSON.stringify(sentCl.slice(sentBeforeRejoinCl).map((m) => m.content)));
      ok('cleanup: the auto-restore closes the removal entry',
        !readJsonCl('cc-checklist.json').entries.some((e) => e.userId === UCL.leaver));
      const restoredAgainCl = await LC.restoreCase(fakeClientCl, fakeGuildCl, UCL.leaver, fakeRejoinCl);
      ok('cleanup: a second restore is a no-op', restoredAgainCl === false);

      // Panel remove: a case opens with the panel as its source.
      const panelCaseCl = await LC.onPanelRemove(fakeClientCl, fakeGuildCl, UCL.stayer, '990000000000000900');
      ok('cleanup: a panel remove opens a panel case',
        !!panelCaseCl && panelCaseCl.openedBy === 'panel'
        && storeC.getMembership(GIDCL)[UCL.stayer].standing === 'left',
        JSON.stringify(panelCaseCl));
      ok('cleanup: a panel remove snapshots the departure as a panel removal for WOM sync',
        !!readJsonCl('departed.json')[UCL.stayer] && readJsonCl('departed.json')[UCL.stayer].via === 'panel',
        JSON.stringify(readJsonCl('departed.json')[UCL.stayer] || null));
      ok('cleanup: a panel remove still posts its paragraph with the restore button',
        sentCl.some((m) => typeof m.content === 'string' && m.content.includes('Staff removed')
          && JSON.stringify(m.components || []).includes(`cleanup:restore:${UCL.stayer}`)),
        JSON.stringify(sentCl.map((m) => m.content)));

      // A panel case does NOT auto-restore on rejoin: the offer
      // posts and the case stays open for a staff tap.
      const fakePanelRejoinCl = {
        id: UCL.stayer, displayName: 'Stayer', user: { username: 'stayer', bot: false },
        roles: { cache: new Collection(), add: async () => {} },
        guild: fakeGuildCl,
      };
      const offeredPanelCl = await LC.onMemberRejoin(fakeClientCl, fakePanelRejoinCl);
      ok('cleanup: a rejoin with an open panel case posts the restore offer instead of auto-restoring',
        offeredPanelCl === true && !!LC.getCase(UCL.stayer)
        && storeC.getMembership(GIDCL)[UCL.stayer].standing === 'left'
        && sentCl.some((m) => typeof m.content === 'string' && m.content.includes('back in the server')),
        JSON.stringify(sentCl.map((m) => m.content)));
    } finally {
      restoreCl();
    }
  }

  // ---- leaver cleanup part 2 (day-7 close) ----
  {
    const LC2 = require(path.join(__dirname, '..', 'src', 'leavers', 'leaver-cleanup.js'));
    const PC2 = require(path.join(__dirname, '..', 'src', 'website', 'plugin-connect.js'));
    const cfg2 = require(path.join(__dirname, '..', 'src', 'config.js'));
    const DAY2 = 24 * 3600 * 1000;
    const NOW2 = Date.now();
    const U2 = { young: '990000000000000501', old: '990000000000000502', fail: '990000000000000503' };
    const rsnY = 'Part2 Young Rsn';
    const rsnO = 'Part2 Old Rsn';
    const rsnF = 'Part2 Fail Rsn';
    const archiveDir2 = path.join(path.dirname(path.dirname(PC2.recordPath(rsnO))), 'archive');
    const files2 = [LC2.CASES_FILE, LC2.CLOSED_FILE, PC2.recordPath(rsnY), PC2.recordPath(rsnO), PC2.recordPath(rsnF), path.join(archiveDir2, path.basename(PC2.recordPath(rsnO)))];
    const saved2 = new Map(files2.map((f) => [f, fs.existsSync(f) ? fs.readFileSync(f) : null]));
    const archiveDirExisted2 = fs.existsSync(archiveDir2);
    const mkCase2 = (name, rsn, ageMs) => ({
      openedAt: NOW2 - ageMs, openedBy: 'leave', by: null, name, rsns: [rsn],
      priorStanding: 'member', priorLink: { rsns: [rsn], active: rsn }, priorRank: 'Initiate', priorRoleIds: ['r1'],
    });
    const sent2 = [];
    // The close is proof-driven since Dec 24, 2026 (leaver
    // tracking design B): the sweep archives a case only when
    // every leg reads Proven. This sandbox has no live reads, so
    // the scenario injects the proving reads through the deps
    // seam - a live group read with none of the names in it, a
    // card probe finding no card built, an empty tracked set.
    // "Posts nothing" assertions below cover staff notices; the
    // case-card render is a separate surface, filtered out and
    // pinned by the card's own tests.
    const proveDeps2 = {
      groupNames: [],
      cardByName: { 'part2 young rsn': false, 'part2 old rsn': false, 'part2 fail rsn': false },
      trackedNames: [], memberRoles: null,
    };
    const cardTextOf2 = (m) => {
      if (!m) return '';
      if (typeof m.content === 'string' && m.content) return m.content;
      try {
        const c = (m.components || [])[0];
        const j = c && typeof c.toJSON === 'function' ? c.toJSON() : c;
        const t = ((j && j.components) || []).find((x) => x.type === 10);
        return t ? t.content : '';
      } catch { return ''; }
    };
    const isCardRender2 = (m) => /^\*\*Leaver case —|^\*\*[^\n]+\nLeft <t:|^## [^\n]+\nLeft <t:/.test(cardTextOf2(m));
    const notices2 = () => sent2.filter((m) => !isCardRender2(m));
    const thread2 = { send: async (o) => { sent2.push(o); return { id: 'p2' }; } };
    const client2 = { channels: { fetch: async () => thread2 }, guilds: { cache: new Map() } };
    const cases2 = () => (fs.existsSync(LC2.CASES_FILE) ? JSON.parse(fs.readFileSync(LC2.CASES_FILE, 'utf8')) : {});
    const closed2 = () => (fs.existsSync(LC2.CLOSED_FILE) ? JSON.parse(fs.readFileSync(LC2.CLOSED_FILE, 'utf8')) : {});
    try {
      try { fs.unlinkSync(LC2.CLOSED_FILE); } catch {}
      fs.mkdirSync(path.dirname(PC2.recordPath(rsnY)), { recursive: true });
      for (const r of [rsnY, rsnO, rsnF]) fs.writeFileSync(PC2.recordPath(r), JSON.stringify({ rsn: r }));
      fs.writeFileSync(LC2.CASES_FILE, JSON.stringify({
        [U2.young]: mkCase2('Young', rsnY, 7 * DAY2 - 3600 * 1000),
        [U2.old]: mkCase2('Old', rsnO, 7 * DAY2),
      }));

      await LC2.closeExpiredCases(client2, null, NOW2, proveDeps2);
      ok('cleanup2: a 6d23h case is untouched',
        !!cases2()[U2.young] && fs.existsSync(PC2.recordPath(rsnY)) && !closed2()[U2.young]);
      const t2 = closed2()[U2.old];
      ok('cleanup2: a 7d case with every leg proven leaves the live file',
        !cases2()[U2.old] && LC2.getCase(U2.old) === null);
      ok('cleanup2: tombstone has no priorLink or priorRoleIds',
        !!t2 && t2.closedBy === 'day-7 sweep' && t2.closedAt === NOW2 && t2.name === 'Old'
        && t2.priorStanding === 'member' && t2.priorRank === 'Initiate' && t2.openedBy === 'leave'
        && !('priorLink' in t2) && !('priorRoleIds' in t2), JSON.stringify(t2));
      ok('cleanup2: the tombstone carries a proof time per leg (design B)',
        !!t2 && !!t2.legs && typeof t2.legs.group.at === 'number' && typeof t2.legs.record.at === 'number',
        JSON.stringify(t2 && t2.legs));
      ok('cleanup2: the plugin record moved to archive/',
        !fs.existsSync(PC2.recordPath(rsnO))
        && fs.existsSync(path.join(archiveDir2, path.basename(PC2.recordPath(rsnO)))));
      // Owner ruling, Dec 21, 2026: no staff action, no post.
      ok('cleanup2: the day-7 close posts nothing to staff', notices2().length === 0, JSON.stringify(notices2()));

      const casesBefore2 = fs.readFileSync(LC2.CASES_FILE, 'utf8');
      const closedBefore2 = fs.readFileSync(LC2.CLOSED_FILE, 'utf8');
      await LC2.closeExpiredCases(client2, null, NOW2 + 1000, proveDeps2);
      ok('cleanup2: a second sweep changes nothing',
        fs.readFileSync(LC2.CASES_FILE, 'utf8') === casesBefore2
        && fs.readFileSync(LC2.CLOSED_FILE, 'utf8') === closedBefore2 && notices2().length === 0);

      // Forced archive failure: the case stays open.
      const orig2 = PC2.archiveRecordsFor;
      PC2.archiveRecordsFor = () => { throw new Error('forced'); };
      const errOrig2 = console.error;
      console.error = () => {};
      try {
        const c = cases2();
        c[U2.fail] = mkCase2('Fail', rsnF, 8 * DAY2);
        fs.writeFileSync(LC2.CASES_FILE, JSON.stringify(c));
        await LC2.closeExpiredCases(client2, null, NOW2, proveDeps2);
      } finally {
        PC2.archiveRecordsFor = orig2;
        console.error = errOrig2;
      }
      ok('cleanup2: a failed archive keeps the case open',
        !!cases2()[U2.fail] && !closed2()[U2.fail] && fs.existsSync(PC2.recordPath(rsnF)) && notices2().length === 0);

      // Once closed, restore has nothing to act on and rejoin posts no offer.
      ok('cleanup2: getCase on a closed case is null (Restore answers already-closed)', LC2.getCase(U2.old) === null);
      const offersBefore2 = sent2.length;
      await LC2.onMemberRejoin(client2, { id: U2.old, displayName: 'Old' });
      ok('cleanup2: rejoin after close posts no offer', sent2.length === offersBefore2);
      ok('cleanup2: no guild, no client: still never throws',
        Array.isArray(await LC2.closeExpiredCases(null, null, NOW2)));
    } finally {
      for (const [f, buf] of saved2) {
        if (buf === null) { try { fs.unlinkSync(f); } catch {} }
        else fs.writeFileSync(f, buf);
      }
      if (!archiveDirExisted2) { try { fs.rmdirSync(archiveDir2); } catch {} }
    }
  }

  sec('Z. help menu + setup card');
  // ── Help menu + setup card + staff help ──
  // /help mimics the DropTracker menu: plain "Help Menu" title, logo
  // thumbnail, every member command as a slash mention pill plus one
  // plain sentence, a Bot Guide link row, and one red setup button.
  // /staff-help is the same shape for staff commands, gated on
  // Moderate Members. The setup card answers with the Getting
  // started page plus the scam line.
  GD.setCommandIds(new Map([
    ['connect', '101'], ['unlink', '102'], ['kc', '103'], ['clog', '104'],
    ['dry', '105'], ['skills', '106'], ['gains', '107'], ['profile', '108'],
    ['pb', '109'], ['leaderboard', '110'], ['compare', '111'], ['events', '112'],
    ['poll', '113'], ['lore', '115'], ['help', '116'],
    ['seniority-hold', '120'],
    ['reset-application', '123'], ['force-unlink', '124'],
    ['event-create', '126'], ['event-cancel', '127'], ['roster', '128'],
    ['bounty', '130'], ['setup', '131'],
  ]));
  const helpIx = fakeIx(null);
  helpIx.deleteReply = async () => {};
  await GD.commands.find((c) => c.data.name === 'help').run(helpIx);
  const menuPayload = helpIx.replied;
  // Surface 9 (Dec 25, 2026): the menu stands in the new card style.
  // The smoke reads the container's text, its section thumbnail,
  // and its button rows out of the raw payload.
  const menuContainer = menuPayload && menuPayload.components && menuPayload.components[0]
    && menuPayload.components[0].toJSON();
  const menuTexts = [];
  let menuThumb = null;
  for (const comp of (menuContainer && menuContainer.components) || []) {
    if (comp.type === 10) menuTexts.push(comp.content);
    if (comp.type === 9) {
      for (const sub of comp.components || []) if (sub.type === 10) menuTexts.push(sub.content);
      if (comp.accessory && comp.accessory.type === 11) menuThumb = comp.accessory;
    }
  }
  const menuDesc = menuTexts.length > 1 ? menuTexts.slice(1).join('\n') : null;
  ok('help: menu is the plain index with mention pills',
    !!menuDesc && menuPayload.ephemeral === true
      && menuPayload.flags === 32768 && !menuPayload.embeds
      && menuTexts[0] === '## Help Menu'
      && menuThumb && menuThumb.media.url === 'https://oathforsaken.cc/assets/server-icon-helm.gif'
      && menuThumb.size === 2
      && menuDesc.startsWith('Guides for everything are in the [Bot Guide](https://oathforsaken.cc/guide/).')
      && menuDesc.includes('**Look up a player**') && menuDesc.includes('**Bosses and drops**') && menuDesc.includes('**The clan**')
      // (no '**Your account**' group since Dec 14, 2026: its only entry was /unlink,
      // removed in the restructure - unlink lives on the /profile card now)
      && menuDesc.includes('</kc:103> - Posts the kill count and collection log card for a boss.')
      && menuDesc.includes('</compare:111> - Compares two players on one card.')
      && !menuDesc.includes('Opens this help menu.'),
    menuDesc ? menuDesc.slice(0, 120) : 'no reply');
  ok('help: menu has no events row (command does not exist)',
    !!menuDesc && !menuDesc.includes('Lists the events coming up in the server.')
      && !/<\/events:\d+>|`\/events`/.test(menuDesc),
    menuDesc ? menuDesc.slice(0, 120) : 'no reply');
  ok('help: menu has the total row with the approved line',
    !!menuDesc && /(<\/total:\d+>|`\/total`) - Posts the in-game skills tab card for you or another player\.(\n|$)/.test(menuDesc),
    menuDesc ? menuDesc.slice(0, 120) : 'no reply');
  ok('help: menu has no bounty row (/bounty removed Dec 10, 2026; posting lives on Owner Controls)',
    !!menuDesc && !menuDesc.includes('Posts the bounty board with the current contracts.')
      && !/<\/bounty:\d+>|`\/bounty`/.test(menuDesc),
    menuDesc ? menuDesc.slice(0, 120) : 'no reply');
  const menuRows = menuContainer
    ? menuContainer.components.filter((c) => c.type === 1)
      .map((r) => (r.components || []).map((c) => ({ id: c.custom_id || '', label: c.label || '', style: c.style, url: c.url })))
    : [];
  const menuBtns = menuRows.flat();
  const menuLinkUrl = menuRows.length > 1 && menuRows[1][0] ? menuRows[1][0].url : null;
  ok('help: menu buttons are Link RSN + setup first, then the guide link row',
    menuRows.length === 2
      && menuRows[0].length === 2 && menuRows[0][0].id === 'team:rsn'
      && menuRows[0][0].label === 'Link RSN' && menuRows[0][0].style === 4
      && menuRows[0][1].id === 'help:setup'
      && menuRows[0][1].label === '🙋 View Setup Guide' && menuRows[0][1].style === 2
      && menuRows[1].length === 1 && menuRows[1][0].label === 'Bot Guide ↗' && menuRows[1][0].style === 5
      && menuLinkUrl === 'https://oathforsaken.cc/guide/'
      && !menuBtns.some((b) => /github|ko-fi/i.test(b.label)),
    JSON.stringify(menuBtns));

  const setupIx = fakeIx('help:setup');
  setupIx.deleteReply = async () => {};
  await GD.handleHelpButton(setupIx);
  const setupPayload = setupIx.replied;
  const setupDesc = setupPayload ? textsOf(setupPayload) : '';
  ok('help: setup card renders the getting-started steps + scam line',
    !!setupDesc && setupPayload.ephemeral === true
      && setupDesc.includes('1. Link your RSN.')
      && setupDesc.includes('3. Sync your collection log.')
      && setupDesc.includes('We never ask for a Jagex login anywhere. Anything that does is a scam.'),
    setupDesc ? setupDesc.slice(0, 120) : 'no reply');
  const setupBtns = setupPayload ? flat(setupPayload) : [];
  ok('help: setup card links guide + safety page',
    setupBtns.filter((b) => b.label === 'Bot Guide' || b.label === 'Safety').length === 2,
    JSON.stringify(setupBtns));
  ok('help: setup card links the DropTracker setup page',
    setupBtns.some((b) => b.label === 'Set up DropTracker' && b.style === 5),
    JSON.stringify(setupBtns));
  ok('help: setup card carries the DropTracker steps from the guide page',
    !!setupDesc
      && setupDesc.includes('DropTracker is a separate RuneLite plugin made by other people.')
      && setupDesc.includes('It is not the clan bot.')
      && setupDesc.includes('Install the plugin:')
      && setupDesc.includes('5. In the DropTracker settings, open the Advanced section and turn on Use API.')
      && setupDesc.includes('Run `/claim-rsn` with your in-game name.')
      && setupDesc.includes('Drops post only for names on the clan\'s Wise Old Man group.'),
    setupDesc ? setupDesc.slice(-220) : 'no reply');
  // The Link button reuses the #bot-guide post flow: buttons.js
  // routes the team: kind to handleTeamButton, so the team:rsn id
  // on the button IS the wiring.
  ok('help: setup card carries the Link RSN action on the shared team flow',
    setupBtns.some((b) => b.id === 'team:rsn' && b.label === 'Link your RSN' && b.style === 2),
    JSON.stringify(setupBtns));

  // /staff-help was removed in the Dec 14, 2026 restructure: its
  // content folded into the Staff Controls panel itself (the panel
  // lines reuse the staff-help sentences).
  const staffCmd = GD.commands.find((c) => c.data.name === 'staff-help');
  ok('staff-help: not registered (removed Dec 14, 2026; folded into Staff Controls)',
    !staffCmd);
  {
    const SC = require(path.join(__dirname, '..', 'src', 'staff', 'staff-controls.js'));
    const scDesc = SC.buildEmbed().toJSON().description;
    ok('staff-help: its wording lives on the Staff Controls panel',
      scDesc.includes('Force unlink - Clears an RSN link for a member.')
        && scDesc.includes('Comp roster - Rebuilds the competition roster and sends the current files.')
        && scDesc.includes('Notes - Add or read staff notes on a member.'),
      scDesc.slice(0, 120));
  }

  // Guide source of truth (Dec 11, 2026): the bundled guide is the only
  // full copy. /panel-text guide edits are sparse overrides in the flat
  // panel-text.json map; a data/guide-content.json is a legacy shadow
  // that nothing reads and the boot check flags when it diverges.
  {
    const PT = require(path.join(__dirname, '..', 'src', 'guide', 'panel-text.js'));
    const os = require('node:os');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-guide-'));
    const pt = PT.createPanelText({ dataDir: tmp });
    const key = 'guide.getting-started';
    const before = pt.get(key);
    ok('panel-text: guide get serves the bundled text before any edit',
      typeof before === 'string' && before.includes('In four steps:'), String(before).slice(0, 80));
    const setRes = pt.set(key, 'Officer wording line one\nOfficer line two');
    const stored = JSON.parse(fs.readFileSync(path.join(tmp, 'panel-text.json'), 'utf8'));
    ok('panel-text: guide set lands in the flat overrides map, never a guide copy',
      setRes.ok && stored[key] === 'Officer wording line one\nOfficer line two'
        && !fs.existsSync(path.join(tmp, 'guide-content.json')));
    ok('panel-text: guide get + isOverridden reflect the override',
      pt.get(key) === 'Officer wording line one\nOfficer line two' && pt.isOverridden(key) === true);
    const bundledDoc = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'guide', 'guide-content.json'), 'utf8'));
    const merged = pt.guideContent();
    const mergedPage = merged.pages.find((p) => p.slug === 'getting-started');
    const othersMatch = merged.pages.filter((p) => p.slug !== 'getting-started')
      .every((p) => JSON.stringify(p) === JSON.stringify(bundledDoc.pages.find((q) => q.slug === p.slug)));
    ok('panel-text: merged guide carries the override on that page only',
      mergedPage.short.join('\n') === 'Officer wording line one\nOfficer line two' && othersMatch);
    const clrRes = pt.clear(key);
    ok('panel-text: guide clear restores the bundled text',
      clrRes.ok && pt.isOverridden(key) === false && pt.get(key) === before);
    ok('panel-text: no shadow file, no shadow report',
      pt.shadowReport().exists === false && pt.shadowReport().divergentPages.length === 0);
    const shadowDoc = JSON.parse(JSON.stringify(pt.guideContent()));
    fs.writeFileSync(path.join(tmp, 'guide-content.json'), JSON.stringify(shadowDoc));
    ok('panel-text: a shadow matching the effective guide is not divergent',
      pt.shadowReport().exists === true && pt.shadowReport().divergentPages.length === 0);
    shadowDoc.pages.find((p) => p.slug === 'safety').short = ['Tampered line'];
    fs.writeFileSync(path.join(tmp, 'guide-content.json'), JSON.stringify(shadowDoc));
    const rep = pt.shadowReport();
    ok('panel-text: a diverged shadow names the page',
      rep.exists === true && rep.divergentPages.length === 1 && rep.divergentPages[0] === 'safety',
      JSON.stringify(rep));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  {
    // A shadow dropped into the real data dir must never be served:
    // fresh-require guide.js with one in place and render the card.
    const dataDir = path.join(__dirname, '..', 'data');
    const shadowPath = path.join(dataDir, 'guide-content.json');
    if (!fs.existsSync(shadowPath)) {
      const doc = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'guide', 'guide-content.json'), 'utf8'));
      doc.pages.find((p) => p.slug === 'getting-started').short = ['SHADOW TEXT THAT MUST NEVER SERVE'];
      fs.writeFileSync(shadowPath, JSON.stringify(doc));
      const gPath = require.resolve(path.join(__dirname, '..', 'src', 'guide', 'guide.js'));
      delete require.cache[gPath];
      const GD2 = require(gPath);
      const ix2 = fakeIx('help:setup');
      ix2.deleteReply = async () => {};
      await GD2.handleHelpButton(ix2);
      const desc2 = ix2.replied ? textsOf(ix2.replied) : '';
      ok('help: a data-dir guide shadow is never served',
        !!desc2 && !desc2.includes('SHADOW TEXT') && desc2.includes('1. Link your RSN.'),
        desc2 ? desc2.slice(0, 120) : 'no reply');
      fs.unlinkSync(shadowPath);
      delete require.cache[gPath];
    }
  }

  sec('AA. wom sync alerts');
  // WOM sync alerts (Nov 25, 2026): the bot watches for drift
  // between the Wise Old Man group and Discord and posts plain lines
  // to the CC checklist thread (leaves with RSNs still in the group,
  // members not in the group yet, group names matching no member).
  // The pure sweep runs on fake records here; the wrappers run
  // against fixture data files with a stubbed group fetch and a fake
  // checklist channel. Every file the fixtures touch is restored
  // byte for byte afterwards.
  {
    const ws = require(path.join(__dirname, '..', 'src', 'wom-sync', 'wom-sync-alerts.js'));
    const womM = require(path.join(__dirname, '..', 'src', 'cards', 'wom.js'));
    const guildCacheM = require(path.join(__dirname, '..', 'src', 'guild-cache.js'));
    const cfgW = require(path.join(__dirname, '..', 'src', 'config.js'));
    const indexSrcW = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
    const GIDW = cfgW.guildId;
    const HOURW = 3600 * 1000;
    const NOWW = Date.now();

    // Wiring: the leave hook sits in the GuildMemberRemove handler
    // after the connect-code revoke; the sweep timer starts on ready.
    const revokeAtW = indexSrcW.indexOf('revokeCodeFor(member.id)');
    const leaveHookAtW = indexSrcW.indexOf('onWomSyncLeave(client, member)', revokeAtW);
    ok('womsync: index imports the module', indexSrcW.includes("require('./wom-sync/wom-sync-alerts')"));
    ok('womsync: leave hook runs after the connect-code revoke', revokeAtW >= 0 && leaveHookAtW > revokeAtW);
    ok('womsync: daily sweep timer starts on ready', indexSrcW.includes('startWomSyncAlerts(client, run)'));
    ok('womsync: index clears the departed case on rejoin', indexSrcW.includes('onWomSyncRejoin(client, member.id)'));

    // Name matching: case and underscores fold; alt notations split.
    ok('womsync: name keys fold case and underscores', ws.nameKeys('Fake_Name').includes('fake name'));
    ok('womsync: name keys split alt notations',
      ws.nameKeys('Main Name | Alt_Name').includes('alt name')
      && ws.nameKeys('Main Name / Alt Name').includes('main name'));

    // Pure sweep over fake records.
    const sweepArgs = {
      membership: {
        'u-old': { standing: 'member', at: NOWW - 48 * HOURW, via: 'approval' },
        'u-new': { standing: 'member', at: NOWW - 1 * HOURW, via: 'approval' },
        'u-guest': { standing: 'guest', at: NOWW - 48 * HOURW, via: 'approval' },
        'u-gone': { standing: 'member', at: NOWW - 48 * HOURW, via: 'approval' },
      },
      links: {
        'u-old': { rsns: ['Missing Rsn'] },
        'u-new': { rsns: ['Newbie Rsn'] },
        'u-guest': { rsns: ['Guest Rsn'] },
        'u-gone': { rsns: ['Gone Rsn'], verified: ['Gone Rsn'] },
      },
      groupNames: ['Gone Rsn', 'Mystery Name'],
      inGuild: new Set(['u-old', 'u-new', 'u-guest']),
      nameOf: (id) => ({ 'u-old': 'Old Member', 'u-gone': 'Gone Member' })[id] || `user ${id}`,
      now: NOWW,
    };
    const sweepIssues = ws.computeSweep(sweepArgs);
    const kindOf = (k) => sweepIssues.filter((i) => i.key.startsWith(k));
    ok('womsync: sweep flags the departed member for removal',
      kindOf('remove:').length === 1 && kindOf('remove:')[0].text === ws.TEXT.leave('Gone Member', 'Gone Rsn'),
      JSON.stringify(sweepIssues));
    ok('womsync: sweep flags a member missing from the group',
      kindOf('missing:').length === 1 && kindOf('missing:')[0].text === ws.TEXT.missing('Old Member', 'Missing Rsn'));
    ok('womsync: sweep skips new approvals and guests for the missing check',
      !sweepIssues.some((i) => i.key.includes('u-new')) && !sweepIssues.some((i) => i.key.startsWith('missing:u-guest')));
    ok('womsync: sweep lists group names that match no member',
      kindOf('unknown:').length === 1 && kindOf('unknown:')[0].text === ws.TEXT.unknown('Mystery Name'));
    ok('womsync: sweep is empty when the lists agree',
      ws.computeSweep({
        ...sweepArgs,
        groupNames: ['Gone Rsn', 'Missing Rsn', 'Newbie Rsn', 'Guest Rsn'],
        inGuild: new Set(['u-old', 'u-new', 'u-guest', 'u-gone']),
      }).length === 0);

    // Settled cases: a settled RSN missing from the group is not
    // drift, a settled user is not flagged, and a settled group
    // name is not a mystery. Removals are never settled away.
    const ss = require(path.join(__dirname, '..', 'src', 'wom-sync', 'sync-settled.js'));
    ok('settled: a missing settled file reads as nothing settled',
      ss.loadSettled().userIds.size === 0 && ss.loadSettled().rsns.size === 0);
    ok('settled: matching folds case and underscores',
      ss.isRsnSettled({ userIds: new Set(), rsns: new Set(['pt is free']) }, 'Pt_Is_Free') === true
      && ss.isRsnSettled({ userIds: new Set(), rsns: new Set(['pt is free']) }, 'Other Name') === false
      && ss.isUserSettled({ userIds: new Set(['42']), rsns: new Set() }, '42') === true
      && ss.isUserSettled({ userIds: new Set(['42']), rsns: new Set() }, '43') === false);
    const settledRsnSweep = ws.computeSweep({
      ...sweepArgs,
      settled: { userIds: new Set(), rsns: new Set(['missing rsn']) },
    });
    ok('womsync: a settled RSN is not flagged missing',
      !settledRsnSweep.some((i) => i.key.startsWith('missing:'))
      && settledRsnSweep.some((i) => i.key.startsWith('remove:')),
      JSON.stringify(settledRsnSweep));
    const settledUserSweep = ws.computeSweep({
      ...sweepArgs,
      settled: { userIds: new Set(['u-old']), rsns: new Set() },
    });
    ok('womsync: a settled user is not flagged missing',
      !settledUserSweep.some((i) => i.key.includes('u-old')));
    const settledNameSweep = ws.computeSweep({
      ...sweepArgs,
      settled: { userIds: new Set(), rsns: new Set(['mystery name']) },
    });
    ok('womsync: a settled group name is not flagged unknown',
      !settledNameSweep.some((i) => i.key.startsWith('unknown:')));

    // Departed registry: the removal alert reads the departure
    // snapshot, so it survives the record being marked left and the
    // link being parked (the leaver cleanup's shape), and it never
    // doubles the record path's own line.
    const depOnly = ws.computeSweep({
      membership: {},
      links: {},
      groupNames: ['Gone Rsn'],
      inGuild: new Set(),
      nameOf: (id) => `user ${id}`,
      now: NOWW,
      departed: { 'u-gone': { name: 'Gone Member', rsns: ['Gone Rsn'], at: NOWW - HOURW } },
    });
    ok('womsync: a departed snapshot flags removal with no record at all',
      depOnly.length === 1 && depOnly[0].key.startsWith('remove:u-gone')
      && depOnly[0].text === ws.TEXT.leave('Gone Member', 'Gone Rsn'),
      JSON.stringify(depOnly));
    const depCleaned = ws.computeSweep({
      membership: { 'u-gone': { standing: 'left', at: NOWW - 48 * HOURW, via: 'cleanup' } },
      links: { 'u-gone': { rsns: [] } },
      groupNames: ['Gone Rsn'],
      inGuild: new Set(),
      nameOf: (id) => `user ${id}`,
      now: NOWW,
      departed: { 'u-gone': { name: 'Gone Member', rsns: ['Gone Rsn'], at: NOWW - HOURW } },
    });
    ok('womsync: the removal alert survives a cleaned record and a parked link',
      depCleaned.filter((i) => i.key.startsWith('remove:')).length === 1,
      JSON.stringify(depCleaned));
    const depBoth = ws.computeSweep({
      ...sweepArgs,
      departed: { 'u-gone': { name: 'Gone Member', rsns: ['Gone Rsn'], at: NOWW - HOURW } },
    });
    ok('womsync: snapshot and record never double-report a departure',
      depBoth.filter((i) => i.key.startsWith('remove:')).length === 1,
      JSON.stringify(depBoth));
    const depBack = ws.computeSweep({
      membership: {},
      links: {},
      groupNames: ['Gone Rsn'],
      inGuild: new Set(['u-gone']),
      nameOf: (id) => `user ${id}`,
      now: NOWW,
      departed: { 'u-gone': { name: 'Gone Member', rsns: ['Gone Rsn'], at: NOWW - HOURW } },
    });
    ok('womsync: a departed entry for someone back in the guild stays silent',
      !depBack.some((i) => i.key.startsWith('remove:')));
    // Clan removal (Dec 8, 2026 ruling): a panel Remove-from-clan
    // snapshots the departure with via 'panel'; the person is still
    // in the guild, yet the removal case flags - with the very same
    // dedup key the server-leave path produces, so the sweep and
    // the immediate clan-remove ping can never double-report.
    const depPanel = ws.computeSweep({
      membership: { 'u-gone': { standing: 'left', at: NOWW - 48 * HOURW, via: 'cleanup' } },
      links: {},
      groupNames: ['Gone Rsn'],
      inGuild: new Set(['u-gone']),
      nameOf: (id) => `user ${id}`,
      now: NOWW,
      departed: { 'u-gone': { name: 'Gone Member', rsns: ['Gone Rsn'], at: NOWW - HOURW, via: 'panel' } },
    });
    ok('womsync: a panel clan-removal flags removal even while the person is still in the guild',
      depPanel.filter((i) => i.key.startsWith('remove:')).length === 1
      && depPanel[0].text === ws.TEXT.leave('Gone Member', 'Gone Rsn'),
      JSON.stringify(depPanel));
    ok('womsync: the clan-removal case carries the same dedup key as the server-leave case',
      depPanel.length === 1 && depOnly.length === 1 && depPanel[0].key === depOnly[0].key,
      JSON.stringify({ panel: depPanel.map((i) => i.key), leave: depOnly.map((i) => i.key) }));
    const depPanelOut = ws.computeSweep({
      membership: {},
      links: {},
      groupNames: ['Other Name'],
      inGuild: new Set(['u-gone']),
      nameOf: (id) => `user ${id}`,
      now: NOWW,
      departed: { 'u-gone': { name: 'Gone Member', rsns: ['Gone Rsn'], at: NOWW - HOURW, via: 'panel' } },
    });
    ok('womsync: a panel clan-removal with no RSNs left in the group stays silent',
      !depPanelOut.some((i) => i.key.startsWith('remove:')));
    const depOut = ws.computeSweep({
      membership: {},
      links: {},
      groupNames: ['Other Name'],
      inGuild: new Set(),
      nameOf: (id) => `user ${id}`,
      now: NOWW,
      departed: { 'u-gone': { name: 'Gone Member', rsns: ['Gone Rsn'], at: NOWW - HOURW } },
    });
    ok('womsync: a departed entry with no RSNs left in the group stays silent',
      !depOut.some((i) => i.key.startsWith('remove:')));

    // Player-id matching (Dec 10, 2026): a departed player who
    // renames in game keeps their removal case - the snapshot's
    // recorded WOM player id still belongs to a group member, under
    // the new name. The case posts the CURRENT name (the spelling
    // staff must find in the group) and keys on the id, so the
    // dedup memory survives the rename. Without ids on either side
    // the behaviour is exactly the old name-only one.
    const depRenamed = ws.computeSweep({
      membership: {},
      links: {},
      groupNames: ['Shiny New Name'],
      groupIds: new Map([[424242, 'Shiny New Name']]),
      inGuild: new Set(),
      nameOf: (id) => `user ${id}`,
      now: NOWW,
      departed: { 'u-gone': { name: 'Gone Member', rsns: ['Gone Rsn'], at: NOWW - HOURW, womIds: { 'gone rsn': 424242 } } },
    });
    ok('womsync: a departed player who renamed in game still flags removal, under the current name',
      depRenamed.length === 1 && depRenamed[0].key === 'remove:u-gone:id:424242'
      && depRenamed[0].rsns.join(',') === 'Shiny New Name'
      && depRenamed[0].text === ws.TEXT.leave('Gone Member', 'Shiny New Name'),
      JSON.stringify(depRenamed));
    const depRenamedNoGroupIds = ws.computeSweep({
      membership: {},
      links: {},
      groupNames: ['Shiny New Name'],
      inGuild: new Set(),
      nameOf: (id) => `user ${id}`,
      now: NOWW,
      departed: { 'u-gone': { name: 'Gone Member', rsns: ['Gone Rsn'], at: NOWW - HOURW, womIds: { 'gone rsn': 424242 } } },
    });
    ok('womsync: with no group ids the renamed departed player behaves as before (no removal, new name unexplained)',
      !depRenamedNoGroupIds.some((i) => i.key.startsWith('remove:'))
      && depRenamedNoGroupIds.some((i) => i.key.startsWith('unknown:')),
      JSON.stringify(depRenamedNoGroupIds));
    const depRenamedNoHeldIds = ws.computeSweep({
      membership: {},
      links: {},
      groupNames: ['Shiny New Name'],
      groupIds: new Map([[424242, 'Shiny New Name']]),
      inGuild: new Set(),
      nameOf: (id) => `user ${id}`,
      now: NOWW,
      departed: { 'u-gone': { name: 'Gone Member', rsns: ['Gone Rsn'], at: NOWW - HOURW } },
    });
    ok('womsync: a departed snapshot with no recorded ids cannot id-match (behaves as before)',
      !depRenamedNoHeldIds.some((i) => i.key.startsWith('remove:'))
      && depRenamedNoHeldIds.some((i) => i.key.startsWith('unknown:')),
      JSON.stringify(depRenamedNoHeldIds));
    const depIdSameName = ws.computeSweep({
      membership: {},
      links: {},
      groupNames: ['Gone Rsn'],
      groupIds: new Map([[424242, 'Gone Rsn']]),
      inGuild: new Set(),
      nameOf: (id) => `user ${id}`,
      now: NOWW,
      departed: { 'u-gone': { name: 'Gone Member', rsns: ['Gone Rsn'], at: NOWW - HOURW, womIds: { 'gone rsn': 424242 } } },
    });
    ok('womsync: an id that resolves to the unchanged name keeps the historical name key',
      depIdSameName.length === 1 && depOnly.length === 1 && depIdSameName[0].key === depOnly[0].key,
      JSON.stringify({ id: depIdSameName.map((i) => i.key), name: depOnly.map((i) => i.key) }));
    const depIdOut = ws.computeSweep({
      membership: {},
      links: {},
      groupNames: ['Other Name'],
      groupIds: new Map([[999999, 'Other Name']]),
      inGuild: new Set(),
      nameOf: (id) => `user ${id}`,
      now: NOWW,
      departed: { 'u-gone': { name: 'Gone Member', rsns: ['Gone Rsn'], at: NOWW - HOURW, womIds: { 'gone rsn': 424242 } } },
    });
    ok('womsync: a departed id that is out of the group stays silent',
      !depIdOut.some((i) => i.key.startsWith('remove:')));

    // The registry round-trip: ids recorded at departure survive
    // the file, a second record for the same departure merges
    // instead of wiping them, ids are pulled off a link entry's
    // verified map, and a legacy entry with no ids loads clean.
    const depMod = require(path.join(__dirname, '..', 'src', 'leavers', 'departed.js'));
    depMod.recordDeparture('u-idtest', 'Id Test', ['Alpha Name', 'Beta Name'], 'leave', { 'alpha name': 111 });
    depMod.recordDeparture('u-idtest', 'Id Test', ['Alpha Name', 'Beta Name'], 'leave', { 'beta name': 222 });
    const idRoundTrip = depMod.loadDeparted()['u-idtest'];
    ok('departed: recorded wom ids round-trip and merge across records',
      !!idRoundTrip && idRoundTrip.womIds['alpha name'] === 111 && idRoundTrip.womIds['beta name'] === 222,
      JSON.stringify(idRoundTrip || null));
    depMod.clearDeparture('u-idtest');
    ok('departed: ids are pulled from a link entry by normalized name',
      depMod.womIdsFromLinkEntry(
        { womIds: { 'Alpha_Name': 111, 'beta name': 222 } }, ['Alpha Name', 'Beta Name', 'Gamma Name'],
      )['alpha name'] === 111
      && depMod.womIdsFromLinkEntry(
        { womIds: { 'Alpha_Name': 111 } }, ['Beta Name'],
      )['beta name'] === undefined);
    ok('departed: a legacy entry without ids loads with an empty id map',
      (() => {
        const legacy = depMod.loadDeparted();
        return Object.values(legacy).every((d) => d.womIds && typeof d.womIds === 'object');
      })());

    // Rename pairing: one missing member whose display name
    // carries the one unknown group name is a single rename line,
    // not a missing line plus an unknown line.
    const renameSweep = ws.computeSweep({
      membership: { 'u-ren': { standing: 'member', at: NOWW - 48 * HOURW, via: 'approval' } },
      links: { 'u-ren': { rsns: ['Old Name'] } },
      groupNames: ['New Name'],
      inGuild: new Set(['u-ren']),
      nameOf: () => 'Renamed [New Name]',
      now: NOWW,
    });
    ok('womsync: a rename pairs into one line',
      renameSweep.length === 1 && renameSweep[0].key.startsWith('rename:u-ren')
      && renameSweep[0].text === ws.TEXT.rename('Renamed [New Name]', 'Old Name', 'New Name'),
      JSON.stringify(renameSweep));
    const ambSweep = ws.computeSweep({
      membership: {
        'u-a': { standing: 'member', at: NOWW - 48 * HOURW, via: 'approval' },
        'u-b': { standing: 'member', at: NOWW - 48 * HOURW, via: 'approval' },
      },
      links: { 'u-a': { rsns: ['A Old'] }, 'u-b': { rsns: ['B Old'] } },
      groupNames: ['New Name'],
      inGuild: new Set(['u-a', 'u-b']),
      nameOf: (id) => (id === 'u-a' ? 'New Name A' : 'New Name B'),
      now: NOWW,
    });
    ok('womsync: an ambiguous rename does not pair',
      ambSweep.filter((i) => i.key.startsWith('missing:')).length === 2
      && ambSweep.filter((i) => i.key.startsWith('unknown:')).length === 1
      && !ambSweep.some((i) => i.key.startsWith('rename:')),
      JSON.stringify(ambSweep));

    // Sweep timing: next run is the coming 14:00 UTC.
    ok('womsync: sweep timer targets 14:00 UTC',
      ws.msUntilNextSweep(new Date(Date.UTC(2026, 10, 25, 13, 0, 0))) === HOURW
      && ws.msUntilNextSweep(new Date(Date.UTC(2026, 10, 25, 15, 0, 0))) === 23 * HOURW);

    // The panel payload: numbered cases in heading order, one named
    // check button per case, Clear All, no mentions in the embed.
    const panelCasesW = [
      { key: 'u1', kind: 'unknown', name: 'Mystery Name', line: ws.LINES.unknown('Mystery Name') },
      { key: 'r1', kind: 'rename', name: 'Ren', line: ws.LINES.rename('Ren', 'Old Name', 'New Name') },
      { key: 'm1', kind: 'missing', name: 'Marc', line: ws.LINES.missing('Marc', 'Forma ultima, Hoadraeus') },
      { key: 'l1', kind: 'remove', name: 'Leaver', line: ws.LINES.leave('Leaver', 'Leaver Rsn') },
      { key: 'a1', kind: 'applicant', name: 'Newbie', line: ws.LINES.applicant('990000000000000299', 'Newbie', 'Newbie') },
      { kind: 'missing' },
    ];
    const panelW = ws.buildPanelPayload(panelCasesW, 0);
    const descW = panelW.embeds[0].description;
    const rowsW = panelW.components.map((r) => r.toJSON().components);
    ok('womsync panel: cases are numbered in heading order with the existing wording',
      descW.indexOf('**Left, still in the group**\n**1.** Leaver (Leaver Rsn). Remove from the group by hand.') === 0
      && descW.includes('**2.** Marc: add Forma ultima, Hoadraeus to the group.')
      && descW.includes('**3.** Ren: link says Old Name, group says New Name.')
      && descW.includes('**4.** Mystery Name. No member is linked to these; some may be renames.')
      && descW.indexOf('**In the group, not a member**') < descW.indexOf('**Applied, name not on Wise Old Man**')
      && descW.includes('**5.** <@990000000000000299> applied as Newbie.')
      && panelW.embeds[0].color === 0xA31621 && panelW.embeds[0].title === '⛧ WOM Sync Check ⛧'
      && panelW.embeds[0].footer.text.includes("Fixed cases aren't posted again")
      && panelW.content === undefined && JSON.stringify(panelW.allowedMentions) === JSON.stringify({ parse: [] }),
      descW);
    ok('womsync panel: one named check button per case plus Clear All, no page flips at 5 cases',
      rowsW.length === 2 && rowsW[0].length === 5
      && rowsW[0].map((b) => b.label).join(',') === 'Leaver,Marc,Ren,Mystery Name,Newbie'
      && rowsW[0].every((b) => b.custom_id.startsWith('womsync:done:') && b.emoji.name === '✅')
      && rowsW[1].length === 1 && rowsW[1][0].custom_id === 'womsync:clearall',
      JSON.stringify(rowsW));
    const manyW = Array.from({ length: 7 }, (_, i) => ({ key: `m${i}`, kind: 'missing', name: `P${i}`, line: ws.LINES.missing(`P${i}`, `R${i}`) }));
    const page2W = ws.buildPanelPayload(manyW, 1);
    const rows2W = page2W.components.map((r) => r.toJSON().components);
    ok('womsync panel: page flips appear past one page and names continue across pages',
      rows2W[0].map((b) => b.label).join(',') === 'P5,P6'
      && rows2W[1].map((b) => b.custom_id).join(',') === 'womsync:prev,womsync:next,womsync:clearall'
      && rows2W[1][1].disabled === true && rows2W[1][0].disabled === false
      && page2W.embeds[0].footer.text.includes('Page 2 of 2 (7 total).'));
    ok('womsync panel: empty panel shows the all-clear and no buttons',
      ws.buildPanelPayload([], 0).embeds[0].description === 'Nothing open. Discord and the Wise Old Man group match.'
      && ws.buildPanelPayload([], 0).components.length === 0);
    const pingW = ws.buildPingPayload({ text: ws.TEXT.missing('Marc', 'Forma ultima') });
    ok('womsync panel: the ping mentions the owner role only',
      pingW.content === `<@&${ws.PING_ROLE_ID}> WOM sync: Marc is a member, but Forma ultima isn't in the Wise Old Man group. Add by hand.`
      && JSON.stringify(pingW.allowedMentions) === JSON.stringify({ roles: [ws.PING_ROLE_ID] }));

    // Settled writer: appends rsns, keeps userIds and hand edits,
    // creates the file, refuses to overwrite a corrupt one.
    {
      const settledM = require(path.join(__dirname, '..', 'src', 'wom-sync', 'sync-settled.js'));
      const sp = settledM.SETTLED_FILE;
      const before = fs.existsSync(sp) ? fs.readFileSync(sp) : null;
      try {
        try { fs.unlinkSync(sp); } catch {}
        const n1 = settledM.settleRsns(['Forma Ultima', 'Hoadraeus']);
        const f1 = JSON.parse(fs.readFileSync(sp, 'utf8'));
        ok('settled: settleRsns creates the file with normalized names',
          n1 === 2 && f1.rsns.join(',') === 'forma ultima,hoadraeus' && Array.isArray(f1.userIds) && f1.userIds.length === 0);
        fs.writeFileSync(sp, JSON.stringify({ userIds: ['123'], rsns: ['Hand Edit'], note: 'keep' }));
        const n2 = settledM.settleRsns(['hoadraeus', 'Hand_Edit', 'New Name']);
        const f2 = JSON.parse(fs.readFileSync(sp, 'utf8'));
        ok('settled: settleRsns appends, dedupes, and preserves userIds and hand edits',
          n2 === 2 && f2.userIds.join(',') === '123' && f2.note === 'keep'
          && f2.rsns.join(',') === 'Hand Edit,hoadraeus,new name',
          JSON.stringify(f2));
        fs.writeFileSync(sp, '{not json');
        ok('settled: settleRsns will not overwrite a corrupt file', settledM.settleRsns(['x']) === null && fs.readFileSync(sp, 'utf8') === '{not json');
      } finally {
        if (before === null) { try { fs.unlinkSync(sp); } catch {} } else fs.writeFileSync(sp, before);
      }
    }

    // State: a pre-panel file loads as a first run, pruneState keeps appCases.
    {
      const stateP = path.join(DATA, 'wom-sync-alerts.json');
      const had = fs.existsSync(stateP) ? fs.readFileSync(stateP) : null;
      try {
        fs.writeFileSync(stateP, JSON.stringify({ sent: { 'missing:1:a': 5 }, messageId: 'old', sig: 'x' }));
        const st = ws.loadState();
        ok('womsync state: a pre-panel file loads with the new fields empty',
          st.sent['missing:1:a'] === 5 && st.threadId === null && Object.keys(st.pings).length === 0
          && Object.keys(st.appCases).length === 0 && st.cleanedOld === false && st.ccDropped === false);
        st.appCases['7'] = { typed: 'x', names: ['x'], at: 1 };
        st.sent['applicant:7'] = 1;
        ws.pruneState(st, new Set());
        ok('womsync state: pruneState never touches appCases', !!st.appCases['7'] && !st.sent['missing:1:a']);
        fs.writeFileSync(stateP, '{broken');
        ok('womsync state: a corrupt file is a first run, not a crash', ws.loadState().sent && ws.loadState().appCases);
      } finally {
        if (had === null) { try { fs.unlinkSync(stateP); } catch {} } else fs.writeFileSync(stateP, had);
      }
    }

    // Wrappers against fixture files, stubbed WOM, a fake guild with
    // a staff chat, the old CC thread and the new WOM Sync thread.
    const touchedW = ['membership.json', 'rsn-links.json', 'wom-sync-alerts.json', 'departed.json', 'cc-checklist.json', 'sync-settled.json', 'applications.json'];
    const savedW = {};
    for (const name of touchedW) {
      const p = path.join(DATA, name);
      savedW[name] = fs.existsSync(p) ? fs.readFileSync(p) : null;
    }
    const writeFixtureW = (name, obj) => fs.writeFileSync(path.join(DATA, name), JSON.stringify(obj));
    const readFixtureW = (name) => JSON.parse(fs.readFileSync(path.join(DATA, name), 'utf8'));
    const restoreW = () => {
      for (const name of touchedW) {
        const p = path.join(DATA, name);
        if (savedW[name] === null) { try { fs.unlinkSync(p); } catch {} }
        else fs.writeFileSync(p, savedW[name]);
      }
    };
    const UW = { leaver: '990000000000000201', quiet: '990000000000000202', stayer: '990000000000000203', marc: '990000000000000204' };
    writeFixtureW('membership.json', {
      [GIDW]: {
        [UW.leaver]: { standing: 'member', at: NOWW - 48 * HOURW, via: 'approval' },
        [UW.quiet]: { standing: 'guest', at: NOWW - 48 * HOURW, via: 'approval' },
        [UW.stayer]: { standing: 'member', at: NOWW - 48 * HOURW, via: 'approval' },
      },
    });
    writeFixtureW('rsn-links.json', {
      [UW.leaver]: { rsns: ['Leaver Rsn'], verified: ['Leaver Rsn'] },
      [UW.quiet]: { rsns: ['Quiet Rsn'] },
      [UW.stayer]: { rsns: ['Stayer Rsn'] },
    });
    // An old WOM entry and a rank entry on the CC checklist.
    writeFixtureW('cc-checklist.json', { entries: [
      { id: `${UW.stayer}:WOM:1`, userId: UW.stayer, oldRank: 'None', newRank: 'WOM', kind: 'wom', rsn: 'Stayer Rsn', at: 1, held: false, pingMsgId: 'cc-old-ping' },
      { id: `${UW.quiet}:Initiate:2`, userId: UW.quiet, oldRank: 'None', newRank: 'Initiate', at: 2, held: false },
    ], messageId: null, page: 0 });
    try { fs.unlinkSync(path.join(DATA, 'wom-sync-alerts.json')); } catch {}
    try { fs.unlinkSync(path.join(DATA, 'sync-settled.json')); } catch {}

    const sentW = [];
    const editsW = [];
    const deletesW = [];
    const liveMsgsW = new Map();
    let msgSeqW = 0;
    const makeMsgW = (opts, where) => {
      const m = {
        id: `womsync-msg-${++msgSeqW}`,
        where,
        author: { id: 'bot-user' },
        content: opts.content || '',
        embeds: (opts.embeds || []).map((e) => (e && e.toJSON ? e.toJSON() : e)),
        components: opts.components || [],
        edit: async (pl) => { editsW.push(pl); m.embeds = pl.embeds; m.components = pl.components; return m; },
        delete: async () => { deletesW.push(m.id); liveMsgsW.delete(m.id); },
      };
      liveMsgsW.set(m.id, m);
      return m;
    };
    const makeChannelW = (where) => ({
      id: where,
      send: async (opts) => { sentW.push({ ...opts, where }); return makeMsgW(opts, where); },
      messages: {
        fetch: async (arg) => {
          if (typeof arg === 'string') {
            const m = liveMsgsW.get(arg);
            if (!m || m.where !== where) throw new Error('Unknown Message');
            return m;
          }
          return new Map([...liveMsgsW].filter(([, m]) => m.where === where));
        },
      },
    });
    const ccThreadIdW = cfgW.ccChecklist.threadId;
    const staffChatIdW = cfgW.womSync.panelChannelId;
    const realStaffChatIdW = cfgW.ccChecklist.staffChatId;
    const ccThreadW = makeChannelW(ccThreadIdW);
    const womThreadW = { ...makeChannelW('wom-thread-1'), name: 'WOM Sync', archived: false, parentId: cfgW.womSync.panelChannelId, isThread: () => true };
    let womThreadExists = false;
    let threadCreates = 0;
    const staffChatW = {
      id: staffChatIdW,
      threads: {
        fetchActive: async () => ({ threads: new Map() }),
        fetchArchived: async () => ({ threads: new Map(womThreadExists ? [[womThreadW.id, womThreadW]] : []) }),
        create: async (o) => { threadCreates += 1; womThreadExists = true; return o.name === 'WOM Sync' ? womThreadW : null; },
      },
    };
    // Old standing posts in the CC thread, plus a bystander post.
    const oldPostW = makeMsgW({ embeds: [{ title: '⛧ WOM Sync Check ⛧' }] }, ccThreadIdW);
    const oldPost2W = makeMsgW({ embeds: [{ title: '⛧ WOM Sync Check ⛧' }] }, ccThreadIdW);
    const bystanderW = makeMsgW({ embeds: [{ title: '⛧ CC Rank Checklist ⛧' }] }, ccThreadIdW);
    const guildMembersW = new Map([
      [UW.stayer, { id: UW.stayer, displayName: 'Stayer', user: { username: 'stayer' } }],
      [UW.marc, { id: UW.marc, displayName: 'Marc', user: { username: 'marc' } }],
    ]);
    const fakeGuildW = { id: GIDW, members: { fetch: async () => guildMembersW, cache: guildMembersW } };
    // The WOM panel renders as a card now (Dec 19, 2026); this block
    // reads the panel's words, so pin the card fetch off and let the
    // panel use its container-text fallback (the new card style's
    // card-service-down form, Dec 24, 2026), whose text is asserted
    // here. The card payload is pinned in test/wom-sync-v2-tests.js.
    const realFetchCardW = S.fetchCard;
    S.fetchCard = async () => null;
    const fakeClientW = {
      user: { id: 'bot-user' },
      channels: {
        fetch: async (id) => {
          if (id === ccThreadIdW) return ccThreadW;
          if (id === staffChatIdW) return staffChatW;
          if (id === womThreadW.id && womThreadExists) return womThreadW;
          throw new Error('Unknown Channel');
        },
      },
      guilds: { cache: new Map([[GIDW, fakeGuildW]]) },
    };
    fakeGuildW.client = fakeClientW;
    const womSent = () => sentW.filter((x) => x.where === womThreadW.id);
    const realGroupFetch = womM.getGroupMembers;
    const realGetStats = womM.getStats;
    let groupStub = ['Leaver Rsn', 'Stayer Rsn', 'Mystery Name'];
    womM.getGroupMembers = async () => groupStub;
    guildCacheM.invalidateCache();
    const staffMember = { roles: { cache: { some: () => true } }, permissions: { has: () => true } };
    const plainMember = { roles: { cache: { some: () => false } }, permissions: { has: () => false } };
    const tap = async (customId, member = staffMember) => {
      const calls = [];
      const interaction = {
        customId, member, client: fakeClientW, guild: fakeGuildW, calls,
        reply: async (o) => { calls.push(['reply', o]); },
        deferReply: async () => { calls.push(['deferReply']); },
        deferUpdate: async () => { calls.push(['deferUpdate']); },
        editReply: async (o) => { calls.push(['editReply', o]); },
        update: async (o) => { calls.push(['update', o]); },
      };
      await ws.handleWomSyncButton(interaction);
      return calls;
    };
    // Panel home: Bot-Commands-Staff, never Staff-Chat; a stored thread
    // under another parent is abandoned and replaced.
    {
      ok('womsync home: config names Bot-Commands-Staff, distinct from staff chat',
        cfgW.womSync.panelChannelId === '1573498380510826567' && cfgW.womSync.panelChannelId !== realStaffChatIdW);
      const touched = [];
      const mkParent = (id, existing) => ({
        id,
        threads: {
          fetchActive: async () => { touched.push(['active', id]); return { threads: new Map(existing ? [[existing.id, existing]] : []) }; },
          fetchArchived: async () => { touched.push(['archived', id]); return { threads: new Map() }; },
          create: async (o) => { touched.push(['create', id]); return { id: `new-thread-in-${id}`, name: o.name, parentId: id, archived: false, isThread: () => false }; },
        },
      });
      const wrongThread = { id: 'old-staffchat-thread', name: 'WOM Sync', parentId: realStaffChatIdW, archived: false, isThread: () => false };
      const rightThread = { id: 'right-thread', name: 'WOM Sync', parentId: cfgW.womSync.panelChannelId, archived: false, isThread: () => false };
      const parents = { [cfgW.womSync.panelChannelId]: mkParent(cfgW.womSync.panelChannelId, null), [realStaffChatIdW]: mkParent(realStaffChatIdW, wrongThread) };
      const byId = { ...parents, [wrongThread.id]: wrongThread, [rightThread.id]: rightThread };
      const homeClient = { channels: { fetch: async (id) => { if (byId[id]) return byId[id]; throw new Error('Unknown Channel'); } } };
      // (a) no stored id: creates under Bot-Commands-Staff only.
      const st1 = { threadId: null, messageId: null, sig: null, pings: {} };
      const t1 = await ws.findPanelThread(homeClient, st1).catch((e) => ({ err: e.message }));
      byId['new-thread-in-' + cfgW.womSync.panelChannelId] = { id: 'new-thread-in-' + cfgW.womSync.panelChannelId, parentId: cfgW.womSync.panelChannelId, archived: false, isThread: () => false };
      ok('womsync home: new thread is created under Bot-Commands-Staff, Staff-Chat untouched',
        touched.some((x) => x[0] === 'create' && x[1] === cfgW.womSync.panelChannelId) && !touched.some((x) => x[1] === realStaffChatIdW),
        JSON.stringify(touched));
      // (a) name search fallback searches the new parent only.
      touched.length = 0;
      parents[cfgW.womSync.panelChannelId] = mkParent(cfgW.womSync.panelChannelId, rightThread);
      byId[cfgW.womSync.panelChannelId] = parents[cfgW.womSync.panelChannelId];
      const st2 = { threadId: null, messageId: 'm', sig: 's', pings: { a: 1 } };
      const t2 = await ws.findPanelThread(homeClient, st2).catch((e) => ({ err: e.message }));
      ok('womsync home: name search finds the thread in the new parent only',
        st2.threadId === 'right-thread' && touched.every((x) => x[1] === cfgW.womSync.panelChannelId) && !touched.some((x) => x[0] === 'create'),
        JSON.stringify(touched));
      // (b) stored thread under the wrong parent is abandoned and replaced.
      touched.length = 0;
      const st3 = { threadId: wrongThread.id, messageId: 'old-msg', sig: 'old-sig', pings: { x: 1 } };
      const t3 = await ws.findPanelThread(homeClient, st3).catch((e) => ({ err: e.message }));
      ok('womsync home: a stored thread under the wrong parent is abandoned and replaced',
        st3.threadId === 'right-thread' && st3.messageId === null && st3.sig === null && Object.keys(st3.pings).length === 0
        && !touched.some((x) => x[1] === realStaffChatIdW),
        JSON.stringify({ st3, touched }));
      // A stored thread under the right parent is kept as is.
      touched.length = 0;
      const st4 = { threadId: rightThread.id, messageId: 'keep-msg', sig: 'keep', pings: { y: 1 } };
      await ws.findPanelThread(homeClient, st4).catch(() => {});
      ok('womsync home: a stored thread under the right parent is kept untouched',
        st4.threadId === 'right-thread' && st4.messageId === 'keep-msg' && st4.pings.y === 1 && touched.length === 0);
    }

    const panelMsgW = () => liveMsgsW.get(ws.loadState().messageId);
    // The panel post stands in the new card style now (Dec 24, 2026):
    // with the card fetch pinned off above, its words stand as the
    // container's text display (title line, description, footer), so
    // the description this block asserts on is read back out of it.
    const panelPartsW = (msg) => {
      const c = (msg.components || [])[0];
      const j = c && c.toJSON ? c.toJSON() : c;
      const t = j && (j.components || []).find((x) => x.type === 10);
      return t ? t.content.split('\n\n') : [];
    };
    const panelDescW = (msg) => panelPartsW(msg).slice(1, -1).join('\n\n');
    const panelTitleW = (msg) => (panelPartsW(msg)[0] || '').replace(/^## /, '');
    const buttonIdFor = (needle) => {
      const msg = panelMsgW();
      const comps = msg.components
        .map((r) => (r.toJSON ? r.toJSON() : r).components || [])
        .flat()
        .filter((p) => p.type === 1)
        .flatMap((row) => row.components);
      const lines = panelDescW(msg).split('\n');
      const lineNo = lines.find((l) => l.includes(needle));
      const num = Number(lineNo.match(/^\*\*(\d+)\./)[1]);
      // Buttons carry the case's name now, not its number (Dec 24,
      // 2026): the Done buttons stand in case order, so the line's
      // number picks the Done button at that position.
      const dones = comps.filter((c) => c.custom_id.startsWith('womsync:done:'));
      return dones[num - 1].custom_id;
    };
    try {
      const leaverMember = { id: UW.leaver, displayName: 'Leaver', user: { username: 'leaver' }, guild: { id: GIDW } };
      const postedLeave = await ws.onMemberLeave(fakeClientW, leaverMember);
      const stateLeave = ws.loadState();
      const ccAfterFirst = readFixtureW('cc-checklist.json');
      ok('womsync: first run finds no thread, creates "WOM Sync" under staff chat and stores its id',
        postedLeave === true && threadCreates === 1 && stateLeave.threadId === 'wom-thread-1');
      // The header set (Dec 26, 2026): a fresh thread takes its
      // header post first (the shipped art, a file-only send) and
      // the panel under it, so the panel stands at index 1.
      ok('womsync: the panel posts in the new thread, never in the CC thread',
        womSent().length >= 3 && !sentW.some((x) => x.where === ccThreadIdW && panelTitleW(x) === '⛧ WOM Sync Check ⛧')
        && Array.isArray(womSent()[0].files) && womSent()[0].files.length === 1 && !womSent()[0].content
        && panelTitleW(womSent()[1]) === '⛧ WOM Sync Check ⛧' && !womSent()[1].embeds && !womSent()[1].content,
        JSON.stringify(womSent().map((x) => x.content || 'panel')));
      ok('womsync: first run deletes the old tracked-less posts from the CC thread, bystanders stay',
        deletesW.includes(oldPostW.id) && deletesW.includes(oldPost2W.id) && !deletesW.includes(bystanderW.id)
        && stateLeave.cleanedOld === true);
      ok('womsync: first run drops old WOM entries from the CC checklist, rank entries stay',
        stateLeave.ccDropped === true && ccAfterFirst.entries.length === 1 && ccAfterFirst.entries[0].newRank === 'Initiate'
        && deletesW.length >= 2);
      const pingsOwed = womSent().filter((x) => typeof x.content === 'string' && x.content);
      ok('womsync: a new case posts one ping that mentions only the owner role',
        pingsOwed.length === 2
        && pingsOwed.every((p) => p.content.startsWith(`<@&${ws.PING_ROLE_ID}> `)
          && JSON.stringify(p.allowedMentions) === JSON.stringify({ roles: [ws.PING_ROLE_ID] }))
        && pingsOwed.some((p) => p.content.includes('Leaver (Leaver Rsn)') || p.content.includes('Leaver left the server'))
        && Object.keys(stateLeave.pings).length === 2,
        JSON.stringify(pingsOwed.map((p) => p.content)));
      ok('womsync: no CC Updater role is pinged anywhere in the flow',
        !sentW.some((x) => typeof x.content === 'string' && x.content.includes(cfgW.ccChecklist.ccUpdaterRoleId)));
      const depM = require(path.join(__dirname, '..', 'src', 'leavers', 'departed.js'));
      ok('womsync: the leave hook snapshots the departure',
        !!depM.loadDeparted()[UW.leaver] && depM.loadDeparted()[UW.leaver].rsns.includes('Leaver Rsn'));
      const sendsAfterLeave = sentW.length;
      ok('womsync: the same leave never alerts twice', (await ws.onMemberLeave(fakeClientW, leaverMember)) === false && sentW.length === sendsAfterLeave);
      const postedQuiet = await ws.onMemberLeave(fakeClientW, { id: UW.quiet, displayName: 'Quiet', user: { username: 'quiet' }, guild: { id: GIDW } });
      ok('womsync: leave with no RSNs in the group stays silent', postedQuiet === false && sentW.length === sendsAfterLeave);

      ok('womsync: a sweep with the same open set stays silent',
        (await ws.runSweep(fakeClientW)) === false && sentW.length === sendsAfterLeave && editsW.length === 0);

      // Stayer drops out of the group: a fresh case. The panel is
      // edited in place (no repost) and one new ping follows.
      groupStub = ['Leaver Rsn', 'Mystery Name'];
      const sentBefore = sentW.length;
      const swept2 = await ws.runSweep(fakeClientW);
      const newSends = sentW.slice(sentBefore);
      ok('womsync: a fresh case edits the panel in place and posts one new owner-only ping',
        swept2 === true && editsW.length === 1 && newSends.length === 1
        && newSends[0].content.startsWith(`<@&${ws.PING_ROLE_ID}> `) && newSends[0].content.includes('Stayer is a member, but Stayer Rsn')
        && panelDescW(panelMsgW()).includes('Stayer: add Stayer Rsn to the group.'),
        JSON.stringify(newSends));
      ok('womsync: a repeat sweep with the same drift stays silent',
        (await ws.runSweep(fakeClientW)) === false && sentW.length === sentBefore + 1 && editsW.length === 1);
      ok('womsync: the sweep adds nothing to the CC checklist any more',
        readFixtureW('cc-checklist.json').entries.every((e) => e.kind !== 'wom'));

      // Buttons: non-staff refused.
      const refused = await tap('womsync:clearall', plainMember);
      ok('womsync buttons: a non-staff tap is refused', refused.length === 1 && refused[0][1].content === ws.TEXT.staffOnly);

      // Missing ✅ settles that case's RSNs, never userIds, drops the case and its ping.
      const stayerPingId = ws.loadState().pings[Object.keys(ws.loadState().pings).find((k) => k.startsWith('missing:'))];
      const doneMissing = await tap(buttonIdFor('Stayer: add Stayer Rsn'));
      const settledAfter = readFixtureW('sync-settled.json');
      ok('womsync buttons: ✅ on a missing case settles its RSNs only, clears it and deletes its ping',
        settledAfter.rsns.includes('stayer rsn') && settledAfter.userIds.length === 0
        && !panelDescW(panelMsgW()).includes('Stayer: add')
        && deletesW.includes(stayerPingId)
        && !Object.keys(ws.loadState().pings).some((k) => k.startsWith('missing:'))
        && doneMissing.some((c) => c[0] === 'editReply' && c[1].content === ws.TEXT.cleared(2)),
        JSON.stringify(doneMissing));

      // Remove ✅ with the names still in the group: kept, note shown, nothing settled.
      const rsnsBeforeRemove = readFixtureW('sync-settled.json').rsns.length;
      const doneRemoveKept = await tap(buttonIdFor('Leaver (Leaver Rsn)'));
      ok('womsync buttons: ✅ on a removal still in the group keeps the case and says so',
        doneRemoveKept.some((c) => c[0] === 'editReply' && c[1].content === ws.TEXT.stillInGroup('Leaver Rsn'))
        && panelDescW(panelMsgW()).includes('Leaver (Leaver Rsn)')
        && readFixtureW('sync-settled.json').rsns.length === rsnsBeforeRemove,
        JSON.stringify(doneRemoveKept));
      // WOM down on the recheck: the failure note, case stays.
      womM.getGroupMembers = async () => null;
      const doneRemoveFail = await tap(buttonIdFor('Leaver (Leaver Rsn)'));
      ok('womsync buttons: a failed live recheck keeps the removal and says so',
        doneRemoveFail.some((c) => c[0] === 'editReply' && c[1].content === ws.TEXT.checkFailed)
        && panelDescW(panelMsgW()).includes('Leaver (Leaver Rsn)'));
      // Names out of the group: ✅ clears it, still no settle write.
      womM.getGroupMembers = async () => groupStub;
      groupStub = ['Mystery Name'];
      const removeKey = Object.keys(ws.loadState().pings).find((k) => k.startsWith('remove:'));
      const removePing = ws.loadState().pings[removeKey];
      await tap(buttonIdFor('Leaver (Leaver Rsn)'));
      ok('womsync buttons: ✅ on a removal whose names left the group clears it and its ping, without settling',
        !panelDescW(panelMsgW()).includes('Leaver (Leaver Rsn)')
        && deletesW.includes(removePing) && readFixtureW('sync-settled.json').rsns.length === rsnsBeforeRemove);

      // Unknown aggregate: one case, settle every name in it.
      groupStub = ['Mystery Name', 'Other Mystery'];
      await ws.runSweep(fakeClientW);
      await tap(buttonIdFor('Mystery Name, Other Mystery'));
      const afterUnknown = readFixtureW('sync-settled.json');
      ok('womsync buttons: ✅ on the unknown case settles every name in it',
        afterUnknown.rsns.includes('mystery name') && afterUnknown.rsns.includes('other mystery')
        && panelDescW(panelMsgW()) === 'Nothing open. Discord and the Wise Old Man group match.',
        JSON.stringify(afterUnknown));

      // Rename: settle both the link RSN and the group's new name.
      writeFixtureW('membership.json', { [GIDW]: { [UW.marc]: { standing: 'member', at: NOWW - 48 * HOURW, via: 'approval' } } });
      writeFixtureW('rsn-links.json', { [UW.marc]: { rsns: ['Marc Old'] } });
      groupStub = ['Marc'];
      guildCacheM.invalidateCache();
      await ws.runSweep(fakeClientW);
      ok('womsync: a rename case lands on the panel', panelDescW(panelMsgW()).includes('Marc: link says Marc Old, group says Marc.'),
        panelDescW(panelMsgW()));
      await tap(buttonIdFor('link says Marc Old'));
      const afterRename = readFixtureW('sync-settled.json');
      ok('womsync buttons: ✅ on a rename settles the link RSN and the group name',
        afterRename.rsns.includes('marc old') && afterRename.rsns.includes('marc') && afterRename.userIds.length === 0);

      // Applicant cases: file, replace without a ping, survive a sweep, auto-clear, dismiss without settling.
      writeFixtureW('membership.json', { [GIDW]: {} });
      writeFixtureW('rsn-links.json', {});
      groupStub = [];
      guildCacheM.invalidateCache();
      const APP = '990000000000000301';
      // The applicant's open application record: since Dec 9, 2026 a
      // name case files only for a submitted application with no
      // standing record yet.
      writeFixtureW('applications.json', { [GIDW]: { [APP]: { channelId: 'app-thread-1', submitted: true, submittedAt: NOWW - HOURW } } });
      const sentPre = sentW.length;
      ok('applicant: addApplicantNameCase files a case and returns true',
        (await ws.addApplicantNameCase(fakeClientW, { userId: APP, typed: 'Newbie One', names: ['Newbie One'] })) === true
        && panelDescW(panelMsgW()).includes(`**1.** <@${APP}> applied as Newbie One. Not found on Wise Old Man: Newbie One. Check the spelling with them.`)
        && panelDescW(panelMsgW()).includes('**Applied, name not on Wise Old Man**')
        && ws.loadState().appCases[APP].names[0] === 'Newbie One');
      const appPings = sentW.slice(sentPre).filter((x) => typeof x.content === 'string' && x.content);
      ok('applicant: a new case pings the owner role once',
        appPings.length === 1 && appPings[0].content.startsWith(`<@&${ws.PING_ROLE_ID}> `));
      const sentMid = sentW.length;
      await ws.addApplicantNameCase(fakeClientW, { userId: APP, typed: 'Newbie 1', names: ['Newbie 1'] });
      ok('applicant: filing again replaces the line with no new ping',
        sentW.length === sentMid && panelDescW(panelMsgW()).includes('applied as Newbie 1.')
        && !panelDescW(panelMsgW()).includes('Newbie One'));
      ok('applicant: bad input returns false and never throws',
        (await ws.addApplicantNameCase(fakeClientW, {})) === false
        && (await ws.addApplicantNameCase(null, { userId: APP, typed: 'x', names: ['x'] })) === false
        && (await ws.addApplicantNameCase(fakeClientW, { userId: APP, typed: 'x', names: [] })) === false);
      womM.getStats = async () => null; // lookup fails: keep the case
      await ws.runSweep(fakeClientW);
      ok('applicant: the sweep keeps the case when a lookup fails and never prunes it',
        !!ws.loadState().appCases[APP] && panelDescW(panelMsgW()).includes(`<@${APP}>`));
      womM.getStats = async () => ({ notFound: true });
      await ws.runSweep(fakeClientW);
      ok('applicant: the sweep keeps the case while the name is still not found', !!ws.loadState().appCases[APP]);
      womM.getStats = async () => ({ combat: 3 });
      const appPingId = ws.loadState().pings[`applicant:${APP}`];
      await ws.runSweep(fakeClientW);
      ok('applicant: the sweep clears the case when the name resolves on WOM and takes its ping down',
        !ws.loadState().appCases[APP] && deletesW.includes(appPingId)
        && panelDescW(panelMsgW()) === 'Nothing open. Discord and the Wise Old Man group match.');
      womM.getStats = async () => { throw new Error('should not be called'); };
      await ws.addApplicantNameCase(fakeClientW, { userId: APP, typed: 'Linked Name', names: ['Linked Name'] });
      writeFixtureW('rsn-links.json', { [APP]: { rsns: ['linked name'] } });
      await ws.runSweep(fakeClientW);
      ok('applicant: the sweep clears the case when rsn-links has the name for that user', !ws.loadState().appCases[APP]);
      await ws.addApplicantNameCase(fakeClientW, { userId: APP, typed: 'Dismiss Me', names: ['Dismiss Me'] });
      const settledBeforeDismiss = fs.readFileSync(path.join(DATA, 'sync-settled.json'), 'utf8');
      await tap(buttonIdFor('Dismiss Me'));
      ok('applicant: ✅ dismisses in panel state only and never writes sync-settled',
        !ws.loadState().appCases[APP] && fs.readFileSync(path.join(DATA, 'sync-settled.json'), 'utf8') === settledBeforeDismiss);

      // Clear All: confirm step, then every case handled per kind.
      await ws.addApplicantNameCase(fakeClientW, { userId: APP, typed: 'Bulk', names: ['Bulk'] });
      const askAll = await tap('womsync:clearall');
      ok('womsync buttons: Clear All asks for a confirm first, nothing changes yet',
        askAll[0][0] === 'reply' && askAll[0][1].content === ws.TEXT.clearAllConfirm(1)
        && askAll[0][1].components[0].toJSON().components.map((b) => b.custom_id).join(',') === 'womsync:confirmclear,womsync:cancelclear'
        && !!ws.loadState().appCases[APP]);
      const cancelled = await tap('womsync:cancelclear');
      ok('womsync buttons: Cancel leaves everything in place', cancelled[0][1].content === ws.TEXT.cancelled && !!ws.loadState().appCases[APP]);
      const confirmed = await tap('womsync:confirmclear');
      ok('womsync buttons: confirmed Clear All clears the cases',
        !ws.loadState().appCases[APP] && confirmed.some((c) => c[0] === 'editReply' && c[1].content === ws.TEXT.clearAllDone(1, 0)));
      ok('womsync buttons: Clear All with nothing open says so',
        (await tap('womsync:clearall'))[0][1].content === ws.TEXT.clearAllNothing);
      ok('womsync buttons: a stale case button answers that it is gone',
        (await tap('womsync:done:deadbeef0000')).some((c) => c[0] === 'editReply' && c[1].content === ws.TEXT.caseGone));

      // Clan removal (Dec 8, 2026 ruling): onClanRemove files the
      // removal case and one owner-only ping at once for a person
      // who is still in the guild, and neither a repeat call nor
      // the daily sweep reports it a second time. Once the names
      // are out of the group the case stands down.
      UW.clanout = '990000000000000205';
      guildMembersW.set(UW.clanout, { id: UW.clanout, displayName: 'Clan Out', user: { username: 'clanout' } });
      guildCacheM.invalidateCache();
      groupStub = ['Clan Out Rsn'];
      const clanSent0 = sentW.length;
      const postedClan = await ws.onClanRemove(fakeClientW, { userId: UW.clanout, name: 'Clan Out', rsns: ['Clan Out Rsn'] });
      const clanSends = sentW.slice(clanSent0);
      const clanPings = clanSends.filter((x) => typeof x.content === 'string' && x.content);
      ok('womsync: a clan removal posts its case and one owner-only ping at once, person still in the guild',
        postedClan === true && clanPings.length === 1
        && clanPings[0].content.startsWith(`<@&${ws.PING_ROLE_ID}> `)
        && clanPings[0].content.includes('Clan Out')
        && panelDescW(panelMsgW()).includes('Clan Out (Clan Out Rsn)'),
        JSON.stringify(clanSends.map((x) => x.content || 'panel')));
      ok('womsync: the clan-removal departure is snapshotted as a panel removal',
        !!depM.loadDeparted()[UW.clanout] && depM.loadDeparted()[UW.clanout].via === 'panel');
      const clanSent1 = sentW.length;
      ok('womsync: a repeat clan-removal call and the daily sweep never re-report it',
        (await ws.onClanRemove(fakeClientW, { userId: UW.clanout, name: 'Clan Out', rsns: ['Clan Out Rsn'] })) === false
        && (await ws.runSweep(fakeClientW)) === false
        && sentW.length === clanSent1);
      groupStub = [];
      const sweptClan = await ws.runSweep(fakeClientW);
      ok('womsync: the clan-removal case clears once the names are out of the group',
        sweptClan === true && !ws.loadState().cases.some((c) => c.key.includes(UW.clanout))
        && !depM.loadDeparted()[UW.clanout]);

      // WOM unreachable: no alerts, no crash, from either trigger.
      womM.getGroupMembers = async () => null;
      const sendsDown = sentW.length;
      const failSweep = await ws.runSweep(fakeClientW);
      ok('womsync: a failed WOM fetch stays silent', failSweep === false && sentW.length === sendsDown);

      // The existing thread is found next run (archived search), not recreated.
      const st2 = ws.loadState();
      st2.threadId = null; st2.messageId = null; ws.saveState(st2);
      womM.getGroupMembers = async () => groupStub;
      await ws.runSweep(fakeClientW);
      ok('womsync: an existing archived WOM Sync thread is found by name, not recreated',
        threadCreates === 1 && ws.loadState().threadId === 'wom-thread-1');

      await ws.onMemberRejoin(fakeClientW, UW.leaver);
      ok('womsync: a rejoin clears the departed entry', !depM.loadDeparted()[UW.leaver]);
      const ccSrcW = fs.readFileSync(path.join(__dirname, '..', 'src', 'cc-checklist.js'), 'utf8');
      const wsSrcW = fs.readFileSync(path.join(__dirname, '..', 'src', 'wom-sync', 'wom-sync-alerts.js'), 'utf8');
      const btnSrcW = fs.readFileSync(path.join(__dirname, '..', 'src', 'buttons.js'), 'utf8');
      ok('ccwom: the CC checklist no longer creates WOM entries and the flow does not call it',
        !ccSrcW.includes('addWomEntry') && !ccSrcW.includes('removeWomEntry') && !wsSrcW.includes('addWomEntry')
        && !wsSrcW.includes('CC_UPDATER') && !wsSrcW.includes('ccUpdaterRoleId'));
      ok('womsync: the panel buttons route through buttons.js', btnSrcW.includes("kind === 'womsync'"));
    } finally {
      womM.getGroupMembers = realGroupFetch;
      womM.getStats = realGetStats;
      S.fetchCard = realFetchCardW;
      guildCacheM.invalidateCache();
      restoreW();
    }
  }

  sec('AB. role watch + role sync panel');

  // Role watch (Nov 25, 2026): staff promote guests to members by
  // editing Discord roles by hand, and the watcher lines the
  // records up behind the move (standing flip, Initiate, CC
  // checklist entry, comp roster refresh, welcome, one staff line)
  // and flags the two cases staff must decide. The pure classifier
  // runs on fake role sets here; the wrappers run against fixture
  // data files with fake members. Every file the fixtures touch is
  // restored byte for byte afterwards.
  {
    const rw = require(path.join(__dirname, '..', 'src', 'staff', 'role-watch.js'));
    const cfgR = require(path.join(__dirname, '..', 'src', 'config.js'));
    const guildCacheR = require(path.join(__dirname, '..', 'src', 'guild-cache.js'));
    const compRosterM = require(path.join(__dirname, '..', 'src', 'competitions', 'comp-roster.js'));
    const womWarmM = require(path.join(__dirname, '..', 'src', 'wom-warm.js'));
    const indexSrcR = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
    const womSyncSrcR = fs.readFileSync(path.join(__dirname, '..', 'src', 'wom-sync', 'wom-sync-alerts.js'), 'utf8');
    const GIDR = cfgR.guildId;
    const IRON = cfgR.roles.member;
    const UNBOUND = cfgR.roles.main; // a label only, never an access role
    const GUEST = cfgR.recruit.types.guest.roleId;
    const FRIEND = cfgR.roles.friend;
    const INITIATE = cfgR.seniorityRanks.find((r) => r.minMonths === 0).roleId;
    const PING = '1558000000000000001'; // a non-access role stand-in
    const asSet = (...ids) => new Set(ids);

    // Wiring: the live hook sits in the GuildMemberUpdate handler,
    // the sweep rides the WOM module's daily 14:00 UTC pass, and
    // the old weekly uncovered-members report is no longer called
    // (its module and its other functions stay in place).
    ok('rolewatch: index hooks the watcher into GuildMemberUpdate',
      indexSrcR.includes("require('./staff/role-watch')")
      && indexSrcR.includes('onRoleWatchUpdate(client, oldMember, newMember)'));
    ok('rolewatch: the role sweep rides the daily WOM pass',
      womSyncSrcR.includes('roleWatch.runSweep(client, { rethrow: true })'));
    ok('rolewatch: the old weekly WOM report is retired',
      !indexSrcR.includes('reportUncoveredMembers')
      && typeof womWarmM.warmMemberStats === 'function'
      && typeof womWarmM.reportUncoveredMembers === 'function');

    // Panel strings, word for word (approved Nov 26, 2026).
    const PT = require(path.join(__dirname, '..', 'src', 'ranks', 'role-sync-panel.js')).TEXT;
    ok('rolesync: panel strings word for word',
      PT.title === '⛧ Role Sync ⛧'
      && PT.flagsHeading === 'Needs a staff call'
      && PT.flag.demotion(1, '42', 100) === '**1.** <@42>: member on record, no member role. <t:100:R>'
      && PT.flag.norecord(2, '42', 100) === '**2.** <@42>: member role, no record. <t:100:R>'
      && PT.flag.friend(3, '42', 100) === '**3.** <@42>: standing record, but holds Friend of the Clan instead of a member/guest role. <t:100:R>'
      && PT.flagsEmpty === 'Nothing needs a staff call.'
      && PT.recentHeading === 'Done by the bot'
      && PT.recent.promote('42', 100) === '<@42> set to member. Checklist entry added. <t:100:R>'
      && PT.recent.repair('42', 100) === '<@42> record fixed to member. Checklist entry added. <t:100:R>'
      && PT.recent.demote('42', 100, true) === '<@42> set to guest. Rank role removed. <t:100:R>'
      && PT.recent.demote('42', 100, false) === '<@42> set to guest. <t:100:R>'
      && PT.recent.friend('42', 100) === '<@42> moved to Friend of the Clan. Record cleared. <t:100:R>'
      && PT.recentEmpty === 'Nothing in the last 7 days.'
      && PT.allClear === 'All caught up. Roles and records match.'
      && PT.footer === 'Fix opens their record. A row clears once roles and record agree.'
      && PT.fixButton(3) === 'Fix 3'
      && PT.fixGone === 'That one is already sorted.'
      && PT.staffOnly === 'That button is for staff only.');
    ok('rolewatch: the old staff-line strings and posters are gone',
      rw.TEXT === undefined && rw.postToChecklist === undefined);

    // The classifier, case by case.
    const cls = (standing, roleIds, isBot = false) => rw.classify({ standing, roleIds, isBot });
    ok('rolewatch: guest with the Member role promotes', cls('guest', asSet(IRON, GUEST)) === 'promote');
    ok('rolewatch: guest with only the Unbound label is left alone', cls('guest', asSet(UNBOUND, GUEST)) === null);
    ok('rolewatch: guest with no member role is left alone', cls('guest', asSet(GUEST)) === null);
    ok('rolewatch: member with a member role is consistent', cls('member', asSet(IRON)) === null);
    ok('rolewatch: member holding only Guest is a hand swap to guest', cls('member', asSet(GUEST)) === 'demote');
    ok('rolewatch: member holding Guest and a member role is left alone', cls('member', asSet(GUEST, IRON)) === null);
    ok('rolewatch: member with no access role flags demotion drift', cls('member', asSet(PING)) === 'demotion');
    ok('rolewatch: no record with a member role flags for staff', cls(null, asSet(IRON)) === 'norecord');
    ok('rolewatch: no record with only a non-access role is untouched', cls(null, asSet(PING)) === null);
    ok('rolewatch: Friend holders with no record or a held access role are exempt',
      cls('guest', asSet(IRON, FRIEND)) === null
      && cls('guest', asSet(GUEST, FRIEND)) === null
      && cls(null, asSet(IRON, FRIEND)) === null);
    ok('rolewatch: a standing record holding Friend and no access role is classed friend',
      cls('guest', asSet(FRIEND)) === 'friend'
      && cls('member', asSet(FRIEND)) === 'friend');
    ok('rolewatch: Friend gain or loss wakes the watcher',
      rw.friendChanged(asSet(GUEST), asSet(GUEST, FRIEND)) === true
      && rw.friendChanged(asSet(FRIEND), asSet(FRIEND)) === false);
    ok('rolewatch: bots are exempt', cls('guest', asSet(IRON), true) === null && cls(null, asSet(IRON), true) === null);
    ok('rolewatch: an unrecognised standing is left alone', cls('weird', asSet(IRON)) === null);

    // The access gate: only access-role changes wake the watcher.
    ok('rolewatch: access gate sees member and guest changes',
      rw.accessChanged(asSet(GUEST), asSet(IRON)) === true
      && rw.accessChanged(asSet(), asSet(GUEST)) === true);
    ok('rolewatch: access gate ignores cosmetic changes',
      rw.accessChanged(asSet(IRON), asSet(IRON, INITIATE)) === false
      && rw.accessChanged(asSet(IRON), asSet(IRON)) === false);

    // Wrappers against fixture files and fake members.
    const touchedR = ['membership.json', 'rsn-links.json', 'cc-checklist.json', 'role-watch.json'];
    const savedR = {};
    for (const name of touchedR) {
      const p = path.join(DATA, name);
      savedR[name] = fs.existsSync(p) ? fs.readFileSync(p) : null;
    }
    const snapPathR = path.join(DATA, 'plugin-sync', 'roles-snapshot.json');
    const savedSnapR = fs.existsSync(snapPathR) ? fs.readFileSync(snapPathR) : null;
    const writeFixtureR = (name, obj) => fs.writeFileSync(path.join(DATA, name), JSON.stringify(obj));
    const restoreR = () => {
      for (const name of touchedR) {
        const p = path.join(DATA, name);
        if (savedR[name] === null) { try { fs.unlinkSync(p); } catch {} }
        else fs.writeFileSync(p, savedR[name]);
      }
      if (savedSnapR === null) { try { fs.unlinkSync(snapPathR); } catch {} }
      else fs.writeFileSync(snapPathR, savedSnapR);
    };
    const readMembershipR = () => JSON.parse(fs.readFileSync(path.join(DATA, 'membership.json'), 'utf8'))[GIDR];
    const readCcR = () => JSON.parse(fs.readFileSync(path.join(DATA, 'cc-checklist.json'), 'utf8'));
    const readStateR = () => JSON.parse(fs.readFileSync(path.join(DATA, 'role-watch.json'), 'utf8'));

    const UR = {
      promo: '990000000000000301', demoted: '990000000000000302', stray: '990000000000000303',
      friend: '990000000000000304', quiet: '990000000000000305', repair: '990000000000000306', guestSwap: '990000000000000312',
      sweepDemoted: '990000000000000307', stray2: '990000000000000308', turtle: '990000000000000309',
      snapStray: '990000000000000310', bot: '990000000000000311', clearMe: '990000000000000313',
      friendM: '990000000000000314', friendG: '990000000000000315', friendNone: '990000000000000316',
    };
    writeFixtureR('membership.json', {
      [GIDR]: {
        [UR.promo]: { standing: 'guest', at: Date.now(), via: 'approval' },
        [UR.demoted]: { standing: 'member', at: Date.now(), via: 'approval' },
        [UR.friend]: { standing: 'guest', at: Date.now(), via: 'approval' },
        [UR.quiet]: { standing: 'member', at: Date.now(), via: 'approval' },
        [UR.repair]: { standing: 'guest', at: Date.now(), via: 'approval' },
        [UR.sweepDemoted]: { standing: 'member', at: Date.now(), via: 'approval' },
        [UR.guestSwap]: { standing: 'member', at: Date.now(), via: 'approval' },
      },
    });
    const linkR = (rsn) => ({ rsns: [rsn], active: rsn, verified: [] });
    writeFixtureR('rsn-links.json', {
      [UR.promo]: linkR('Promo Rsn'),
      [UR.demoted]: linkR('Demoted Rsn'),
      [UR.friend]: linkR('Friend Rsn'),
      [UR.quiet]: linkR('Quiet Rsn'),
      [UR.repair]: linkR('Repair Rsn'),
      [UR.guestSwap]: linkR('Swap Rsn'),
    });
    writeFixtureR('cc-checklist.json', { entries: [], messageId: null, page: 0 });
    try { fs.unlinkSync(path.join(DATA, 'role-watch.json')); } catch {}

    const panelM = require(path.join(__dirname, '..', 'src', 'ranks', 'role-sync-panel.js'));
    const settledPathR = path.join(DATA, 'sync-settled.json');
    const savedSettledR = fs.existsSync(settledPathR) ? fs.readFileSync(settledPathR) : null;
    const stateFileR = path.join(DATA, 'role-watch.json');
    const resetStateR = () => { try { fs.unlinkSync(stateFileR); } catch {} };
    resetStateR();

    // The panel thread: a fake thread that stores messages, counts
    // sends and edits, and throws Unknown Message for a missing id.
    // The test points config.roleSync.threadId at a thread id of its
    // own (restored afterwards), so CC checklist posts and panel
    // posts stay apart.
    const panelThreadId = '990000000000009001';
    const roleSyncBefore = cfgR.roleSync;
    ok('rolesync: config.roleSync is gone (Role Sync panel folded into Owner Controls, thread deleted)',
      !roleSyncBefore || !roleSyncBefore.threadId);
    cfgR.roleSync = { threadId: panelThreadId };
    const panelMsgs = new Map();
    const sentR = [];
    let panelSeq = 0;
    let panelEdits = 0;
    const fakePanelThread = {
      id: panelThreadId,
      archived: false,
      isThread: () => true,
      setArchived: async () => { fakePanelThread.archived = false; },
      messages: {
        fetch: async (id) => {
          const m = panelMsgs.get(id);
          if (!m) { const e = new Error('Unknown Message'); e.code = 10008; throw e; }
          return m;
        },
      },
      send: async (opts) => {
        const m = {
          id: `panel-${++panelSeq}`, payload: opts,
          edit: async (o) => { m.payload = o; panelEdits++; return m; },
        };
        panelMsgs.set(m.id, m);
        sentR.push(opts);
        return m;
      },
    };
    const generalSentR = [];
    const fakeGeneralR = { send: async (opts) => { generalSentR.push(opts); return { id: 'rolewatch-general' }; } };
    const channelsR = () => new Map([[cfgR.recruit.generalChannelId, fakeGeneralR], [panelThreadId, fakePanelThread]]);
    const fakeMemberR = (id, name, roleIds, isBot = false) => {
      const cache = new Map(roleIds.map((r) => [r, { id: r }]));
      return {
        id, displayName: name, user: { username: name.toLowerCase(), bot: isBot },
        roles: {
          cache,
          add: async (roleId) => { cache.set(roleId, { id: roleId }); return {}; },
          remove: async (roleId) => { cache.delete(roleId); return {}; },
        },
      };
    };
    const liveGuildR = (members) => ({
      id: GIDR,
      members: { cache: new Map(members.map((m) => [m.id, m])) },
      channels: { cache: channelsR() },
    });
    const liveClientR = (guild) => ({
      channels: { fetch: async () => fakePanelThread },
      guilds: { cache: new Map([[GIDR, guild]]) },
    });
    // There is no standing panel message any more: the status text is the
    // role-sync render of the saved state, exactly what the Owner
    // Controls Sync seniority answer shows.
    const panelDesc = () => panelM.buildEmbed(panelM.loadState()).data.description || '';
    const openKeys = () => Object.keys(panelM.loadState().open).sort();
    const err10007 = () => { const e = new Error('Unknown Member'); e.code = 10007; return e; };

    let rosterRefreshes = 0;
    const realScheduleRefresh = compRosterM.scheduleRefresh;
    compRosterM.scheduleRefresh = () => { rosterRefreshes++; };
    guildCacheR.invalidateCache();
    try {
      // ---- State migration ------------------------------------------
      const V1 = 1764160000000;
      fs.writeFileSync(stateFileR, JSON.stringify({ sent: {
        'demotion:111': V1, 'norecord:222': V1 + 5000, 'demote:333': V1,
      } }));
      const mig = panelM.loadState();
      ok('rolesync: a v1 file migrates to open flags with the old timestamps',
        mig.version === 2 && mig.messageId === null
        && Object.keys(mig.open).sort().join() === 'demotion:111,norecord:222'
        && mig.open['demotion:111'].since === Math.floor(V1 / 1000)
        && mig.open['demotion:111'].action === 'demotion' && mig.open['demotion:111'].userId === '111'
        && mig.open['norecord:222'].since === Math.floor((V1 + 5000) / 1000)
        && !('demote:333' in mig.open) && mig.recent.length === 0,
        JSON.stringify(mig));
      fs.writeFileSync(stateFileR, '{ not json');
      const corrupt = panelM.loadState();
      ok('rolesync: a corrupt state file reads as empty',
        corrupt.version === 2 && Object.keys(corrupt.open).length === 0 && corrupt.recent.length === 0);
      resetStateR();

      // ---- Embed build ----------------------------------------------
      const nowSec = Math.floor(Date.now() / 1000);
      const stBoth = {
        messageId: null, page: 0,
        open: {
          'demotion:101': { action: 'demotion', userId: '101', since: nowSec - 300 },
          'norecord:102': { action: 'norecord', userId: '102', since: nowSec - 100 },
        },
        recent: [
          { action: 'promote', userId: '201', at: nowSec - 60, rankRemoved: false },
          { action: 'demote', userId: '202', at: nowSec - 90, rankRemoved: true },
        ],
      };
      const descBoth = panelM.buildEmbed(stBoth).data.description;
      ok('rolesync: both sections render from state',
        descBoth.includes('**Needs a staff call**') && descBoth.includes('**Done by the bot**')
        && descBoth.includes(`**1.** <@101>: member on record, no member role. <t:${nowSec - 300}:R>`)
        && descBoth.includes(`**2.** <@102>: member role, no record. <t:${nowSec - 100}:R>`)
        && descBoth.includes(`<@201> set to member. Checklist entry added. <t:${nowSec - 60}:R>`)
        && descBoth.includes(`<@202> set to guest. Rank role removed. <t:${nowSec - 90}:R>`)
        && !descBoth.includes('All caught up'),
        descBoth);
      const stFlagsOnly = { ...stBoth, recent: [] };
      const descFlagsOnly = panelM.buildEmbed(stFlagsOnly).data.description;
      const descRecentOnly = panelM.buildEmbed({ ...stBoth, open: {} }).data.description;
      ok('rolesync: an empty section shows its own empty line',
        descFlagsOnly.includes('Nothing in the last 7 days.')
        && descRecentOnly.includes('Nothing needs a staff call.'));
      const embedClear = panelM.buildEmbed({ messageId: null, page: 0, open: {}, recent: [] });
      ok('rolesync: the all-clear text shows when both sections are empty',
        embedClear.data.description === 'All caught up. Roles and records match.'
        && panelM.buildButtons({ open: {}, recent: [], page: 0 }).length === 0);
      const manyOpen = {};
      for (let i = 1; i <= 7; i++) manyOpen[`demotion:30${i}`] = { action: 'demotion', userId: `30${i}`, since: nowSec - 1000 + i };
      const pg0 = { messageId: null, page: 0, open: manyOpen, recent: [] };
      const pg1 = { ...pg0, page: 1 };
      const d0 = panelM.buildEmbed(pg0).data.description;
      const d1 = panelM.buildEmbed(pg1).data.description;
      const b0 = panelM.buildButtons(pg0);
      const b1 = panelM.buildButtons(pg1);
      ok('rolesync: flags are numbered and paged at 5; the buttons carry page 0 only (no paging row; Owner Controls answer)',
        d0.includes('**5.** <@305>') && !d0.includes('**6.**')
        && d1.includes('**6.** <@306>') && d1.includes('**7.** <@307>') && !d1.includes('**5.**')
        && b0.length === 1 && b0[0].components.length === 5
        && b0[0].components[0].data.custom_id === 'rsync:fix:301'
        && b0[0].components[0].data.label === 'Fix 1'
        && b1.length === 1 && b1[0].components.length === 5 && b1[0].components[0].data.label === 'Fix 1',
        JSON.stringify({ d0, d1 }));
      ok('rolesync: one page of flags has no paging row',
        panelM.buildButtons(stFlagsOnly).length === 1);

      // ---- recordAction ---------------------------------------------
      resetStateR();
      for (let i = 1; i <= 12; i++) panelM.recordAction('promote', `40${i}`, { at: nowSec - 1000 + i });
      const rec12 = panelM.loadState().recent;
      ok('rolesync: recordAction keeps newest first and trims to 10',
        rec12.length === 10 && rec12[0].userId === '4012' && rec12[9].userId === '403',
        JSON.stringify(rec12.map((r) => r.userId)));
      panelM.recordAction('repair', '499', { at: nowSec - 8 * 86400 });
      panelM.recordAction('demote', '498', { rankRemoved: true });
      const recAged = panelM.loadState().recent;
      ok('rolesync: recordAction drops entries older than 7 days on write',
        !recAged.some((r) => r.userId === '499')
        && recAged[0].userId === '498' && recAged[0].rankRemoved === true && recAged.length === 10,
        JSON.stringify(recAged.map((r) => r.userId)));
      resetStateR();

      // ---- Refresh ----------------------------------------------------
      ok('rolesync: the standing-panel surface is gone from the module',
        !('refresh' in panelM) && !('panelHome' in panelM) && !('commands' in panelM) && typeof panelM.currentState === 'function');
      const GROUP = {
        resolved: '990000000000000401', settledU: '990000000000000402', left: '990000000000000403',
        errU: '990000000000000404', valid: '990000000000000405',
      };
      writeFixtureR('membership.json', {
        [GIDR]: {
          [GROUP.resolved]: { standing: 'member', at: Date.now(), via: 'approval' },
          [GROUP.settledU]: { standing: 'member', at: Date.now(), via: 'approval' },
          [GROUP.valid]: { standing: 'member', at: Date.now(), via: 'approval' },
        },
      });
      fs.writeFileSync(settledPathR, JSON.stringify({ userIds: [GROUP.settledU], rsns: [] }));
      const refGuild = {
        id: GIDR,
        channels: { cache: channelsR() },
        members: {
          cache: new Map([
            [GROUP.resolved, fakeMemberR(GROUP.resolved, 'Resolved', [IRON])],
            [GROUP.settledU, fakeMemberR(GROUP.settledU, 'SettledU', [PING])],
            [GROUP.valid, fakeMemberR(GROUP.valid, 'Valid', [PING])],
          ]),
          fetch: async (id) => {
            if (id === GROUP.left) throw err10007();
            throw new Error('network down');
          },
        },
      };
      // Flag re-check.
      resetStateR();
      const base = panelM.loadState();
      base.open = {
        [`demotion:${GROUP.resolved}`]: { action: 'demotion', userId: GROUP.resolved, since: nowSec - 500 },
        [`norecord:${GROUP.settledU}`]: { action: 'norecord', userId: GROUP.settledU, since: nowSec - 500 },
        [`norecord:${GROUP.left}`]: { action: 'norecord', userId: GROUP.left, since: nowSec - 500 },
        [`norecord:${GROUP.errU}`]: { action: 'norecord', userId: GROUP.errU, since: nowSec - 500 },
        [`demotion:${GROUP.valid}`]: { action: 'demotion', userId: GROUP.valid, since: nowSec - 500 },
      };
      panelM.saveState(base);
      await panelM.currentState(refGuild);
      const keysAfter = openKeys();
      ok('rolesync: the re-check drops resolved, settled and departed flags and keeps the rest',
        keysAfter.join() === [`demotion:${GROUP.valid}`, `norecord:${GROUP.errU}`].sort().join(),
        JSON.stringify(keysAfter));
      ok('rolesync: a flag dropped by the re-check is also gone from the rendered text',
        !panelDesc().includes(`<@${GROUP.resolved}>`) && panelDesc().includes(`<@${GROUP.valid}>`)
        && panelDesc().includes(`<@${GROUP.errU}>`));
      const errKept = keysAfter.includes(`norecord:${GROUP.errU}`);
      ok('rolesync: a fetch error keeps the flag', errKept);

      // ---- Fix button -------------------------------------------------
      const replies = [];
      const mkInteraction = (customId, staff) => ({
        customId, guildId: GIDR,
        member: { roles: { cache: { some: () => staff } }, permissions: { has: () => false } },
        reply: async (o) => { replies.push(o); },
      });
      replies.length = 0;
      await panelM.handleRoleSyncButton(mkInteraction(`rsync:fix:${GROUP.valid}`, false));
      ok('rolesync: the Fix button is staff only',
        replies.length === 1 && replies[0].content === 'That button is for staff only.' && replies[0].ephemeral === true);
      replies.length = 0;
      await panelM.handleRoleSyncButton(mkInteraction(`rsync:fix:${GROUP.valid}`, true));
      const wcM = require(path.join(__dirname, '..', 'src', 'staff', 'website-controls.js'));
      const expectPayload = wcM.standingPayload(GIDR, GROUP.valid);
      ok('rolesync: Fix on a live flag replies with the standing payload',
        replies.length === 1 && replies[0].ephemeral === true
        && replies[0].content === expectPayload.content
        && replies[0].content === `<@${GROUP.valid}> is recorded as a member.`
        && replies[0].components.length === expectPayload.components.length
        && replies[0].components[0].components[0].data.custom_id === `webctl:set:member:${GROUP.valid}`);
      replies.length = 0;
      await panelM.handleRoleSyncButton(mkInteraction(`rsync:fix:${GROUP.resolved}`, true));
      ok('rolesync: Fix on a cleared flag replies with the already-sorted line',
        replies.length === 1 && replies[0].content === 'That one is already sorted.' && replies[0].ephemeral === true);

      // ---- Role-watch integration -------------------------------------
      resetStateR();
      panelMsgs.clear();
      if (savedSettledR === null) { try { fs.unlinkSync(settledPathR); } catch {} }
      else fs.writeFileSync(settledPathR, savedSettledR);
      writeFixtureR('membership.json', {
        [GIDR]: {
          [UR.promo]: { standing: 'guest', at: Date.now(), via: 'approval' },
          [UR.demoted]: { standing: 'member', at: Date.now(), via: 'approval' },
          [UR.friend]: { standing: 'guest', at: Date.now(), via: 'approval' },
          [UR.quiet]: { standing: 'member', at: Date.now(), via: 'approval' },
          [UR.repair]: { standing: 'guest', at: Date.now(), via: 'approval' },
          [UR.sweepDemoted]: { standing: 'member', at: Date.now(), via: 'approval' },
          [UR.guestSwap]: { standing: 'member', at: Date.now(), via: 'approval' },
          [UR.clearMe]: { standing: 'member', at: Date.now(), via: 'approval' },
          [UR.friendM]: { standing: 'member', at: Date.now(), via: 'approval' },
          [UR.friendG]: { standing: 'guest', at: Date.now(), via: 'approval' },
        },
      });
      const sendsStart = sentR.length;

      // Live promotion: a guest gains Iron Sworn by hand.
      const promoNew = fakeMemberR(UR.promo, 'Promo', [GUEST, IRON, PING]);
      const promoOld = fakeMemberR(UR.promo, 'Promo', [GUEST, PING]);
      const promoGuild = liveGuildR([promoNew]);
      promoNew.guild = promoGuild; promoOld.guild = promoGuild;
      const promoted = await rw.onMemberUpdate(liveClientR(promoGuild), promoOld, promoNew, { settleMs: 0 });
      const stPromo = panelM.loadState();
      ok('rolewatch: a hand promotion lines everything up and records a recent action',
        promoted === true
        && readMembershipR()[UR.promo].standing === 'member'
        && readMembershipR()[UR.promo].via === 'role-watch'
        && promoNew.roles.cache.has(INITIATE)
        && readCcR().entries.some((e) => e.userId === UR.promo && e.oldRank === 'None' && e.newRank === 'Initiate')
        && rosterRefreshes >= 1
        && generalSentR.length === 1 && generalSentR[0].content.includes(`<@${UR.promo}> has now become a member of Oath Forsaken.`)
        && stPromo.recent.length === 1 && stPromo.recent[0].action === 'promote' && stPromo.recent[0].userId === UR.promo
        && panelDesc().includes(`<@${UR.promo}> set to member. Checklist entry added.`),
        JSON.stringify(stPromo));
      ok('rolewatch: a live promotion posts nothing to any panel thread (no standing panel)',
        sentR.length === sendsStart && panelEdits === 0,
        JSON.stringify({ n: sentR.length, start: sendsStart }));
      const promotedAgain = await rw.onMemberUpdate(liveClientR(promoGuild), promoOld, promoNew, { settleMs: 0 });
      ok('rolewatch: a repeat promotion event does nothing twice',
        promotedAgain === false && panelM.loadState().recent.length === 1 && generalSentR.length === 1);

      // A cosmetic change is ignored; a bot role change is ignored.
      const cosOld = fakeMemberR(UR.quiet, 'Quiet', [IRON]);
      const cosNew = fakeMemberR(UR.quiet, 'Quiet', [IRON, INITIATE]);
      cosOld.guild = promoGuild; cosNew.guild = promoGuild;
      const cosmetic = await rw.onMemberUpdate(liveClientR(promoGuild), cosOld, cosNew, { settleMs: 0 });
      ok('rolewatch: a cosmetic role change is ignored', cosmetic === false && panelM.loadState().recent.length === 1);
      const botOld = fakeMemberR(UR.bot, 'Botty', [], true);
      const botNew = fakeMemberR(UR.bot, 'Botty', [IRON], true);
      botOld.guild = promoGuild; botNew.guild = promoGuild;
      const botSeen = await rw.onMemberUpdate(liveClientR(promoGuild), botOld, botNew, { settleMs: 0 });
      ok('rolewatch: a bot role change is ignored', botSeen === false && openKeys().length === 0);

      // Demotion drift: a panel row, no record change, no repeat.
      const demOld = fakeMemberR(UR.demoted, 'Demoted', [IRON]);
      const demNew = fakeMemberR(UR.demoted, 'Demoted', [PING]);
      const demGuild = liveGuildR([demNew]);
      demOld.guild = demGuild; demNew.guild = demGuild;
      const editsPre = panelEdits;
      const demotedOnce = await rw.onMemberUpdate(liveClientR(demGuild), demOld, demNew, { settleMs: 0 });
      ok('rolewatch: losing the last member role opens a panel row and changes nothing',
        demotedOnce === true && openKeys().join() === `demotion:${UR.demoted}`
        && panelEdits === editsPre && sentR.length === sendsStart
        && panelDesc().includes(`<@${UR.demoted}>: member on record, no member role.`)
        && readMembershipR()[UR.demoted].standing === 'member',
        JSON.stringify({ k: openKeys(), e: panelEdits - editsPre, n: sentR.length - sendsStart, d: panelDesc() }));
      const demotedTwice = await rw.onMemberUpdate(liveClientR(demGuild), demOld, demNew, { settleMs: 0 });
      ok('rolewatch: the same demotion drift never opens twice',
        demotedTwice === false && openKeys().length === 1);

      // No record: a panel row, and no standing is created.
      const strayOld = fakeMemberR(UR.stray, 'Stray', [PING]);
      const strayNew = fakeMemberR(UR.stray, 'Stray', [PING, IRON]);
      const strayGuild = liveGuildR([strayNew]);
      strayOld.guild = strayGuild; strayNew.guild = strayGuild;
      const straySeen = await rw.onMemberUpdate(liveClientR(strayGuild), strayOld, strayNew, { settleMs: 0 });
      ok('rolewatch: a member role with no record opens a panel row and creates nothing',
        straySeen === true && openKeys().includes(`norecord:${UR.stray}`)
        && panelDesc().includes(`<@${UR.stray}>: member role, no record.`)
        && !readMembershipR()[UR.stray]);

      // Friend holder gaining a member role: exempt, untouched.
      const frOld = fakeMemberR(UR.friend, 'Friend', [GUEST, FRIEND]);
      const frNew = fakeMemberR(UR.friend, 'Friend', [GUEST, FRIEND, IRON]);
      const frGuild = liveGuildR([frNew]);
      frOld.guild = frGuild; frNew.guild = frGuild;
      const friendSeen = await rw.onMemberUpdate(liveClientR(frGuild), frOld, frNew, { settleMs: 0 });
      ok('rolewatch: a Friend holder is exempt from the live watch',
        friendSeen === false && readMembershipR()[UR.friend].standing === 'guest'
        && !openKeys().some((k) => k.endsWith(UR.friend)));

      // Recorded member made Friend by hand (Guest/member roles
      // gone, Friend added): the record is cleared live, the comp
      // roster refreshes, one recent action, no flag.
      const fmOld = fakeMemberR(UR.friendM, 'FriendM', [IRON]);
      const fmNew = fakeMemberR(UR.friendM, 'FriendM', [FRIEND]);
      const fmGuild = liveGuildR([fmNew]);
      fmOld.guild = fmGuild; fmNew.guild = fmGuild;
      const refreshesPreFriend = rosterRefreshes;
      const fmSeen = await rw.onMemberUpdate(liveClientR(fmGuild), fmOld, fmNew, { settleMs: 0 });
      ok('rolewatch: a recorded member given Friend has the record cleared live',
        fmSeen === true && !(UR.friendM in readMembershipR())
        && rosterRefreshes > refreshesPreFriend
        && panelM.loadState().recent[0].action === 'friend' && panelM.loadState().recent[0].userId === UR.friendM
        && panelDesc().includes(`<@${UR.friendM}> moved to Friend of the Clan. Record cleared.`)
        && !openKeys().some((k) => k.endsWith(UR.friendM)));
      const fmAgain = await rw.onMemberUpdate(liveClientR(fmGuild), fmOld, fmNew, { settleMs: 0 });
      ok('rolewatch: a repeat Friend event does nothing twice',
        fmAgain === false && panelM.loadState().recent.filter((r) => r.userId === UR.friendM).length === 1);

      // Unrecorded Friend: nothing happens.
      const fnOld = fakeMemberR(UR.friendNone, 'FriendNone', [PING]);
      const fnNew = fakeMemberR(UR.friendNone, 'FriendNone', [PING, FRIEND]);
      const fnGuild = liveGuildR([fnNew]);
      fnOld.guild = fnGuild; fnNew.guild = fnGuild;
      const recentPreNone = panelM.loadState().recent.length;
      const fnSeen = await rw.onMemberUpdate(liveClientR(fnGuild), fnOld, fnNew, { settleMs: 0 });
      ok('rolewatch: an unrecorded user given Friend is left alone',
        fnSeen === false && !(UR.friendNone in readMembershipR())
        && panelM.loadState().recent.length === recentPreNone
        && !openKeys().some((k) => k.endsWith(UR.friendNone)));

      // Member to guest: record flips, rank role comes off, a recent row.
      const swapOld = fakeMemberR(UR.guestSwap, 'GuestSwap', [IRON, INITIATE]);
      const swapNew = fakeMemberR(UR.guestSwap, 'GuestSwap', [GUEST, INITIATE]);
      const swapGuild = liveGuildR([swapNew]);
      swapOld.guild = swapGuild; swapNew.guild = swapGuild;
      const swapsBefore = rosterRefreshes;
      const swapped = await rw.onMemberUpdate(liveClientR(swapGuild), swapOld, swapNew, { settleMs: 0 });
      const swapRecent = panelM.loadState().recent[0];
      ok('rolewatch: a hand swap to Guest lines the record up and records a recent action',
        swapped === true
        && readMembershipR()[UR.guestSwap].standing === 'guest'
        && readMembershipR()[UR.guestSwap].via === 'role-watch'
        && !swapNew.roles.cache.has(INITIATE) && swapNew.roles.cache.has(GUEST)
        && rosterRefreshes > swapsBefore
        && swapRecent.action === 'demote' && swapRecent.userId === UR.guestSwap && swapRecent.rankRemoved === true
        && panelDesc().includes(`<@${UR.guestSwap}> set to guest. Rank role removed.`));
      const swappedAgain = await rw.onMemberUpdate(liveClientR(swapGuild), swapOld, swapNew, { settleMs: 0 });
      ok('rolewatch: a repeat guest-swap event does nothing twice',
        swappedAgain === false && panelM.loadState().recent.filter((r) => r.userId === UR.guestSwap).length === 1);

      // A live fix clears an open flag: the flag opens, the record
      // is set to guest by hand, the person gains Guest, and the
      // access change lets classify() return null.
      const clrOld = fakeMemberR(UR.clearMe, 'ClearMe', [IRON]);
      const clrNew = fakeMemberR(UR.clearMe, 'ClearMe', [PING]);
      const clrGuild = liveGuildR([clrNew]);
      clrOld.guild = clrGuild; clrNew.guild = clrGuild;
      await rw.onMemberUpdate(liveClientR(clrGuild), clrOld, clrNew, { settleMs: 0 });
      const flagOpened = openKeys().includes(`demotion:${UR.clearMe}`);
      require(path.join(__dirname, '..', 'src', 'store.js')).setMembershipStanding(GIDR, UR.clearMe, 'guest', 'panel');
      const clrNew2 = fakeMemberR(UR.clearMe, 'ClearMe', [PING, GUEST]);
      const clrGuild2 = liveGuildR([clrNew2]);
      clrNew2.guild = clrGuild2;
      const cleared = await rw.onMemberUpdate(liveClientR(clrGuild2), clrNew, clrNew2, { settleMs: 0 });
      ok('rolewatch: an access change that resolves a flag clears the row at once',
        flagOpened && cleared === true && !openKeys().includes(`demotion:${UR.clearMe}`)
        && !panelDesc().includes(`<@${UR.clearMe}>`));

      // ---- The sweep --------------------------------------------------
      // Before the sweep the panel holds the live demotion and
      // no-record rows. Neither person is in the sweep roster, so
      // both rows are pruned.
      const sweepMembersR = new Map();
      const sweepGuildR = {
        id: GIDR,
        members: { fetch: async () => sweepMembersR, cache: sweepMembersR },
        channels: { cache: channelsR() },
      };
      const addSweepMember = (m) => { m.guild = sweepGuildR; sweepMembersR.set(m.id, m); return m; };
      const repairMember = fakeMemberR(UR.repair, 'Repair', [GUEST, IRON]);
      addSweepMember(repairMember);
      addSweepMember(fakeMemberR(UR.sweepDemoted, 'SweepDemoted', [GUEST]));
      addSweepMember(fakeMemberR(UR.stray2, 'StrayTwo', [IRON]));
      addSweepMember(fakeMemberR(UR.quiet, 'Quiet', [IRON]));
      addSweepMember(fakeMemberR(UR.friend, 'Friend', [GUEST, FRIEND, IRON]));
      addSweepMember(fakeMemberR(UR.friendG, 'FriendG', [FRIEND]));
      addSweepMember(fakeMemberR(UR.friendNone, 'FriendNone', [FRIEND]));
      addSweepMember(fakeMemberR(UR.turtle, 'Turtle', [PING]));
      addSweepMember(fakeMemberR(UR.bot, 'Botty', [IRON], true));
      const sweepClientR = liveClientR(sweepGuildR);
      guildCacheR.invalidateCache();
      const preKeys = openKeys();
      const editsPreSweep = panelEdits;
      const sweptOnce = await rw.runSweep(sweepClientR);
      const stSweep = panelM.loadState();
      ok('rolewatch: the sweep repairs, records, flags and prunes a resolved flag from the panel',
        sweptOnce === true
        && preKeys.includes(`demotion:${UR.demoted}`) && preKeys.includes(`norecord:${UR.stray}`)
        && Object.keys(stSweep.open).sort().join() === `norecord:${UR.stray2}`
        && stSweep.recent.some((r) => r.action === 'repair' && r.userId === UR.repair)
        && stSweep.recent.some((r) => r.action === 'demote' && r.userId === UR.sweepDemoted && r.rankRemoved === false)
        && readMembershipR()[UR.sweepDemoted].standing === 'guest'
        && readMembershipR()[UR.repair].standing === 'member'
        && repairMember.roles.cache.has(INITIATE)
        && readCcR().entries.some((e) => e.userId === UR.repair && e.newRank === 'Initiate')
        && generalSentR.length === 1
        && panelEdits === editsPreSweep
        && panelDesc().includes(`<@${UR.stray2}>: member role, no record.`)
        && panelDesc().includes(`<@${UR.repair}> record fixed to member.`),
        JSON.stringify(stSweep));
      ok('rolewatch: the sweep clears a recorded Friend holder and leaves the rest alone',
        !(UR.friendG in readMembershipR())
        && stSweep.recent.some((r) => r.action === 'friend' && r.userId === UR.friendG)
        && !(UR.friendNone in readMembershipR())
        && !stSweep.recent.some((r) => r.userId === UR.friendNone)
        && readMembershipR()[UR.quiet].standing === 'member'
        && !Object.keys(stSweep.open).some((k) => k.endsWith(UR.friendG) || k.endsWith(UR.friendNone)),
        JSON.stringify(stSweep));
      const recentLen = stSweep.recent.length;
      const editsPre2 = panelEdits;
      const sweptTwice = await rw.runSweep(sweepClientR);
      ok('rolewatch: a repeat sweep adds nothing new and posts nothing',
        sweptTwice === true && panelM.loadState().recent.length === recentLen
        && panelEdits === editsPre2
        && Object.keys(panelM.loadState().open).join() === `norecord:${UR.stray2}`);
      // The sweep no longer posts or re-posts any panel.
      const sendsBeforeSweep3 = sentR.length;
      await rw.runSweep(sweepClientR);
      ok('rolewatch: the sweep posts no panel', sentR.length === sendsBeforeSweep3 && panelEdits === editsPre2);

      // Settled cases: a settled member's drift is not flagged
      // live, and the sweep drops an existing row for them.
      fs.writeFileSync(settledPathR, JSON.stringify({ userIds: [UR.stray2, UR.demoted], rsns: [] }));
      const demSettled = await rw.onMemberUpdate(liveClientR(demGuild), demOld, demNew, { settleMs: 0 });
      ok('rolewatch: a settled member is not flagged by the live watch',
        demSettled === false && !openKeys().includes(`demotion:${UR.demoted}`)
        && readMembershipR()[UR.demoted].standing === 'member');
      await rw.runSweep(sweepClientR);
      ok('rolewatch: a settled no-record member is dropped from the panel by the sweep',
        openKeys().length === 0, JSON.stringify(openKeys()));
      if (savedSettledR === null) { try { fs.unlinkSync(settledPathR); } catch {} }
      else fs.writeFileSync(settledPathR, savedSettledR);

      // Snapshot fallback: the member fetch fails, the roles
      // snapshot still answers, and the sweep flags from it.
      guildCacheR.invalidateCache();
      writeFixtureR('membership.json', {
        [GIDR]: { [UR.quiet]: { standing: 'member', at: Date.now(), via: 'approval' } },
      });
      fs.writeFileSync(snapPathR, JSON.stringify({
        generatedAt: new Date().toISOString(), roles: {},
        members: { [UR.snapStray]: [IRON], [UR.quiet]: [IRON] },
      }));
      const snapGuildR = {
        id: GIDR,
        members: { fetch: async () => { throw new Error('fetch down'); }, cache: new Map() },
        channels: { cache: channelsR() },
      };
      const snapSwept = await rw.runSweep(liveClientR(snapGuildR));
      ok('rolewatch: the sweep falls back to the roles snapshot',
        snapSwept === true && openKeys().join() === `norecord:${UR.snapStray}`
        && panelDesc().includes(`<@${UR.snapStray}>: member role, no record.`),
        JSON.stringify(openKeys()));

      // Neither source answers: silence, no crash, no panel change.
      try { fs.unlinkSync(snapPathR); } catch {}
      guildCacheR.invalidateCache();
      const stBeforeNone = JSON.stringify(panelM.loadState());
      const editsNone = panelEdits;
      const noSource = await rw.runSweep(liveClientR(snapGuildR));
      ok('rolewatch: with no member source the sweep stays silent',
        noSource === false && JSON.stringify(panelM.loadState()) === stBeforeNone && panelEdits === editsNone);
    } finally {
      cfgR.roleSync = roleSyncBefore;
      compRosterM.scheduleRefresh = realScheduleRefresh;
      guildCacheR.invalidateCache();
      if (savedSettledR === null) { try { fs.unlinkSync(settledPathR); } catch {} }
      else fs.writeFileSync(settledPathR, savedSettledR);
      restoreR();
    }
  }

  sec('AC. /total fixture block');
  // /total (Nov 26, 2026): the in-game skills tab card. A fixture
  // account with a known WOM-shaped skill set goes in the stats
  // cache; the stub captures the /total body so the levels order,
  // clamping, the missing-skill default and the total are checked
  // exactly. A cached not-found name checks the miss text against
  // /skills. Both names carry a seed marker so no lookup leaves
  // the machine.
  {
    const totalSrcIdx = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
    const totalSrcCmds = fs.readFileSync(path.join(__dirname, '..', 'src', 'commands.js'), 'utf8');
    const slashNames = S.commands.map((c) => c.data.name);
    ok('total: /total is in the slash command list',
      slashNames.includes('total') && totalSrcCmds.includes('...showoff.commands'));
    const totalSlash = S.commands.find((c) => c.data.name === 'total');
    const totalOpts = totalSlash ? (totalSlash.data.toJSON().options || []) : [];
    ok('total: /total takes one optional player option, like /skills',
      totalOpts.length === 1 && totalOpts[0].name === 'player' && !totalOpts[0].required);
    ok('total: !total is in the text command map',
      typeof S.handleTotalCommand === 'function'
      && /const \{[^}]*\bhandleTotalCommand\b[^}]*\} = require\('\.\/cards\/showoff'\)/.test(totalSrcIdx)
      && totalSrcIdx.includes("else if (cmd === 'total') await handleTotalCommand(message, parts.slice(1));"));

    const wcPath = path.join(DATA, 'wom-cache-v3.json');
    const seedPath = path.join(DATA, 'cold-seeds.json');
    const vaultPath = path.join(DATA, 'player-vault.json');
    const savedT = {};
    for (const p of [wcPath, seedPath, vaultPath]) savedT[p] = fs.existsSync(p) ? fs.readFileSync(p) : null;
    const TAB = ['attack', 'hitpoints', 'mining', 'strength', 'agility', 'smithing',
      'defence', 'herblore', 'fishing', 'ranged', 'thieving', 'cooking',
      'prayer', 'crafting', 'firemaking', 'magic', 'fletching', 'woodcutting',
      'runecrafting', 'slayer', 'farming', 'construction', 'hunter', 'sailing'];
    // Distinct level per skill so any order slip shows; sailing is
    // missing (defaults to 1), hunter is 0 (clamps up to 1).
    const fxLevels = [70, 80, 61, 75, 55, 63, 72, 50, 66, 90, 58, 71,
      52, 64, 73, 94, 85, 67, 44, 88, 62, 56, 0, null];
    const fxSkills = { overall: { level: 1567, xp: 12345678 } };
    TAB.forEach((k, i) => { if (fxLevels[i] !== null) fxSkills[k] = { level: fxLevels[i], xp: 1000 + i }; });
    const fxName = 'Total Fixture';
    const ghost = 'Total Ghost';
    try {
      const wc = savedT[wcPath] ? JSON.parse(savedT[wcPath]) : {};
      wc[fxName.toLowerCase()] = { fetchedAt: Date.now(), stats: { combat: 90, skills: fxSkills, kc: {} } };
      wc[ghost.toLowerCase()] = { fetchedAt: Date.now(), stats: { notFound: true } };
      fs.writeFileSync(wcPath, JSON.stringify(wc));
      const seeds = savedT[seedPath] ? JSON.parse(savedT[seedPath]) : {};
      seeds[fxName.toLowerCase()] = Date.now();
      seeds[ghost.toLowerCase()] = Date.now();
      fs.writeFileSync(seedPath, JSON.stringify(seeds));

      const tp = await S.totalPayload(fxName, null);
      const files = (tp && tp.files) || [];
      ok('total: reply is one total.png with a Profile button',
        files.length === 1 && files[0].name === 'total.png' && !tp.content
          && JSON.stringify(tp.components || []).includes('prof:skills:-:Total_Fixture'),
        JSON.stringify(Object.keys(tp || {})));
      let captured = null;
      if (process.env.CARD_API_URL) {
        const r = await fetch(process.env.CARD_API_URL.replace(/\/$/, '') + '/__captured/total').catch(() => null);
        if (r && r.ok) captured = await r.json().catch(() => null);
      }
      if (captured) {
        const want = [70, 80, 61, 75, 55, 63, 72, 50, 66, 90, 58, 71,
          52, 64, 73, 94, 85, 67, 44, 88, 62, 56, 1, 1];
        ok('total: posts the 24 levels in skills-tab order (missing -> 1, clamped 1..99)',
          JSON.stringify(captured.levels) === JSON.stringify(want), JSON.stringify(captured.levels));
        ok('total: posts the stats total level', captured.total === 1567, String(captured.total));
      } else {
        console.log('SKIP total: body capture needs tools/card-stub.js at CARD_API_URL');
      }

      const skMiss = await S.skillsPayload(ghost, null);
      const tMiss = await S.totalPayload(ghost, null);
      ok('total: unknown name gets the /skills not-found text, word for word',
        !!skMiss && !!tMiss && typeof tMiss.content === 'string'
        && tMiss.content === skMiss.content
        && tMiss.content === `Could not find the RuneScape name **${ghost}**. Check the spelling and try again.`,
        tMiss && tMiss.content);
    } finally {
      for (const p of [wcPath, seedPath, vaultPath]) {
        if (savedT[p] === null) { try { fs.unlinkSync(p); } catch {} }
        else fs.writeFileSync(p, savedT[p]);
      }
    }
  }

  sec('AD. skills card on application');
  // Skills card on application (posted at submit since the owner's
  // Nov 28, 2026 ruling; originally on approval, 2026-11-26):
  // gate-free helper plus the submit-path hook, checked by shape.
  {
    ok('skills approval: skillsCardAttachment is exported', typeof S.skillsCardAttachment === 'function');
    const realFetch = global.fetch;
    let cardCalls = 0;
    global.fetch = async (url, opts) => {
      if (String(url).includes('/skills')) {
        cardCalls++;
        return { ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => new Uint8Array([137, 80, 78, 71]).buffer };
      }
      return realFetch(url, opts);
    };
    try {
      const att = await S.skillsCardAttachment(PRIMARY);
      ok('skills approval: known RSN returns an attachment named skills.png',
        !!att && att.name === 'skills.png' && cardCalls === 1, `calls=${cardCalls}`);
      ok('skills approval: empty RSN returns null', (await S.skillsCardAttachment('')) === null);
      const none = await S.skillsCardAttachment('zzq no such rsn 9981');
      ok('skills approval: unknown RSN returns null', none === null);
    } finally {
      global.fetch = realFetch;
    }
    const recruitSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'applications', 'recruit.js'), 'utf8');
    const hookAt = recruitSrc.indexOf('skillsCardAttachment');
    ok('skills approval: recruit.js references the helper exactly once',
      hookAt >= 0 && recruitSrc.indexOf('skillsCardAttachment', hookAt + 1) === -1);
    const createAt = recruitSrc.indexOf('forum.threads');
    const approveAt = recruitSrc.indexOf("decision === 'approve'");
    ok('skills approval: hook sits in the submit path, before the decision handler',
      createAt >= 0 && hookAt > createAt && approveAt > hookAt);
    const showSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'cards', 'showoff.js'), 'utf8');
    const fnAt = showSrc.indexOf('async function skillsCardAttachment');
    const fnBody = showSrc.slice(fnAt, showSrc.indexOf('\n}\n', fnAt));
    ok('skills approval: helper has no gate and no cooldown call',
      fnAt > 0 && !/ownAccountGate|noteUse/.test(fnBody));
  }


  sec('AE. bump tool public panel');
  {
    const BT = require(path.join(__dirname, '..', 'src', 'community', 'bump-tool.js'));
    const st = {
      lastBumpedAt: new Date(Date.now() - 3 * 3600 * 1000).toISOString(),
      lastBumpedBy: 'u1',
      counts: { u1: 14, u2: 11, u3: 9, u4: 7, u5: 5, u6: 2 },
      names: { u1: 'InventedIron', u2: 'Kagaku', u3: 'Ben Lad Iron', u4: 'IronClamChow', u5: 'Ferric Niko', u6: 'Extra' },
    };
    const top = BT.topBumpers(st);
    ok('bump panel: leaderboard sorts, everyone listed', top.length === 6 && top[0][0] === 'u1' && top[5][0] === 'u6');
    const emb = BT.publicPanelEmbed(st).toJSON();
    ok('bump panel: ready once the 2h window has passed', emb.description.includes('Status: \u{1F7E2} **Ready to bump**'));
    ok('bump panel: leader carries the star and the count', emb.description.includes('\u{1F947} InventedIron \u2605 - 14'));
    ok('bump panel: crimson embed, medals on the top 3, no footer or instruction line', emb.color === 0xA31621 && emb.title === '\u{1F4E3} Bump' && !emb.footer && emb.description.includes('\u{1F948} Kagaku') && emb.description.includes('\u{1F949} Ben Lad Iron') && emb.description.includes('by <@u1>') && !emb.description.includes('tap **I bumped**'));
    const emb2 = BT.publicPanelEmbed({}).toJSON();
    ok('bump panel: empty state is ready with no board', emb2.description.includes('Ready to bump') && !emb2.description.includes('Top bumpers'));
    const btSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'community', 'bump-tool.js'), 'utf8');
    ok('bump panel: public gate names members and Friends', btSrc.includes('Only members and Friends of the Clan can log a bump.'));
    ok('bump panel: config carries the public channel', Boolean(require(path.join(__dirname, '..', 'src', 'config.js')).bumpTool.publicChannelId));
    const btCfg = require(path.join(__dirname, '..', 'src', 'config.js'));
    ok('bump ping: config carries the bumper role', btCfg.bumpTool.pingRoleId === '1575970815638241321');
    const clanPanel = btCfg.rolePanels.find((p) => p.title.includes('Clan Roles'));
    ok('bump ping: clan roles panel carries the bumper button and line', Boolean(clanPanel) && clanPanel.buttons.some((b) => b.roleId === '1575970815638241321') && clanPanel.description.includes('recruitment thread needs a bump'));
    const btSrc2 = fs.readFileSync(path.join(__dirname, '..', 'src', 'community', 'bump-tool.js'), 'utf8');
    ok('bump ping: reminder prefers the role ping', btSrc2.includes('pingRoleId ? `<@&${pingRoleId}>`'));
    ok('bump ping: reminder posts in the public channel, no staff thread left', !btSrc2.includes('fetchThread') && btSrc2.includes('const channel = await fetchPublicChannel(client);'));
  }

  sec('AE2. bump reminder has no quiet window');
  {
    const { DateTime, Settings } = require('luxon');
    const btSrcQ = fs.readFileSync(path.join(__dirname, '..', 'src', 'community', 'bump-tool.js'), 'utf8');
    ok('bump quiet: no hour-of-day early return left in checkBumpTool', !/now\.hour\s*</.test(btSrcQ));
    const stateQ = path.join(__dirname, '..', 'data', 'bump-tool.json');
    const hadQ = fs.existsSync(stateQ) ? fs.readFileSync(stateQ) : null;
    const realNow = Settings.now;
    const cfgQ = require(path.join(__dirname, '..', 'src', 'config.js'));
    const BTQ = require(path.join(__dirname, '..', 'src', 'community', 'bump-tool.js'));
    try {
      // 3 AM New York, last bump 3 hours ago: the due ping is overdue.
      const at3 = DateTime.fromISO('2026-12-04T03:00:00', { zone: 'America/New_York' });
      Settings.now = () => at3.toMillis();
      fs.writeFileSync(stateQ, JSON.stringify({ lastBumpedAt: at3.minus({ hours: 3 }).toISO(), lastBumpedBy: 'u1', counts: { u1: 1 }, names: { u1: 'A' } }));
      const sentQ = [];
      const chanQ = { id: cfgQ.bumpTool.publicChannelId, send: async (o) => { sentQ.push(o); return { id: 'rem-1' }; }, messages: { fetch: async () => { throw new Error('none'); } } };
      const clientQ = { channels: { fetch: async () => chanQ } };
      await BTQ.checkBumpTool(clientQ);
      const afterQ = JSON.parse(fs.readFileSync(stateQ, 'utf8'));
      ok('bump quiet: a due reminder at 3 AM fires', sentQ.length === 1 && afterQ.reminderMessageId === 'rem-1' && afterQ.duePingFor === afterQ.lastBumpedAt, JSON.stringify({ n: sentQ.length, afterQ }));
    } finally {
      Settings.now = realNow;
      if (hadQ === null) { try { fs.unlinkSync(stateQ); } catch {} } else fs.writeFileSync(stateQ, hadQ);
    }
  }

  sec('AF. total level bracket roles');
  {
    const TR = require(path.join(__dirname, '..', 'src', 'total-roles.js'));
    ok('bracket: 897 sits under 1250', TR.bracketFor(897) === 'under');
    ok('bracket: 1249 under, 1250 mid', TR.bracketFor(1249) === 'under' && TR.bracketFor(1250) === 'mid');
    ok('bracket: 1849 mid, 1850 high', TR.bracketFor(1849) === 'mid' && TR.bracketFor(1850) === 'high');
    ok('bracket: maxed is high', TR.bracketFor(2277) === 'high');
    ok('bracket: unknown total gives no bracket', TR.bracketFor(null) === null && TR.bracketFor(undefined) === null && TR.bracketFor(NaN) === null);
    ok('bracket: config carries the three role ids', Boolean(require(path.join(__dirname, '..', 'src', 'config.js')).totalRoles.under1250));
  }

  sec('AG. event suggestions panel');
  {
    const SG = require(path.join(__dirname, '..', 'src', 'community', 'suggestions.js'));
    const p = SG.eventSuggestPanelPayload();
    const emb = SG.eventSuggestPanelEmbed().toJSON();
    ok('event suggest: panel carries the question', emb.color === 0x6b0e0e && emb.title === '⛧ Event Suggestions ⛧' && emb.description.includes('What events do you want to see us run?') && emb.description.includes('Skilling or') && emb.description.includes('PvM.') && emb.description.includes('<:bluepartyhat:1559102058555113583>') && emb.description.includes('\n\n'));
    // Surface 14: the payload stands in the new card style; the words
    // ride as container text and the buttons inside the frame.
    const cont = p.components[0].toJSON();
    const ptexts = cont.components.filter((x) => x.type === 10).map((x) => x.content).join('\n');
    ok('event suggest: payload is the new card style carrying the words', p.flags === 32768 && p.embeds.length === 0 && !p.content && cont.accent_color === 0xA31621 && ptexts.includes('⛧ Event Suggestions ⛧') && ptexts.includes('What events do you want to see us run?'));
    const btn = cont.components.find((x) => x.type === 1).components[0];
    ok('event suggest: one button opens the events modal', btn.custom_id === 'suggest:open:events' && btn.label === 'Suggest an Event');
    const anonBtn = cont.components.find((x) => x.type === 1).components[1];
    ok('event suggest: second button opens the anonymous events modal', anonBtn.custom_id === 'suggest:open:events:anon' && anonBtn.label === 'Suggest an Event Anonymously');
    const sgSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'community', 'suggestions.js'), 'utf8');
    ok('event suggest: modal carries the placeholder hints', sgSrc.includes("setPlaceholder('e.g. Wintertodt mass')") && sgSrc.includes("setPlaceholder('What is it, when should we run it, anything else?')"));
    ok('event suggest: events-anon wired through both handlers', sgSrc.includes("'suggest:modal:events:anon'") && sgSrc.includes("'suggest:open:events:anon'"));
    ok('event suggest: config carries the events chat channel', Boolean(require(path.join(__dirname, '..', 'src', 'config.js')).channels.eventsChat));
  }

  sec('AH. reliability core (audit fixes 1)');
  {
    const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
    const J = require(path.join(__dirname, '..', 'src', 'jobs.js'));
    const BT2 = require(path.join(__dirname, '..', 'src', 'community', 'bump-tool.js'));
    const U = require(path.join(__dirname, '..', 'src', 'utils.js'));
    // B7: effective mentions. Surface 14: the reminder stands in the
    // new card style — the ping line is the frame's first text (a
    // content field cannot stand beside the V2 flag).
    const firstText = (p) => p.components[0].toJSON().components.find((x) => x.type === 10).content;
    const withRole = BT2.reminderPayload('123456789012345678', 'u9');
    ok('B7: reminder with a role carries allowedMentions roles', firstText(withRole) === '<@&123456789012345678>' && !withRole.content && withRole.flags === 32768 && JSON.stringify(withRole.allowedMentions) === JSON.stringify({ roles: ['123456789012345678'] }));
    const withUser = BT2.reminderPayload(undefined, '555');
    ok('B7: user fallback carries allowedMentions users', JSON.stringify(withUser.allowedMentions) === JSON.stringify({ users: ['555'] }) && firstText(withUser) === '<@555>');
    ok('B7: no ping configured pings no one', JSON.stringify(BT2.reminderPayload(undefined, undefined).allowedMentions) === JSON.stringify({ parse: [] }));
    // B9
    const btS = src('community/bump-tool.js');
    ok('B9: checkBumpTool clears the reminder id on 10008', btS.includes('err.code === 10008') && btS.includes('state.reminderMessageId = null;') && btS.includes('channel.messages.fetch(state.reminderMessageId)'));
    // B12: due logic
    const T0 = Date.parse('2026-11-28T12:00:00Z');
    ok('B12: never-run job is due', J.isDue(undefined, U.DAY_MS, T0) && J.isDue('garbage', U.DAY_MS, T0));
    ok('B12: fresh job is not due', !J.isDue(new Date(T0 - 3600e3).toISOString(), U.DAY_MS, T0));
    ok('B12: job older than its period is due (boundary inclusive)', J.isDue(new Date(T0 - U.DAY_MS).toISOString(), U.DAY_MS, T0) && J.isDue(new Date(T0 - 30 * 3600e3).toISOString(), U.DAY_MS, T0));
    // scheduler: runs only due jobs, skips fresh ones
    {
      const ranJobs = [];
      const status = { fresh: { lastOk: new Date(T0 - 1000).toISOString() }, old: { lastOk: new Date(T0 - 2 * U.DAY_MS).toISOString() } };
      const sch = J.createDueScheduler({
        table: [
          { name: 'fresh', periodMs: U.DAY_MS, fn: () => {} },
          { name: 'old', periodMs: U.DAY_MS, fn: () => {} },
          { name: 'never', periodMs: U.DAY_MS, fn: () => {} },
          { name: 'syncjob', periodMs: U.DAY_MS, sync: true, fn: () => {} },
        ],
        run: async (n) => { ranJobs.push(n); },
        runSync: (n) => { ranJobs.push(n); },
        readStatus: () => status,
        now: () => T0,
      });
      const ran = await sch.runDue();
      ok('B12: scheduler runs due jobs only (old, never, sync) and skips fresh', JSON.stringify(ran) === JSON.stringify(['old', 'never', 'syncjob']) && ranJobs.length === 3);
    }
    const ix = src('index.js');
    ok('B12: leaver-close is in the due table with boot run (housekeeping was the strike prune, removed with the strike system Dec 11, 2026)', ix.includes("name: 'leaver-close'") && !ix.includes("name: 'housekeeping'") && ix.includes('await scheduler.runDue()') && ix.includes('scheduler.start()'));
    ok('B12: daily bare 24h setIntervals are gone for due jobs', !/setInterval\(\(\) => run(Sync)?\('(seniority|leaver-close|friends|total-roles|wom-group|comp-roster|champions|competitions|wom-warm|profiles|drift|calendar|thread-keepawake|rename-watch|housekeeping)'/.test(ix));
    // B10, B11, B34, B36c
    const regAt = ix.indexOf('rest.put(');
    ok('B10: command registration sits in a try/catch that alerts Bot Health', regAt > 0 && /try \{[^}]*?const rest = new REST/s.test(ix) && ix.includes("'job:command-registration'"));
    ok('B11: startup sweep steps run through run(name, fn)', ix.includes('const step = (name, fn, label) => run(name') && !ix.includes("jobStatus.recordFail('startup-sweep', err)"));
    ok('B34: event-loop lag over 60s exits for restart', /lag > 60 \* 1000\) \{[\s\S]*?process\.exit\(1\)/.test(ix));
    ok('B36c: unhandledRejection alerts Bot Health', /unhandledRejection[\s\S]{0,400}alertHealth/.test(ix));
    ok('B36a: WOM sync and role-watch sweeps run through run()', src('wom-sync/wom-sync-alerts.js').includes("track('wom-sync-sweep'") && src('wom-sync/wom-sync-alerts.js').includes("track('role-watch-sweep'") && ix.includes('startWomSyncAlerts(client, run)'));
    // B36b
    const PER = { a: U.DAY_MS, b: 60 * 1000, c: U.HOUR_MS };
    const st = { a: { lastOk: new Date(T0 - 49 * 3600e3).toISOString() }, b: { lastOk: new Date(T0 - 30 * 1000).toISOString() }, c: { lastOk: new Date(T0 - 3 * 3600e3).toISOString() }, d: { lastOk: '2000-01-01T00:00:00Z' } };
    ok('B36b: stale = lastOk older than 2x period; unknown and never-run jobs are ignored', JSON.stringify(J.staleJobs(st, PER, T0)) === JSON.stringify(['a', 'c']) && J.staleJobs({}, PER, T0).length === 0);
    // B35
    ok('B35: needChannel exists', typeof U.needChannel === 'function');
    {
      const alerts = [];
      const bh = require(path.join(__dirname, '..', 'src', 'bot-health.js'));
      const missing = await U.needChannel({ channels: { fetch: async () => { throw new Error('Unknown Channel'); } }, guilds: { cache: new Map() } }, '1', 'test-label');
      ok('B35: needChannel returns null for a missing channel', missing === null);
      let reopened = false;
      const thread = { archived: true, isThread: () => true, setArchived: async () => { reopened = true; } };
      const got = await U.needChannel({ channels: { fetch: async () => thread } }, '2', 'test-thread');
      ok('B35: needChannel unarchives a thread and returns it', got === thread && reopened);
    }
    for (const [file, label] of [['community/bump-tool.js', 'needChannel(client, s.publicChannelId'], ['community/event-calendar.js', 'needChannel(client, channelId'], ['staff/permissions.js', 'needChannel(client, logId'], ['leavers/leaver-cleanup.js', 'needChannel(client, threadId'], ['wom-sync/wom-sync-alerts.js', 'needChannel(client, threadId'], ['cc-checklist.js', 'needChannel(guild.client, CC_THREAD_ID']]) {
      ok(`B35: ${file} uses needChannel at its silent-return site`, src(file).includes(label));
    }
    ok('B35: role-watch skipped sweep alerts Bot Health', src('staff/role-watch.js').includes("'missing:role-watch roster'"));
    ok('B13: cc-checklist has no cache-only thread lookups left', !src('cc-checklist.js').includes('channels.cache.get(CC_THREAD_ID)'));
    // B40
    const ids = J.collectConfigIds({
      guildId: '111111111111111111',
      channels: { rules: '222222222222222222', introduceGuideMessage: '333333333333333333' },
      tickets: { staffRoleIds: ['444444444444444444'] },
      teams: { activityRoles: { toa: '555555555555555555' }, emojis: { x: '666666666666666666' } },
      welcome: { message: 'see <#777777777777777777> and <@&888888888888888888> and <@999999999999999999>' },
    });
    ok('B40: collectConfigIds finds channel ids, role ids and ids in copy; skips guild, message, emoji and user ids',
      JSON.stringify([...ids.channels.keys()].sort()) === JSON.stringify(['222222222222222222', '777777777777777777'])
      && JSON.stringify([...ids.roles.keys()].sort()) === JSON.stringify(['444444444444444444', '555555555555555555', '888888888888888888']));
    const btCfg = require(path.join(__dirname, '..', 'src', 'config.js'));
    const real = J.collectConfigIds(btCfg);
    ok('B40: real config yields a sane id set', real.channels.size > 15 && real.roles.size > 40 && real.channels.has(btCfg.bumpTool.publicChannelId) && real.roles.has(btCfg.bumpTool.pingRoleId) && real.channels.has(btCfg.ccChecklist.threadId));
    {
      const fakeGuild = {
        roles: { fetch: async () => null, cache: new Map([['444444444444444444', {}]]) },
        channels: { cache: new Map([['222222222222222222', {}]]) },
      };
      const fakeClient = { channels: { fetch: async () => { throw new Error('nope'); } } };
      const posts = [];
      const cfg = { channels: { rules: '222222222222222222', gone: '123123123123123123' }, tickets: { staffRoleIds: ['444444444444444444', '321321321321321321'] } };
      const res = await J.runConfigProbe(fakeClient, fakeGuild, cfg, async (c, key, text) => { posts.push({ key, text }); });
      ok('B40: probe posts ONE Bot Health message listing only the missing ids', posts.length === 1 && posts[0].key === 'config-probe' && posts[0].text.includes('123123123123123123') && posts[0].text.includes('321321321321321321') && !posts[0].text.includes('222222222222222222') && res.missingChannels.length === 1 && res.missingRoles.length === 1);
      const posts2 = [];
      await J.runConfigProbe(fakeClient, fakeGuild, { channels: { rules: '222222222222222222' } }, async (c, k, t) => { posts2.push(t); });
      ok('B40: probe stays quiet when everything resolves', posts2.length === 0);
      // User ids (e.g. modmail.threadAddExcludedUserIds) resolve as guild
      // members, not channels; a bad channel id is still flagged, and a
      // user id that is not in the guild is flagged as a user.
      const memberGuild = {
        roles: { fetch: async () => null, cache: new Map() },
        channels: { cache: new Map() },
        members: {
          cache: new Map([['100000000000000003', {}]]),
          fetch: async (id) => { if (id === '100000000000000004') return {}; throw new Error('Unknown Member'); },
        },
      };
      const posts3 = [];
      const res3 = await J.runConfigProbe(fakeClient, memberGuild, {
        channels: { gone: '123123123123123123' },
        modmail: { threadAddExcludedUserIds: ['100000000000000003', '100000000000000004'], ownerUserId: '999999999999999999' },
      }, async (c, key, text) => { posts3.push({ key, text }); });
      ok('B40: probe resolves exclusion-list user ids as members and still flags a bad channel id', posts3.length === 1 && posts3[0].text.includes('123123123123123123') && !posts3[0].text.includes('100000000000000003') && !posts3[0].text.includes('100000000000000004') && res3.missingChannels.length === 1 && res3.missingUsers.length === 1 && res3.missingUsers[0].id === '999999999999999999');
    }
    ok('B40: probe runs in the startup sweep', ix.includes("step('config-probe'"));
    // Guide shadow (Dec 11, 2026): a diverged legacy guide-content.json
    // in the data dir rides the same Bot Health post; a copy that still
    // matches the bundled guide stays quiet.
    {
      const dataDir = path.join(__dirname, '..', 'data');
      const shadowPath = path.join(dataDir, 'guide-content.json');
      if (!fs.existsSync(shadowPath)) {
        const gGuild = {
          roles: { fetch: async () => null, cache: new Map() },
          channels: { cache: new Map([['222222222222222222', {}]]) },
          members: { cache: new Map(), fetch: async () => { throw new Error('Unknown Member'); } },
        };
        const gClient = { channels: { fetch: async () => { throw new Error('nope'); } } };
        const doc = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'guide', 'guide-content.json'), 'utf8'));
        doc.pages.find((p) => p.slug === 'safety').short = ['Tampered line'];
        fs.writeFileSync(shadowPath, JSON.stringify(doc));
        const gposts = [];
        await J.runConfigProbe(gClient, gGuild, { channels: { rules: '222222222222222222' } }, async (c, k, t) => { gposts.push(t); });
        ok('B40: probe flags a diverged guide shadow in the same post',
          gposts.length === 1 && gposts[0].includes('guide-content.json') && gposts[0].includes('safety'),
          gposts.join(' | ').slice(0, 200));
        fs.writeFileSync(shadowPath, fs.readFileSync(path.join(__dirname, '..', 'src', 'guide', 'guide-content.json'), 'utf8'));
        const gposts2 = [];
        await J.runConfigProbe(gClient, gGuild, { channels: { rules: '222222222222222222' } }, async (c, k, t) => { gposts2.push(t); });
        ok('B40: probe stays quiet when the shadow matches the bundled guide', gposts2.length === 0,
          gposts2.join(' | ').slice(0, 200));
        fs.unlinkSync(shadowPath);
      }
    }
  }

  sec('AUDIT-2. member-facing safety + correctness (B1-B33)');
  {
    const rd = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
    const sg = rd('community/suggestions.js'); const tm = rd('teams.js'); const ixs = rd('index.js');
    const cc = rd('cc-checklist.js'); const tk = rd('conversations/tickets.js'); const ut = rd('utils.js');
    const sl = rd('staff/staff-link.js'); const rc = rd('applications/recruit.js'); const wp = rd('staff/wipe.js'); const bt = rd('community/bump-tool.js');
    ok('B1: anon gate names the audience and the denial text', sg.includes('Anonymous suggestions are members and Friends of the Clan only. You can still post one with your name on it.') && sg.includes('if (anon) {') && sg.includes('config.roles.member') && sg.includes('isStaff(interaction)'));
    ok('B1: anon post sends one mod-log line with no mentions', sg.includes('config.channels.modLog') && sg.includes('Anonymous suggestion posted in <#${channel.id}> by <@${interaction.user.id}>') && /allowedMentions: \{ parse: \[\] \}/.test(sg));
    ok('B2: suggestion title + details escaped at render', sg.includes('.setTitle(escapeMarkdown(title))') && sg.includes('.setDescription(escapeMarkdown(details))'));
    ok('B2: team hub, FC and note escaped at render', tm.includes('escapeMarkdown(String(team.hub))') && tm.includes('escapeMarkdown(String(team.fc))') && tm.includes('escapeMarkdown(String(team.note))'));
    ok('B3: young-account flag carries parse: []', /log\.send\(\{ content: flag\.text, allowedMentions: \{ parse: \[\] \} \}\)/.test(ixs));
    ok('B4: CC pings name the one role, no parse roles', !cc.includes("parse: ['roles']") && cc.split('allowedMentions: { roles: [CC_UPDATER_ROLE_ID] }').length >= 3);
    ok('B6: bump tap within 10 min is not counted', bt.includes('BUMP_DEDUPE_MS = 10 * 60 * 1000') && bt.includes('That bump is already logged <t:'));
    ok('B8: team post pings only its activity role', tm.includes('allowedMentions: pingRoleId ? { roles: [pingRoleId] } : { parse: [] }'));
    ok('B8: team create cooldown, 2 minutes, ephemeral denial', tm.includes('TEAM_CREATE_COOLDOWN_MS = 2 * 60 * 1000') && tm.includes('Slow down. One team post every 2 minutes.') && tm.indexOf('teamCreateCooldowns.set(cdUser') < tm.indexOf('Posting your team...'));
    ok('B14: archived or locked ticket thread is stale', tk.includes('!existing.archived && !existing.locked'));
    ok('B16: decision recorded and checked in applications.json', rc.includes('__decided') && rc.split('isThreadDecided(interaction.guildId, thread)').length === 4 && rc.includes('markThreadDecided('));
    ok('B17: suggestion cooldown claimed before the first await', sg.indexOf('cooldowns.set(cooldownKey, Date.now())') > 0 && sg.indexOf('cooldowns.set(cooldownKey, Date.now())') < sg.indexOf('await interaction.client.channels.fetch(channelId)'));
    ok('B18: missing wipe channel has its own reply', wp.includes('Wipe channel not found. It is not set up.') && wp.includes('A wipe is already running here.'));
    ok('B33: deferred interaction gets an editReply error', ixs.includes('interaction.deferred && !interaction.replied') && ixs.includes('interaction.editReply({ content: \'Something went wrong. Try again.\''));
    ok('B15: refresh callers skip on non-10008 errors', cc.includes('safeFetchResult') && cc.includes('res.error && !res.gone'));
    const wcB15 = fs.readFileSync(path.join(__dirname, '..', 'src', 'staff', 'website-controls.js'), 'utf8');
    ok('B15: staff-link and website-controls no longer post panels (nothing to skip)', !sl.includes('channel.messages.fetch') && !wcB15.includes('channel.messages.fetch'));
    const hsStart = rc.indexOf('async function handleModalSubmit');
    const hsBody = rc.slice(hsStart, rc.indexOf('async function checkNamesInBackground'));
    ok('review1: submit defers, then stores the record before finalize', hsBody.indexOf('interaction.deferReply') > -1
      && hsBody.indexOf('interaction.deferReply') < hsBody.indexOf('store.setApplicationAnswers')
      && hsBody.indexOf('store.setApplicationAnswers') < hsBody.indexOf('finalizeApplication(interaction, p)'));
    const faBody = rc.slice(rc.indexOf('async function finalizeApplication'), rc.indexOf('// isStaff imported from utils.js'));
    ok('review1: finalize answers with editReply and marks submitted before the cards', !faBody.includes('interaction.update(') && faBody.includes('interaction.editReply(') && faBody.indexOf('store.setApplicationSubmitted') > faBody.indexOf('forum.threads') && faBody.indexOf('store.setApplicationSubmitted') < faBody.indexOf('skillsCardAttachment'));
    for (const [nm, fn] of [['handleDecision', 'async function handleDecision'], ['deny-with-reason', 'async function handleDenyReasonSubmit']]) {
      // Window widened Dec 9, 2026: the stale-thread supersede check
      // now sits between the defer and the mark; the invariant under
      // test (defer first, mark second) is unchanged.
      const b = rc.slice(rc.indexOf(fn), rc.indexOf(fn) + 2200);
      ok(`review4: ${nm} defers before it marks the thread decided`, b.indexOf('interaction.deferReply') > 0 && b.indexOf('interaction.deferReply') < b.indexOf('markThreadDecided('));
    }
    ok('review4: a throw after the mark clears it and tells staff', rc.includes('function clearThreadDecided') && rc.split('await reportDecisionFailure(interaction, thread, err)').length === 3);
    const lcB = fs.readFileSync(path.join(__dirname, '..', 'src', 'leavers', 'leaver-cleanup.js'), 'utf8');
    ok('review5b: restore snapshot covers label and mode roles from config', lcB.includes('config.roles.iron') === false && lcB.includes('roles.iron') && lcB.includes('roles.main') && lcB.includes('config.teams.modeRoles') && lcB.includes('...labelAndModeRoleIds()'));
    ok('review6: a Main / Ironman re-tap after the modal closes is the same step', rc.includes('p.track = track') && rc.includes("track === 'member' && (p.type === 'iron' || p.type === 'main')"));
    const U = require(path.join(__dirname, '..', 'src', 'utils.js'));
    const origErr = console.error; console.error = () => {};
    const gone = await U.safeFetchResult(Promise.reject(Object.assign(new Error('x'), { code: 10008 })), 't');
    const other = await U.safeFetchResult(Promise.reject(Object.assign(new Error('x'), { code: 10003 })), 't');
    const five = await U.safeFetchResult(Promise.reject(Object.assign(new Error('x'), { status: 503 })), 't');
    console.error = origErr;
    ok('B15: only 10008 counts as gone', gone.gone === true && other.gone === false && other.error && five.gone === false && five.value === null && (await U.safeFetch(Promise.resolve(7), 't')) === 7);
  }

  sec('AUDIT-3. data integrity, config roles, probe classifier (B20, B22, B38, B39, B40)');
  {
    const SRC3 = path.join(__dirname, '..', 'src');
    const J3 = require(path.join(SRC3, 'jobs.js'));
    const store3 = require(path.join(SRC3, 'store.js'));
    // B40 addendum: classifier unit checks
    const cp = J3.classifyPath;
    ok('B40: anything under channels is a channel (even channels.roles)', cp('.channels.roles') === 'channel' && cp('.channels.rules') === 'channel' && cp('.channels.aboutThreadId') === 'channel');
    ok('B40: a threadId key is a thread/channel, not a role (.roleSync.threadId)', cp('.roleSync.threadId') === 'channel' && cp('.ccChecklist.threadId') === 'channel');
    ok('B40: role paths still classify as roles', cp('.roles.iron') === 'role' && cp('.roles.staff[]') === 'role' && cp('.rolePanels[].buttons[].roleId') === 'role' && cp('.teams.activityRoles.toa') === 'role' && cp('.ccChecklist.rankRoleIds.Initiate') === 'role' && cp('.seniority.rankIds.initiate') === 'role' && cp('.bumpTool.pingRoleId') === 'role');
    ok('B40: channel-id keys and emoji/message ids classify as before', cp('.tickets.panelChannelId') === 'channel' && cp('.permissions.newMemberVisibleChannels[]') === 'channel' && cp('.teams.emojis.x') === null && cp('.channels.introduceGuideMessage') === null && cp('.guildId') === null);
    ok('B40: *userId(s) keys classify as users, even when the key also says thread (.modmail.threadAddExcludedUserIds)', cp('.modmail.threadAddExcludedUserIds[]') === 'user' && cp('.modmail.ownerUserId') === 'user' && cp('.reminders.pingUserId') === 'user' && cp('.reminders.excludeUserIds[]') === 'user' && cp('.bumpTool.pingRoleId') === 'role');
    {
      const cfg3 = require(path.join(SRC3, 'config.js'));
      const ids3 = J3.collectConfigIds(cfg3);
      ok('B40: real config - Roles channel and CC Checklist thread are probed as channels', ids3.channels.has(cfg3.channels.roles) && !ids3.roles.has(cfg3.channels.roles) && ids3.channels.has(cfg3.ccChecklist.threadId) && !ids3.roles.has(cfg3.ccChecklist.threadId));
      ok('B40: real config - modmail threadAddExcludedUserIds are collected as users, never as channels', (cfg3.modmail.threadAddExcludedUserIds || []).every((id) => ids3.users.has(id) && !ids3.channels.has(id)));
      // B39
      const R = cfg3.roles;
      ok('B39: config.roles has iron, main, guest, friend, owner and a staff list', ['iron', 'main', 'guest', 'friend', 'owner'].every((k) => /^\d{17,20}$/.test(R[k])) && Array.isArray(R.staff) && R.staff.length >= 1 && R.staff.every((x) => /^\d{17,20}$/.test(x)));
      ok('B39: the old duplicate role keys are gone from config', !('guestRoleId' in cfg3.recruit) && !('ironRoleId' in cfg3.seniority) && !('friendOfClanRoleId' in cfg3.seniority) && !('staffRoleId' in cfg3.teams) && !('ironSwornRoleId' in cfg3.teams) && !('memberRoleIds' in cfg3.bounty) && !('publicRoleIds' in cfg3.bumpTool) && !('countdownViewRoleIds' in cfg3.botIds) && !('lordOfChaosId' in cfg3.roles));
      ok('B39: derived aliases equal the roles block', cfg3.recruit.types.iron.roleId === R.iron && cfg3.recruit.types.main.roleId === R.main && cfg3.recruit.types.guest.roleId === R.guest && cfg3.tickets.staffRoleIds === R.staff);
      const tm3 = fs.readFileSync(path.join(SRC3, 'teams.js'), 'utf8');
      ok('B39: team Clear All uses utils.isStaff (one staff definition)', /function hasTeamStaffRole[^}]*return isStaff\(/.test(tm3) && !tm3.includes('config.teams.staffRoleId'));
    }
    // B20 / B38: corrupt files are moved aside and reported, never read as silent empty
    const corruptCases = [
      ['cc-checklist.json', () => require(path.join(SRC3, 'cc-checklist.js')).load(), (v) => Array.isArray(v.entries) && v.entries.length === 0],
      ['cleanup-cases.json', () => require(path.join(SRC3, 'leavers/leaver-cleanup.js')).loadCases(), (v) => Object.keys(v).length === 0],
      ['champions.json', () => require(path.join(SRC3, 'competitions/champions.js')).loadChampions(), (v) => Array.isArray(v) && v.length === 0],
      ['comp-results.json', () => require(path.join(SRC3, 'competitions/champions.js')).loadResults(), (v) => Array.isArray(v) && v.length === 0],
      ['player-vault.json', () => require(path.join(SRC3, 'cards/wom.js')).loadVault(), (v) => Object.keys(v).length === 0],
      ['user-defaults.json', () => require(path.join(SRC3, 'teams.js')).getUserDefaults('123456789012345678'), (v) => v && Object.keys(v).length === 0],
    ];
    const origErr3 = console.error; console.error = () => {};
    store3.setHealthClient(null); // earlier sections registered fake clients; queue alerts instead of sending
    for (const [name, call, empty] of corruptCases) {
      const file = path.join(DATA, name);
      const backup = fs.existsSync(file) ? fs.readFileSync(file) : null;
      for (const f of fs.readdirSync(DATA)) if (f.startsWith(`${name}.corrupt-`)) fs.unlinkSync(path.join(DATA, f));
      store3._pendingHealthAlerts.length = 0;
      fs.writeFileSync(file, '{"truncated": [1, 2, ');
      const got = call();
      const aside = fs.readdirSync(DATA).filter((f) => f.startsWith(`${name}.corrupt-`));
      ok(`B20: ${name} - truncated JSON is moved aside, bad bytes preserved`, !fs.existsSync(file) && aside.length === 1 && fs.readFileSync(path.join(DATA, aside[0]), 'utf8') === '{"truncated": [1, 2, ');
      ok(`B20: ${name} - loader returns its empty shape and Bot Health is queued`, empty(got) && store3._pendingHealthAlerts.some((a) => a.key === `corrupt:${name}`));
      for (const f of aside) fs.unlinkSync(path.join(DATA, f));
      if (backup) fs.writeFileSync(file, backup);
      store3._pendingHealthAlerts.length = 0;
    }
    {
      const file = path.join(DATA, 'panel-messages.json');
      fs.writeFileSync(file, 'not json at all');
      let sent = 0;
      const chan = { id: 'c1', messages: { fetch: async () => null }, send: async () => { sent++; return { id: 'm1' }; } };
      await require(path.join(SRC3, 'panel-store.js')).postOrEdit(chan, 'k', { content: 'x' });
      const aside = fs.readdirSync(DATA).filter((f) => f.startsWith('panel-messages.json.corrupt-'));
      ok('B20: panel-messages.json - corrupt file moved aside and the panel still posts', aside.length === 1 && sent === 1 && store3._pendingHealthAlerts.some((a) => a.key === 'corrupt:panel-messages.json'));
      for (const f of aside) fs.unlinkSync(path.join(DATA, f));
      ok('B21: panel-store write is atomic (no temp file left, valid JSON)', JSON.parse(fs.readFileSync(file, 'utf8')).k.messageId === 'm1' && !fs.readdirSync(DATA).some((f) => f.startsWith('panel-messages.json.') && f.endsWith('.tmp')));
      fs.unlinkSync(file);
      store3._pendingHealthAlerts.length = 0;
    }
    ok('B20: a missing file (ENOENT) is not treated as corruption', (() => { const f = path.join(DATA, 'definitely-absent.json'); const v = store3.loadJsonSafe(f, () => ({ none: true })); return v.none === true && !fs.readdirSync(DATA).some((x) => x.startsWith('definitely-absent')) && store3._pendingHealthAlerts.length === 0; })());
    console.error = origErr3;
    // B22
    {
      const W3 = require(path.join(SRC3, 'cards/wom.js'));
      const now = Date.now(); const old = now - 200 * 24 * 3600 * 1000;
      const vault3 = { stale: { fetchedAt: old, stats: {} }, member: { fetchedAt: old, stats: {} }, fresh: { fetchedAt: now - 1000, stats: {} } };
      const dropped = W3.pruneVault(vault3, now, new Set(['member']));
      ok('B22: vault prune drops entries unseen 180+ days, keeps members and fresh ones', dropped === 1 && !('stale' in vault3) && 'member' in vault3 && 'fresh' in vault3);
      const SO3 = require(path.join(SRC3, 'cards/showoff.js'));
      for (let i = 0; i < 700; i++) SO3.lruTouch(SO3.cmpSearchMemo, `q${i}`, { at: 0, names: [] });
      for (let i = 0; i < 700; i++) SO3.lruTouch(SO3.cmpKnownNames, `n${i}`);
      ok('B22: cmpSearchMemo and cmpKnownNames are capped at 500, oldest evicted', SO3.cmpSearchMemo.size === 500 && SO3.cmpKnownNames.size === 500 && !SO3.cmpSearchMemo.has('q0') && SO3.cmpSearchMemo.has('q699') && !SO3.cmpKnownNames.has('n0') && SO3.cmpKnownNames.has('n699'));
      const LC3 = require(path.join(SRC3, 'leavers/leaver-cleanup.js'));
      const GID = require(path.join(SRC3, 'config.js')).guildId;
      const friendId = require(path.join(SRC3, 'config.js')).roles.friend;
      const appsFile = path.join(DATA, 'applications.json');
      const appsBackup = fs.existsSync(appsFile) ? fs.readFileSync(appsFile) : null;
      fs.writeFileSync(appsFile, JSON.stringify({ [GID]: { gone1: { channelId: null, submitted: true, answers: {} }, friend1: { channelId: null, submitted: true, answers: {} } } }));
      const guild3 = { id: GID, members: { cache: new Map([['friend1', { roles: { cache: new Map([[friendId, {}]]) } }]]) } };
      const dropGone = LC3.dropApplicationRecord(guild3, 'gone1');
      const dropFriend = LC3.dropApplicationRecord(guild3, 'friend1');
      const left = JSON.parse(fs.readFileSync(appsFile, 'utf8'))[GID];
      ok('B22: closing a leaver case drops the application record, keeps it for a current Friend', dropGone === true && dropFriend === false && !('gone1' in left) && 'friend1' in left);
      if (appsBackup) fs.writeFileSync(appsFile, appsBackup); else fs.unlinkSync(appsFile);
    }
  }

  sec('AI. PvM card on application');
  // PvM card on application (Nov 28, 2026): posts at
  // submit right after the skills card, for the one RSN on the
  // application. Data builder checked by shape; the attachment
  // helper is gate-free like the skills one.
  {
    ok('pvm card: pvmCardAttachment is exported', typeof S.pvmCardAttachment === 'function');
    ok('pvm card: pvmCardData is exported', typeof S.pvmCardData === 'function');
    const data = S.pvmCardData('Test', { accountType: null, kc: {
      araxxor: 10, zulrah: 30, pvp_arena: 999, wintertodt: 8,
      callisto: 4, artio: 6,
      chambers_of_xeric: 7, chambers_of_xeric_challenge_mode: 2,
      theatre_of_blood: 5, theatre_of_blood_hard_mode: 3,
      tombs_of_amascut: 11, tombs_of_amascut_expert: 13,
      the_fractured_archive: 1,
    } });
    ok('pvm card: top bosses exclude raids and minigame scores, fold pairs',
      data.topBosses.length === 4
      && data.topBosses[0].key === 'zulrah' && data.topBosses[0].kc === 30
      && data.topBosses.some((b) => b.name === 'Callisto and Artio' && b.kc === 10)
      && !data.topBosses.some((b) => b.key === 'pvp_arena')
      && !data.topBosses.some((b) => b.key === 'chambers_of_xeric'),
      JSON.stringify(data.topBosses));
    ok('pvm card: six raid boxes in the ruled order',
      data.raids.length === 6
      && data.raids.map((r) => r.label).join(',') === 'COX,COX CM,TOB,TOA NORMAL,TOA EXPERT,TFA'
      && data.raids[0].kc === 7 && data.raids[5].kc === 1,
      JSON.stringify(data.raids));
    ok('pvm card: ToB carries the HMT line only when earned',
      data.raids[2].sub === '+3 HMT'
      && !('sub' in S.pvmCardData('Test', { accountType: null, kc: { theatre_of_blood: 5 } }).raids[2]));
    ok('pvm card: missing raids read as zero, not missing',
      S.pvmCardData('Test', { accountType: null, kc: {} }).raids.every((r) => r.kc === 0));
    const realFetch = global.fetch;
    let cardCalls = 0;
    global.fetch = async (url, opts) => {
      if (String(url).includes('/pvm')) {
        cardCalls++;
        return { ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => new Uint8Array([137, 80, 78, 71]).buffer };
      }
      return realFetch(url, opts);
    };
    try {
      const att = await S.pvmCardAttachment(PRIMARY);
      ok('pvm card: known RSN returns an attachment named pvm.png',
        !!att && att.name === 'pvm.png' && cardCalls === 1, `calls=${cardCalls}`);
      ok('pvm card: empty RSN returns null', (await S.pvmCardAttachment('')) === null);
      const none = await S.pvmCardAttachment('zzq no such rsn 9981');
      ok('pvm card: unknown RSN returns null', none === null);
    } finally {
      global.fetch = realFetch;
    }
    const recruitSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'applications', 'recruit.js'), 'utf8');
    const hookAt = recruitSrc.indexOf('pvmCardAttachment');
    ok('pvm card: recruit.js references the helper exactly once',
      hookAt >= 0 && recruitSrc.indexOf('pvmCardAttachment', hookAt + 1) === -1);
    const skillsAt = recruitSrc.indexOf('skillsCardAttachment');
    const createAt = recruitSrc.indexOf('forum.threads');
    const approveAt = recruitSrc.indexOf("decision === 'approve'");
    ok('pvm card: hook sits in the submit path after the skills card, before the decision handler',
      createAt >= 0 && skillsAt > createAt && hookAt > skillsAt && approveAt > hookAt);
    const showSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'cards', 'showoff.js'), 'utf8');
    const fnAt = showSrc.indexOf('async function pvmCardAttachment');
    const fnBody = showSrc.slice(fnAt, showSrc.indexOf('\n}\n', fnAt));
    ok('pvm card: helper has no gate and no cooldown call',
      fnAt > 0 && !/ownAccountGate|noteUse/.test(fnBody));
  }


  sec('Z. self-healing account gate + player autocomplete');
  // Dec 3, 2026: the account-type gate looks the name up on WOM and
  // states the badge itself when the type maps; /skills etc. suggest
  // player names (own, linked, WOM group roster). WOM is stubbed, no
  // live network. Fixture files are restored afterwards.
  {
    const womZ = require(path.join(__dirname, '..', 'src', 'cards', 'wom.js'));
    const files = ['rsn-links.json', 'badges.json', 'wom-group.json'];
    const saved = {};
    for (const f of files) { try { saved[f] = fs.readFileSync(path.join(DATA, f), 'utf8'); } catch { saved[f] = null; } }
    const realGetStatsZ = womZ.getStats;
    const realSearchZ = womZ.searchPlayers;
    const UZ = '990000000000000901';
    const UZ2 = '990000000000000902';
    const GATE_TEXT = (n) => `Set the account type for **${n}** first. Press **Account Type**, pick its mode, then run the command again.`;
    let calls = 0;
    let answer = { accountType: 'regular' };
    womZ.getStats = async () => { calls++; if (answer === 'throw') throw new Error('boom'); return answer; };
    womZ.searchPlayers = async () => { throw new Error('search must not run'); };
    const links = JSON.parse(saved['rsn-links.json'] || '{}');
    links[UZ] = { rsns: ['Zgate Main', 'Zgate Group', 'Zgate Ghost', 'Zgate Down'], active: 'Zgate Main' };
    links[UZ2] = { rsns: ['Zlinked Pal'] };
    fs.writeFileSync(path.join(DATA, 'rsn-links.json'), JSON.stringify(links));
    const gateOf = async (rsn) => {
      let pl = null;
      try { pl = await S.skillsPayload(rsn, UZ); } catch (e) { pl = { content: 'threw ' + e.message }; }
      return pl;
    };
    try {
      const a = await gateOf('Zgate Main');
      ok('gate heal: WOM regular lets the card run, no gate prompt', !(a && a.content === GATE_TEXT('Zgate Main')) && !String((a && a.content) || '').startsWith('threw'), a && a.content);
      ok('gate heal: the badge is stored as main', T.getStatedBadge(UZ, 'Zgate Main') === 'main');
      const before = calls;
      await gateOf('Zgate Main');
      ok('gate heal: a stored badge needs no further WOM lookup', calls === before);

      answer = { accountType: 'group_ironman' };
      const g1 = await gateOf('Zgate Group');
      ok('gate heal: a group-iron WOM type still gets the prompt word for word', g1 && g1.content === GATE_TEXT('Zgate Group') && !T.getStatedBadge(UZ, 'Zgate Group'));
      ok('gate heal: the prompt keeps its Account Type button', flat(g1).some((c) => c.id === 'team:badge' && c.label === 'Account Type'));
      const n1 = calls;
      await gateOf('Zgate Group'); await gateOf('Zgate Group'); await gateOf('Zgate Group');
      ok('gate heal: an unsettled name is memoised, repeat cards fire no new lookup', calls === n1);

      answer = { notFound: true };
      const g2 = await gateOf('Zgate Ghost');
      ok('gate heal: a not-found WOM name still gets the prompt', g2 && g2.content === GATE_TEXT('Zgate Ghost') && !T.getStatedBadge(UZ, 'Zgate Ghost'));
      answer = 'throw';
      const g3 = await gateOf('Zgate Down');
      ok('gate heal: a failed WOM lookup still gets the prompt', g3 && g3.content === GATE_TEXT('Zgate Down') && !T.getStatedBadge(UZ, 'Zgate Down'));

      // Autocomplete for the /skills player box.
      fs.writeFileSync(path.join(DATA, 'wom-group.json'), JSON.stringify(
        ['Zgroup Only', ...Array.from({ length: 30 }, (_, i) => `Zfill ${String(i).padStart(2, '0')}`)].map((rsn) => ({ rsn }))));
      const acIx = (name, value, uid) => {
        const ix = { commandName: 'skills', user: { id: uid }, responded: null,
          options: { getFocused: (full) => (full ? { name, value } : value), getString: () => null },
          respond: async (c) => { ix.responded = c; } };
        return ix;
      };
      const ac = acIx('player', 'zgate', UZ); await S.handleAutocomplete(ac);
      ok('player autocomplete: the caller\'s own linked names come back', ['Zgate Main', 'Zgate Group'].every((n) => ac.responded.some((c) => c.value === n)), JSON.stringify(ac.responded));
      const ac2 = acIx('player', 'zlinked', UZ); await S.handleAutocomplete(ac2);
      ok('player autocomplete: another member\'s linked name is suggested', ac2.responded.some((c) => c.value === 'Zlinked Pal'));
      const ac3 = acIx('player', 'zgroup', UZ); await S.handleAutocomplete(ac3);
      ok('player autocomplete: a WOM-group-only name is suggested', ac3.responded.some((c) => c.value === 'Zgroup Only'));
      const ac4 = acIx('player', 'zfill', UZ); await S.handleAutocomplete(ac4);
      ok('player autocomplete: capped at 25 rows', ac4.responded.length === 25);
      const ac5 = acIx('player', 'Z', UZ); await S.handleAutocomplete(ac5);
      ok('player autocomplete: own names lead the list', ac5.responded[0].value === 'Zgate Main');
      const ac6 = acIx('skill', 'att', UZ); await S.handleAutocomplete(ac6);
      ok('player autocomplete: the skill box still returns skills', ac6.responded.length > 0 && !ac6.responded.some((c) => /^Z/.test(c.value)));
      const cmds = S.commands.map((c) => c.data.toJSON());
      const withAc = ['total', 'skills', 'profile', 'kc', 'gains', 'clog', 'dry'].every((n) => {
        const o = cmds.find((c) => c.name === n).options.find((x) => x.name === 'player');
        return o && o.autocomplete === true;
      });
      ok('player autocomplete: enabled on total, skills, profile, kc, gains, clog, dry', withAc);
    } finally {
      womZ.getStats = realGetStatsZ;
      womZ.searchPlayers = realSearchZ;
      for (const f of files) {
        if (saved[f] === null) { try { fs.unlinkSync(path.join(DATA, f)); } catch {} } else fs.writeFileSync(path.join(DATA, f), saved[f]);
      }
    }
  }


  sec(null);
  console.log(`SECTION-TIME total: ${secTimes.reduce((a, s) => a + s.ms, 0)}ms`);
  console.log(`\nRESULT: ${pass} pass, ${fail} fail`);
  if (fails.length) console.log('FAILURES:', fails.join(' ;; '));
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('SCRIPT FAIL', e); process.exit(1); });
