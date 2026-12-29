// Quiet roster: an Owner Controls card listing every Friend, Guest
// and Member by how quiet they have been — one pass over the roster
// to spot dead weight, instead of running /activity person by person
// (Dec 12, 2026). The card is drawn by the website card
// service in the house style, same renderer as /activity; the
// controls ride on the card as buttons (section switch, window flip,
// paging), like /activity's.
//
// STANDING IS READ FROM THE RECORD, never inferred from roles:
// store.getMembership is the only standing source. 'member' records
// are Members, 'guest' records are Guests, 'left' records are
// departed and excluded. The one role-read is the system's own rule
// for Friends: Friend of the Clan state IS the Friend role (a
// Move-to-Friend writes no record — it clears it), so a person with
// NO record who holds the Friend role is a Friend. Anyone else in
// the guild (no record, no Friend role — newcomers who never
// applied, bots) is not on the roster. A fourth VIEW, Gone Quiet,
// is not a section: it cuts across all three sections and lists
// everyone with no counted activity inside the selected window
// (never-active people included; on All-time it is exactly the
// never-active), longest quiet first, each row naming the standing
// the record gives them.
//
// Numbers come from the activity store (counts only, never content)
// via activity.rosterStats: all-time totals, trailing 14d / 28d
// windows, and each person's last active day. A third signal rides
// alongside Discord messages and voice: clan-chat (CC) lines, counted
// by the activity engine from the DropTracker relay in #clan-chat
// under each speaker's RSN and folded onto people here through the
// RSN-link records (membership.computeOwnerMap — the same identity
// resolution the checklist uses). A person's last-active is the
// newest of the three signals, so someone silent on Discord but
// talking in the clan chat does not read as dead weight. The card
// prints the store's real coverage floors — messages counted since
// the backfill floor, voice only since tracking started, CC since
// the relay floor with its honesty rule (a CC zero means not heard
// while a relay was online, not proven inactive) — so a zero is
// never overstated. The report names people only: no channel names
// appear anywhere in it, by construction.
//
// The door is owner-only (isOwner: Lord of Chaos, no Administrator
// bypass) on the post and on every card button. The Owner Controls
// panel button shipped on the owner's go (Dec 12, 2026), after he ruled
// on the rendered proofs (see owner-controls.js).
//
// The new card style (Dec 24, 2026, Surface 5 of the card-style
// run): the roster post stands as a Components V2 message. The same
// card picture sits in a red container; under a divider, the same
// section tabs and nav buttons. When the card service is down, the
// fallback is the same words as container text, never an old-style
// embed. The roster is not a standing post (no panel record): the
// Owner Controls door posts a fresh message each time, and a button
// tap re-renders that message in place. A pre-style roster message
// cannot take the new style by edit (Discord sets the style at
// creation), so the first tap on one deletes it and posts the
// converted roster fresh in the same thread, once.
const {
  AttachmentBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ContainerBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder, MessageFlags,
  SeparatorBuilder, TextDisplayBuilder,
} = require('discord.js');
const config = require('../config');
const store = require('../store');
const layouts = require('../layouts');
const activity = require('../cards/activity');
const { loadLinks, computeOwnerMap } = require('../membership');
const { isOwner, fmtDayLong } = require('../utils');

const TAG = '[quiet-roster]';
const HOUSE_RED = 0xA31621; // the hub's frame red (Surface 1)

const TEXT = {
  ownerOnly: 'Owner only.',
  posted: 'Quiet roster posted.',
  emptySection: 'No one is in this section.',
  emptyGoneQuiet: 'No one is gone quiet in this window.',
};

const SECTIONS = ['friends', 'guests', 'members'];
// Gone Quiet is a view over all three sections, not a fourth
// standing: the controller offers it alongside the sections.
const GONE_QUIET = 'gonequiet';
const VIEWS = [...SECTIONS, GONE_QUIET];
const SECTION_LABEL = {
  friends: 'Friends of the Clan',
  guests: 'Guests',
  members: 'Members',
  gonequiet: 'Gone Quiet',
};
// Window flip order: all-time (totals since coverage start) is the
// default, then the trailing windows the store supports.
const WINDOWS = ['all', 'd28', 'd14'];
const NEXT_WINDOW = { all: 'd28', d28: 'd14', d14: 'all' };
const WINDOW_LABEL = { all: 'All-time', d28: 'Last 28 Days', d14: 'Last 14 Days' };
const PAGE_SIZE = 10;

// ---- Standing + grouping (pure) --------------------------------------
// person: { id, name, bot, roles: [roleId, ...] } — the Discord
// adapter below builds this shape from guild members; tests build it
// by hand. Returns 'friends' | 'guests' | 'members' | null.
function resolveSection(person, membership, friendRoleId) {
  if (!person || person.bot) return null;
  const rec = membership ? membership[person.id] : null;
  if (rec) {
    if (rec.standing === 'member') return 'members';
    if (rec.standing === 'guest') return 'guests';
    return null; // 'left' (departed) or anything else: not on the roster
  }
  if (friendRoleId && Array.isArray(person.roles) && person.roles.includes(friendRoleId)) {
    return 'friends';
  }
  return null;
}

// Fold the store's per-RSN clan-chat aggregates onto Discord user
// ids through the link records: every RSN a person has linked
// counts toward that person (alts included). RSNs nobody on the
// roster has linked — in-game guests, unlinked speakers — are
// simply not folded; standing is never inferred from a CC line.
function ccByUserFromStats(stats, links) {
  const byRsn = (stats && stats.cc && stats.cc.byRsn) || {};
  const owners = computeOwnerMap(links || {});
  const out = {};
  for (const [key, agg] of Object.entries(byRsn)) {
    const userId = owners.get(key);
    if (!userId || !agg) continue;
    const u = out[userId] || (out[userId] = { all: 0, d14: 0, d28: 0, lastActive: null });
    u.all += agg.all || 0;
    u.d14 += agg.d14 || 0;
    u.d28 += agg.d28 || 0;
    if (agg.lastActive && (u.lastActive === null || agg.lastActive > u.lastActive)) {
      u.lastActive = agg.lastActive;
    }
  }
  return out;
}

// Group the guild's people into the three sections, each entry
// carrying the person's activity aggregates (zeros when the store
// has never counted them). ccByUser is ccByUserFromStats' output;
// a person's lastActive is the newest day any of the three signals
// (Discord message, voice, clan-chat line) was counted.
function buildRoster({ people, membership, friendRoleId, stats, ccByUser }) {
  const sections = { friends: [], guests: [], members: [] };
  const users = (stats && stats.users) || {};
  const cc = ccByUser || {};
  for (const person of people || []) {
    const section = resolveSection(person, membership, friendRoleId);
    if (!section) continue;
    const st = users[person.id] || null;
    const cu = cc[person.id] || null;
    let lastActive = st ? st.lastActive : null;
    if (cu && cu.lastActive && (lastActive === null || cu.lastActive > lastActive)) {
      lastActive = cu.lastActive;
    }
    sections[section].push({
      userId: person.id,
      name: person.name || 'Unknown member',
      section,
      lastActive,
      all: {
        m: st ? st.m || 0 : 0, v: st ? st.v || 0 : 0, c: cu ? cu.all || 0 : 0,
      },
      d28: {
        m: st && st.d28 ? st.d28.m || 0 : 0,
        v: st && st.d28 ? st.d28.v || 0 : 0,
        c: cu ? cu.d28 || 0 : 0,
      },
      d14: {
        m: st && st.d14 ? st.d14.m || 0 : 0,
        v: st && st.d14 ? st.d14.v || 0 : 0,
        c: cu ? cu.d14 || 0 : 0,
      },
    });
  }
  return sections;
}

// Quietest first: never-active (no last active day) at the very top,
// then least-recently active; ties break on the window's own totals
// (fewest messages, then fewest clan-chat lines, then least voice),
// then name, so the order is stable across renders.
function sortEntries(entries, window) {
  const w = WINDOWS.includes(window) ? window : 'all';
  return [...(entries || [])].sort((a, b) => {
    const la = a.lastActive || '';
    const lb = b.lastActive || '';
    if (la !== lb) return la < lb ? -1 : 1;
    const wa = a[w] || a.all;
    const wb = b[w] || b.all;
    if (wa.m !== wb.m) return wa.m - wb.m;
    if ((wa.c || 0) !== (wb.c || 0)) return (wa.c || 0) - (wb.c || 0);
    if (wa.v !== wb.v) return wa.v - wb.v;
    return String(a.name).toLowerCase().localeCompare(String(b.name).toLowerCase());
  });
}

// Gone Quiet: everyone on the roster with NO counted activity in
// the selected window, across all three signals (messages, voice,
// clan chat). A zero window total on every signal is exactly "last
// active is older than the window"; people who have never been
// counted have zero in every window, so they are always in. On
// All-time the window total is the all-time total, so the view is
// exactly the never-active — the extra lastActive check pins that
// reading even if a store ever disagreed with itself. Sorted
// longest quiet first (sortEntries: never-active at the top, then
// least-recently active), same as the sections.
function goneQuietEntries(roster, window) {
  const w = WINDOWS.includes(window) ? window : 'all';
  const all = [];
  for (const sec of SECTIONS) {
    for (const e of (roster && roster[sec]) || []) all.push(e);
  }
  const quiet = all.filter((e) => {
    const t = e[w] || e.all;
    if ((t.m || 0) !== 0 || (t.c || 0) !== 0 || (t.v || 0) !== 0) return false;
    if (w === 'all') return !e.lastActive;
    return true;
  });
  return sortEntries(quiet, w);
}

function paginate(entries, page, pageSize = PAGE_SIZE) {
  const total = (entries || []).length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  let p = Number.isFinite(Number(page)) ? Math.trunc(Number(page)) : 1;
  if (p < 1) p = 1;
  if (p > pages) p = pages;
  const start = (p - 1) * pageSize;
  return { rows: (entries || []).slice(start, start + pageSize), page: p, pages, total };
}

// 'YYYY-MM-DD' -> 'November 20, 2026' (the card family's date
// style): the rendering lives in utils as fmtDayLong; this
// module's long-standing export name rides on it.
const fmtDay = fmtDayLong;

function fmtVoice(seconds) {
  const h = (seconds || 0) / 3600;
  if (h > 0 && h < 0.05) return '<0.1 hours';
  return `${h.toFixed(1)} hours`;
}

// ---- Card body (what the card service draws) --------------------------
function buildCardBody({ guildName, section, window, page, roster, coverage }) {
  const sec = VIEWS.includes(section) ? section : 'friends';
  const win = WINDOWS.includes(window) ? window : 'all';
  const sorted = sec === GONE_QUIET
    ? goneQuietEntries(roster, win)
    : sortEntries((roster && roster[sec]) || [], win);
  const pg = paginate(sorted, page);
  const rows = pg.rows.map((e) => {
    const w = e[win] || e.all;
    return {
      name: e.name,
      // Gone Quiet rows name the person's standing (from the
      // record, via their section); section rows are already
      // grouped under their standing's heading and carry null.
      standing: sec === GONE_QUIET ? (SECTION_LABEL[e.section] || null) : null,
      messages: w.m || 0,
      cc: w.c || 0,
      voiceSeconds: Math.round(w.v || 0),
      lastActive: fmtDay(e.lastActive),
      never: !e.lastActive,
      zero: (w.m || 0) === 0 && (w.c || 0) === 0 && (w.v || 0) === 0,
    };
  });
  return {
    view: 'quiet-roster',
    guildName: guildName || 'Oath Forsaken',
    section: sec,
    sectionLabel: SECTION_LABEL[sec],
    window: win,
    windowLabel: WINDOW_LABEL[win],
    page: pg.page,
    pages: pg.pages,
    total: pg.total,
    pageSize: PAGE_SIZE,
    emptyText: sec === GONE_QUIET ? TEXT.emptyGoneQuiet : null,
    rows,
    messagesSince: fmtDay(coverage && coverage.messagesSince),
    voiceSince: fmtDay(coverage && coverage.voiceSince),
    ccSince: fmtDay(coverage && coverage.ccSince),
  };
}

// ---- Buttons ------------------------------------------------------------
// State rides in the customId: quiet:<kind>:<section>:<window>:<page>
// kind: s = switch section (section slot is the target, page resets
// to 1), w = cycle the window, p = previous page, n = next page,
// r = refresh. Every press is owner-gated in the handler below.
function buttonsFor(state) {
  const { section, window, page, pages } = state;
  const sectionRow = new ActionRowBuilder().addComponents(
    VIEWS.map((s) => new ButtonBuilder()
      .setCustomId(`quiet:s:${s}:${window}:1`)
      .setLabel(SECTION_LABEL[s])
      .setStyle(s === section ? ButtonStyle.Primary : ButtonStyle.Secondary)),
  );
  const navRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`quiet:w:${section}:${window}:${page}`)
      .setLabel(WINDOW_LABEL[window])
      .setStyle(ButtonStyle.Secondary),
    new ButtonBuilder()
      .setCustomId(`quiet:p:${section}:${window}:${page}`)
      .setLabel('Prev')
      .setStyle(ButtonStyle.Secondary)
      .setEmoji('◀️')
      .setDisabled(page <= 1),
    new ButtonBuilder()
      .setCustomId(`quiet:n:${section}:${window}:${page}`)
      .setLabel('Next')
      .setStyle(ButtonStyle.Secondary)
      .setEmoji('▶️')
      .setDisabled(page >= pages),
    new ButtonBuilder()
      .setCustomId(`quiet:r:${section}:${window}:${page}`)
      .setLabel('Refresh')
      .setStyle(ButtonStyle.Secondary),
  );
  return [sectionRow, navRow];
}

function parseButtonState(parts) {
  // parts[0] is 'quiet'.
  const kind = parts[1];
  let section = VIEWS.includes(parts[2]) ? parts[2] : 'friends';
  let window = WINDOWS.includes(parts[3]) ? parts[3] : 'all';
  let page = Number.isFinite(Number(parts[4])) ? Math.trunc(Number(parts[4])) : 1;
  if (kind === 's') page = 1;
  if (kind === 'w') window = NEXT_WINDOW[window] || 'all';
  if (kind === 'p') page = Math.max(1, page - 1);
  if (kind === 'n') page = page + 1;
  return { section, window, page };
}

// ---- Card service fetch: the card family's one shared door,
// showoff.fetchCard (keep-alive connection, 429 retries inside). --
const { fetchCard } = require('../cards/showoff');

async function fetchQuietCard(body) {
  return fetchCard('/quiet-roster', body);
}

// The plain-embed fallback for a card-service outage: the same page
// of the same roster, as text. Mirrors activity's fallback habit.
function quietFallbackEmbed(body) {
  const e = new EmbedBuilder().setColor(0x6b0e0e);
  const order = body.section === GONE_QUIET ? 'longest quiet first' : 'quietest first';
  const lines = [
    `**${body.sectionLabel}** · ${body.windowLabel} · Page ${body.page} of ${body.pages} · ${body.total} people, ${order}`,
    `Messages counted since ${body.messagesSince || '—'} · Voice counted since ${body.voiceSince || '—'}`,
    `Clan chat counted since ${body.ccSince || '—'} — a clan-chat zero means not heard while a relay was online, not proof of inactivity`,
    '',
  ];
  if (!body.rows.length) {
    lines.push(body.emptyText || TEXT.emptySection);
  } else {
    for (const r of body.rows) {
      const who = r.standing ? `${r.name} (${r.standing})` : r.name;
      lines.push(`• ${who} — ${r.messages} messages · ${r.cc || 0} clan chat · ${fmtVoice(r.voiceSeconds)} · last active ${r.never ? 'never' : r.lastActive}`);
    }
  }
  return e
    .setTitle(`${body.guildName} — Quiet roster`)
    .setDescription(lines.join('\n'))
    .setFooter({ text: 'The card service is down right now, so this is the plain version.' });
}

// ---- Discord adapters ---------------------------------------------------
function peopleFrom(members) {
  return [...members].map((m) => ({
    id: m.id,
    name: m.displayName,
    bot: !!(m.user && m.user.bot),
    roles: m.roles && m.roles.cache ? [...m.roles.cache.keys()] : [],
  }));
}

function peopleOf(guild) {
  return peopleFrom(guild.members.cache.values());
}

async function quietRosterPayload(guild, state) {
  // The member list comes through the shared cache (src/guild-cache
  // .js), NOT a raw guild.members.fetch(). That fetch is a gateway
  // opcode-8 request and Discord rate-limits it hard — the Dec 15,
  // 2026 journal shows retry_after of 22s when the roster's own post
  // and a section tap landed back to back — and every roster
  // interaction used to await it before acknowledging, so a tap
  // blew Discord's 3-second ack window and showed "Something went
  // wrong" even though the card posted. getMembers serves the
  // 5-minute shared cache, shares one in-flight fetch between
  // callers, and falls back to a recent stale copy on failure; on a
  // total miss the gateway member cache is the last resort. The
  // roster is a spot-check surface, so a minutes-old list is fine.
  const { getMembers } = require('../guild-cache');
  const members = await getMembers(guild).catch(() => null);
  const stats = activity.rosterStats();
  const roster = buildRoster({
    people: members ? peopleFrom(members.values()) : peopleOf(guild),
    membership: store.getMembership(guild.id),
    friendRoleId: config.roles.friend,
    stats,
    ccByUser: ccByUserFromStats(stats, loadLinks()),
  });
  const body = buildCardBody({
    guildName: guild.name,
    section: state.section,
    window: state.window,
    page: state.page,
    roster,
    coverage: stats.coverage,
  });
  const btnState = { section: body.section, window: body.window, page: body.page, pages: body.pages };
  const card = await fetchQuietCard(body);
  const files = card ? [new AttachmentBuilder(card, { name: 'quiet-roster.png' })] : null;
  return buildPayload(body, files, buttonsFor(btnState));
}

// The roster post in the new card style: one red container holding
// the card picture (or, when the card service is down, the roster's
// words as text), a divider, then the button rows. quietFallbackEmbed
// stays the fallback words' single source; the fallback text is its
// title, description and footer, word for word.
function buildPayload(body, files, rows) {
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  if (files) {
    container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(
      new MediaGalleryItemBuilder().setURL('attachment://quiet-roster.png').setDescription('Quiet roster'),
    ));
  } else {
    const embed = quietFallbackEmbed(body).toJSON();
    const parts = [`## ${embed.title}`, embed.description];
    if (embed.footer && embed.footer.text) parts.push(embed.footer.text);
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(parts.join('\n\n')));
  }
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(...rows);
  // Layout store: the buttons edit this post in place. The template
  // routes on the state keys, so [Section] and [Window] are the keys
  // the custom ids carry; the header's words take the labels
  // ([Section label], [Window label]) and the head count
  // ([People count]). The template holds one sample row: it takes
  // the page's first row, the way the Notes View takes the newest
  // note. A section row carries no standing (the built words show
  // none), so [Standing] fills only where a row has one (Gone Quiet).
  const firstRow = (body.rows || [])[0];
  return layouts.applyLayout('Quiet Roster', {
    flags: MessageFlags.IsComponentsV2,
    files: files || [],
    components: [container],
    allowedMentions: { parse: [] },
  }, {
    editsInPlace: true,
    slots: {
      ...(files ? { Picture: 'attachment://quiet-roster.png' } : {}),
      Section: body.section,
      Window: body.window,
      'Section label': body.sectionLabel,
      'Window label': body.windowLabel,
      Page: body.page,
      Pages: body.pages,
      'People count': body.total,
      ...(firstRow ? {
        'Member name': firstRow.name,
        'Message count': firstRow.messages,
        'Clan chat count': firstRow.cc || 0,
        'Voice time': fmtVoice(firstRow.voiceSeconds),
        Date: firstRow.never ? 'never' : firstRow.lastActive,
        ...(firstRow.standing ? { Standing: firstRow.standing } : {}),
      } : {}),
    },
  });
}

const DEFAULT_STATE = { section: 'members', window: 'all', page: 1 };

// The Owner Controls door: posts the card as a fresh message in the
// panel thread (the thread is the private surface, so the card is a
// normal message there, not an ephemeral). Owner-gated here as well
// as in owner-controls.js, so the function is safe to call from
// either door.
async function postQuietRoster(interaction) {
  if (!isOwner(interaction)) {
    await interaction.reply({ content: TEXT.ownerOnly, ephemeral: true });
    return;
  }
  await interaction.deferReply({ ephemeral: true });
  try {
    const payload = await quietRosterPayload(interaction.guild, DEFAULT_STATE);
    await interaction.channel.send(payload);
    await interaction.editReply(TEXT.posted);
  } catch (err) {
    console.error(`${TAG} post failed:`, err.message);
    await interaction.editReply('The quiet roster could not be built. Check the bot log.');
  }
}

// Card buttons: re-render the same card in place. Owner-only — the
// card lives in the owner thread, and its buttons stay owner-only
// even if the message is ever quoted elsewhere. The update is
// DEFERRED FIRST (Dec 15, 2026 fix, the same ack class the fix-all
// pass applied to the checklist and showoff buttons): the payload
// build reads the member list and renders through the card service,
// either of which can outlast Discord's 3-second ack window, and an
// un-acked tap reads as "Something went wrong" to the presser. The
// deferred reply is then edited with the finished card, in place,
// exactly like update() did.
async function handleQuietRosterButton(interaction) {
  if (!isOwner(interaction)) {
    await interaction.reply({ content: TEXT.ownerOnly, ephemeral: true });
    return;
  }
  await interaction.deferUpdate().catch(() => {});
  try {
    const state = parseButtonState(interaction.customId.split(':'));
    const payload = await quietRosterPayload(interaction.guild, state);
    // Conversion (Dec 24, 2026): a pre-style roster message cannot
    // take the new card style by edit, so the first tap on one
    // deletes it and the converted roster posts fresh in the same
    // thread. A message whose flags cannot be read is left to the
    // plain edit path. A failed delete posts nothing (the throw
    // lands in the follow-up below): the next tap retries rather
    // than duplicating the roster.
    const msg = interaction.message;
    if (msg && msg.flags && typeof msg.flags.has === 'function'
      && !msg.flags.has(MessageFlags.IsComponentsV2)) {
      await msg.delete();
      await interaction.channel.send(payload);
      return;
    }
    await interaction.editReply(payload);
  } catch (err) {
    console.error(`${TAG} button render failed:`, err.message);
    await interaction.followUp({
      content: 'The quiet roster could not be rebuilt. Check the bot log.',
      ephemeral: true,
    }).catch(() => {});
  }
}

module.exports = {
  TEXT,
  SECTIONS,
  GONE_QUIET,
  VIEWS,
  SECTION_LABEL,
  WINDOWS,
  NEXT_WINDOW,
  WINDOW_LABEL,
  PAGE_SIZE,
  resolveSection,
  ccByUserFromStats,
  buildRoster,
  goneQuietEntries,
  sortEntries,
  paginate,
  fmtDay,
  fmtVoice,
  buildCardBody,
  buttonsFor,
  parseButtonState,
  quietFallbackEmbed,
  buildPayload,
  quietRosterPayload,
  postQuietRoster,
  handleQuietRosterButton,
};
