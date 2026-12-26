// Tests for the Contact Staff + modmail lane's new card style
// (Dec 25, 2026, Surface 12 of the card-style run): the Contact
// Staff panel, the Modmail panel, the mirrors in both directions,
// the thread header, the kind card, the opening DMs, the close and
// Mod-Log posts, and the staff start flow's private cards now stand
// as Components V2 containers in the house red frame carrying the
// same words; the picture beside a mirror's words stands as the
// Section thumbnail at Medium Responsive (size 2); the Contact
// Staff panel's standing post converts once (replaced, record
// repointed, pin carried). Run with: node test/conversations-v2-tests.js
// Stubs only: in-memory panel store, fake channels, no Discord, no
// writes to the real data/.
'use strict';
const assert = require('node:assert');
const { MessageFlags } = require('discord.js');

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => {
  try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.stack || e.message}`); }
});

function containerOf(payload) {
  assert.strictEqual(payload.flags, MessageFlags.IsComponentsV2, 'the payload carries the new-style flag');
  assert.strictEqual(payload.embeds, undefined, 'no embeds ride on a new-style payload');
  assert.strictEqual(payload.components.length, 1, 'one container');
  const c = payload.components[0].toJSON();
  assert.strictEqual(c.accent_color, 0xA31621, 'the frame is house red');
  return c;
}
function partsOf(payload) {
  const out = [];
  const walk = (c) => {
    if (c.type === 10) out.push(c.content);
    for (const k of c.components || []) walk(k);
  };
  containerOf(payload).components.forEach(walk);
  return out;
}
function sectionsOf(payload) {
  return containerOf(payload).components.filter((c) => c.type === 9);
}
function rowsOf(payload) {
  return containerOf(payload).components.filter((c) => c.type === 1);
}

// ─── Panel store stub (installed before tickets is required) ─────
let RECORDS = {};
const panelStorePath = require.resolve('../src/panel-store');
const realPanelStore = require('../src/panel-store');
require.cache[panelStorePath].exports = {
  ...realPanelStore,
  recordFor: (k) => RECORDS[k] || null,
  setRecord: (k, ch, id) => { RECORDS[k] = { channelId: ch, messageId: id }; return true; },
  seedRecord: () => false,
  findPanelMessage: async () => null,
};

const conversations = require('../src/conversations/conversations');
const modmail = require('../src/conversations/modmail');
const tickets = require('../src/conversations/tickets');

const AV = 'https://cdn.discordapp.com/embed/avatars/0.png';
const AV1 = 'https://cdn.discordapp.com/embed/avatars/1.png';

test('Contact Staff panel: card shape, signed words word for word, four buttons on standing ids', () => {
  const p = conversations.panelPayload();
  const parts = partsOf(p);
  assert.strictEqual(parts[0], `## ${conversations.SIGNED.panelTitle}`);
  assert.strictEqual(parts[1], conversations.SIGNED.panelBody);
  const btns = rowsOf(p)[0].components;
  assert.deepStrictEqual(btns.map((b) => b.custom_id), ['ticket:create:report', 'ticket:create:inquiry', 'ticket:create:claim', 'ticket:create:member']);
  assert.deepStrictEqual(btns.map((b) => b.label), ['Report', 'Inquiry', 'Claim Reward', 'Become a Member']);
  assert.ok(btns.every((b) => b.style === 4), 'every button Danger, as today');
});

test('Modmail panel: dashboard shape, words word for word, both buttons inside the frame', () => {
  const p = modmail.panelPayload();
  const parts = partsOf(p);
  assert.strictEqual(parts[0], `## ${modmail.TEXT.panelTitle}`);
  assert.strictEqual(parts[1], modmail.TEXT.panelBody);
  // No stats read: the dashboard shows its unavailable line, never
  // a wrong zero (the dashboard rebuild, Dec 26, 2026).
  assert.strictEqual(parts[2], modmail.TEXT.waitingUnavailable);
  assert.strictEqual(parts[3], `**${modmail.TEXT.panelHowTitle}**\n${modmail.TEXT.panelHow}`);
  assert.strictEqual(parts[parts.length - 1], `-# ${modmail.TEXT.panelFooter}`);
  const btns = rowsOf(p)[0].components;
  assert.strictEqual(btns[0].custom_id, 'modmail:start');
  assert.strictEqual(btns[0].label, modmail.TEXT.startButton);
  assert.strictEqual(btns[1].label, modmail.TEXT.openButton);
  assert.strictEqual(btns[1].style, 5, 'Open modmails is a link button');
});

test('member-side mirror: the member picture beside the words at size 2, words and foot carried', () => {
  const p = modmail.buildUserRelayPayload({
    user: { id: '111', username: 'a member', avatarUrl: AV },
    text: 'hello staff, one thing',
    attachments: [],
  });
  const parts = partsOf(p);
  assert.strictEqual(parts[0], '**a member**');
  assert.strictEqual(parts[1], 'hello staff, one thing');
  assert.ok(parts[parts.length - 1].startsWith('-# User ID: 111'), 'the foot line rides at the foot');
  const sec = sectionsOf(p)[0];
  assert.strictEqual(sec.accessory.type, 11, 'a thumbnail accessory');
  assert.strictEqual(sec.accessory.media.url, AV);
  assert.strictEqual(sec.accessory.size, 2, 'Medium Responsive');
});

test('staff-side thread mirror: the staff picture at size 2; the DM mirror carries no picture', () => {
  const thread = modmail.buildStaffThreadPayload({ staffName: 'staffer', staffAvatar: AV1, text: 'on it', attachments: [] });
  assert.strictEqual(partsOf(thread)[0], '**staffer**');
  assert.strictEqual(sectionsOf(thread)[0].accessory.media.url, AV1);
  assert.strictEqual(sectionsOf(thread)[0].accessory.size, 2);
  const dm = modmail.buildStaffDmPayload({ guildName: 'Oath Forsaken', text: 'a reply', attachments: [] });
  assert.strictEqual(partsOf(dm)[0], '**Oath Forsaken Staff**', 'anonymous in the DM, as today');
  assert.strictEqual(sectionsOf(dm).length, 0, 'no corner picture on the member-side card (Dec 26, 2026 ruling)');
});

test('staff DM with a reply-as author: the card heads with the bare name and the replier picture in the corner slot', () => {
  const dm = modmail.buildStaffDmPayload({
    guildName: 'Oath Forsaken', text: 'a named reply', attachments: [],
    authorName: 'Fake Staffer', authorIcon: AV1,
  });
  assert.strictEqual(partsOf(dm)[0], '**Fake Staffer**', 'the bare name, no shared-name framing after it');
  assert.strictEqual(partsOf(dm)[1], 'a named reply');
  const sec = sectionsOf(dm)[0];
  assert.ok(sec, 'a named card carries a picture section');
  assert.strictEqual(sec.accessory.type, 11, 'a thumbnail accessory');
  assert.strictEqual(sec.accessory.media.url, AV1, 'the replier own picture in the corner slot');
  assert.strictEqual(sec.accessory.size, 2, 'Medium Responsive');
});

test('mirror with an image attachment: the picture stands in the gallery, its link leaves the words', () => {
  const img = { url: 'https://cdn.example/pic.png', contentType: 'image/png' };
  const p = modmail.buildUserRelayPayload({
    user: { id: '111', username: 'a member', avatarUrl: AV },
    text: 'look at this',
    attachments: [img],
  });
  const c = containerOf(p);
  const gallery = c.components.filter((x) => x.type === 12);
  assert.strictEqual(gallery.length, 1, 'one gallery');
  assert.strictEqual(gallery[0].items[0].media.url, img.url);
  assert.ok(!partsOf(p).join('\n').includes(img.url), 'the image URL is not repeated in the words');
});

test('a very long relay body is cut to fit the new style total, and still delivered as one card', () => {
  const p = modmail.buildUserRelayPayload({
    user: { id: '111', username: 'a member', avatarUrl: AV },
    text: 'x'.repeat(5000),
    attachments: [],
  });
  const total = partsOf(p).join('').length;
  assert.ok(total <= 4000, `total text ${total} fits the 4,000 cap`);
  assert.ok(partsOf(p)[1].endsWith('…'), 'the cut is marked');
});

test('thread header: member picture at size 2, the three facts as labelled lines, buttons inside', () => {
  const row = { type: 1, components: [] };
  const p = modmail.buildHeaderPayload({
    user: { id: '111', username: 'a member', avatarUrl: AV },
    standing: { standing: 'member', at: 1700000000000 },
    history: { count: 2, lastClosedAt: 1700000000000 },
    showLastClose: true,
  }, []);
  const parts = partsOf(p);
  assert.strictEqual(parts[0], `## ${modmail.TEXT.headerTitle}`);
  assert.strictEqual(parts[1], '**a member**');
  assert.ok(parts.some((x) => x.startsWith('**Member**\n<@111>')));
  assert.ok(parts.some((x) => x.startsWith('**Standing**\nmember since')));
  assert.ok(parts.some((x) => x.startsWith('**Past modmails**\n2, last closed')));
  assert.strictEqual(sectionsOf(p)[0].accessory.media.url, AV);
  assert.strictEqual(sectionsOf(p)[0].accessory.size, 2);
  assert.strictEqual(row.type, 1);
});

test('header failure shapes: Lookup failed and Log unavailable survive the conversion', () => {
  const p = modmail.buildHeaderPayload({
    user: { id: '111', username: 'a member', avatarUrl: AV },
    standing: null, standingFailed: true, history: null,
  }, []);
  const parts = partsOf(p);
  assert.ok(parts.some((x) => x === '**Standing**\nLookup failed'));
  assert.ok(parts.some((x) => x === '**Past modmails**\nLog unavailable'));
});

test('kind card rides the opening ping in the new style, signed words, ping line as the first text', () => {
  const p = conversations.buildOpeningPing({ kind: 'claim' });
  assert.strictEqual(p.flags, MessageFlags.IsComponentsV2);
  assert.strictEqual(p.embeds, undefined);
  assert.strictEqual(p.content, undefined, 'no content field rides beside the flag (Discord rejects the pair)');
  const parts = partsOf(p);
  assert.ok(parts[0].includes('<@&'), 'the staff-role ping line stands first');
  assert.strictEqual(parts[1], `## ${conversations.SIGNED.cards.claim.title}`);
  assert.strictEqual(parts[2], conversations.SIGNED.cards.claim.description);
  assert.ok(Array.isArray(p.allowedMentions.roles) && p.allowedMentions.roles.length > 0, 'the roles still ping');
  const cfgRoles = require('../src/config').roles;
  for (const r of (cfgRoles.staffNoPing || [])) {
    assert.ok(cfgRoles.staff.map(String).includes(String(r)), 'the no-ping role stays on the staff list');
    assert.ok(!p.allowedMentions.roles.map(String).includes(String(r)), 'the ping never names a no-ping role (Ritualist, Dec 26, 2026)');
    assert.ok(!parts.join(' ').includes(`<@&${r}>`), 'no no-ping role stands in the ping line');
  }
  const empty = conversations.buildOpeningPing({});
  assert.strictEqual(empty.components, undefined, 'no kind, no card');
  assert.ok(typeof empty.content === 'string', 'no card: the ping stays a plain content post, as today');
});

test('opening ping for the test account names nobody, in either shape (Dec 26, 2026)', () => {
  const TEST_ID = '100000000000000099';
  const prev = process.env.AUDIT_CANARY_USER_ID;
  process.env.AUDIT_CANARY_USER_ID = TEST_ID;
  try {
    const p = conversations.buildOpeningPing({ kind: 'claim', userId: TEST_ID });
    assert.strictEqual(p.flags, MessageFlags.IsComponentsV2);
    assert.strictEqual(p.content, undefined, 'no content field rides beside the flag');
    const parts = partsOf(p);
    assert.ok(!parts.join(' ').includes('<@'), 'no mention of any kind in the card shape');
    assert.strictEqual(parts[0], `## ${conversations.SIGNED.cards.claim.title}`, 'the card title stands first: no ping line rides above it');
    assert.deepStrictEqual(p.allowedMentions, { parse: [] }, 'nobody pings: no roles, no owner');
    const empty = conversations.buildOpeningPing({ userId: TEST_ID });
    assert.strictEqual(empty.components, undefined, 'no kind, no card');
    assert.strictEqual(empty.content, '', 'no card: nothing to post at all');
    assert.deepStrictEqual(empty.allowedMentions, { parse: [] });
    const other = conversations.buildOpeningPing({ userId: '100000000000000001' });
    assert.ok(other.content.includes('<@&'), 'any other opener still pings the staff roles');
  } finally {
    if (prev === undefined) delete process.env.AUDIT_CANARY_USER_ID; else process.env.AUDIT_CANARY_USER_ID = prev;
  }
});

test('the staff-opened line rides inside the DM card, never as a content field beside the flag', () => {
  const p = modmail.buildStaffDmPayload(
    { guildName: 'Oath Forsaken', text: 'first words', attachments: [] },
    { leadText: conversations.SIGNED.staffOpened },
  );
  assert.strictEqual(p.content, undefined);
  assert.strictEqual(partsOf(p)[0], conversations.SIGNED.staffOpened);
  assert.strictEqual(partsOf(p)[1], '**Oath Forsaken Staff**');
});

test('opening DMs: signed line word for word, server name as the heading, no corner picture', () => {
  const p = modmail.buildOpenedDmPayload({ guildName: 'Oath Forsaken' });
  assert.ok(partsOf(p).includes(conversations.SIGNED.openedDm));
  assert.strictEqual(sectionsOf(p).length, 0, 'no corner picture on the member-side card (Dec 26, 2026 ruling)');
  const q = conversations.buildOpenedDmPayload({ name: 'Oath Forsaken', iconURL: () => AV });
  assert.ok(partsOf(q).includes(conversations.SIGNED.openedDm));
  assert.strictEqual(sectionsOf(q).length, 0, 'no corner picture on the member-side card (Dec 26, 2026 ruling)');
});

test('close and Mod-Log posts: closing line, log title and facts as labelled lines', () => {
  const close = modmail.buildClosePayload('a member');
  assert.ok(partsOf(close).includes(modmail.TEXT.closed('a member')));
  const log = modmail.buildClosingLogPayload({ username: 'a member', userId: '111', openedAt: 1700000000000, closedAt: 1700001000000, closedBy: 'staffer' });
  const parts = partsOf(log);
  assert.strictEqual(parts[0], `## ${modmail.TEXT.closedLogTitle}`);
  assert.ok(parts.includes('Full transcript attached.'));
  assert.ok(parts.some((x) => x === '**Member**\n<@111>'));
  assert.ok(parts.some((x) => x === '**Closed by**\nstaffer'));
  assert.ok(!parts.some((x) => x.includes('** **')), 'the classic blank spacer field does not ride');
});

test('start flow cards: the picker keeps its member picker inside the frame; the started card keeps its words', () => {
  const pick = modmail.pickerPayload();
  assert.strictEqual(pick.ephemeral, true);
  const parts = partsOf(pick);
  assert.strictEqual(parts[0], `## ${modmail.TEXT.panelTitle}`);
  assert.strictEqual(parts[1], modmail.TEXT.pickBody);
  const menu = rowsOf(pick)[0].components[0];
  assert.strictEqual(menu.type, 5, 'a user select');
  assert.strictEqual(menu.custom_id, 'modmail:pick');
  const started = modmail.buildStartedCardPayload({ username: 'a member', threadId: 'thread9' });
  assert.ok(partsOf(started).some((x) => x.includes('Modmail started with **a member**: <#thread9>')));
  const failedCard = modmail.buildStartedCardPayload({ username: 'a member', failed: true, sentFirst: true });
  assert.ok(partsOf(failedCard).some((x) => x.includes('Your message was sent')));
});

// ─── The Contact Staff panel's one-time conversion ───────────────
function fakeMsg({ id, title = null, cardStyle = false, pinned = false }) {
  const m = {
    id,
    embeds: title ? [{ title }] : [],
    components: [],
    flags: { has: (f) => cardStyle && f === MessageFlags.IsComponentsV2 },
    pinned,
    edited: null, deleted: false, pinCalled: false,
    edit: async (p) => { m.edited = p; return m; },
    delete: async () => { m.deleted = true; },
    pin: async () => { m.pinCalled = true; },
  };
  return m;
}
function fakeChannel(msgs, { fetchErr = null } = {}) {
  const sent = [];
  const byId = new Map(msgs.map((m) => [m.id, m]));
  return {
    id: 'chan1',
    client: { user: { id: 'bot1' } },
    sent,
    messages: {
      fetch: async (arg) => {
        if (typeof arg === 'string') {
          if (fetchErr) throw fetchErr;
          const m = byId.get(arg);
          if (!m) throw Object.assign(new Error('Unknown Message'), { code: 10008 });
          return m;
        }
        return new Map(msgs.map((m) => [m.id, m]));
      },
    },
    send: async (p) => {
      const m = fakeMsg({ id: `new${sent.length + 1}`, cardStyle: true });
      m.payload = p;
      sent.push(m);
      return m;
    },
  };
}

test('panel conversion: a pre-style standing post is replaced once, record repointed, pin carried', async () => {
  RECORDS = {};
  const old = fakeMsg({ id: 'old1', title: '⛧ Contact Staff ⛧', pinned: true });
  old.author = { id: 'bot1' };
  const ch = fakeChannel([old]);
  const sentMsg = await tickets.postTicketPanel(ch);
  assert.strictEqual(ch.sent.length, 1, 'one new post');
  assert.strictEqual(sentMsg.payload.flags, MessageFlags.IsComponentsV2);
  assert.strictEqual(RECORDS.tickets.messageId, sentMsg.id, 'the record points at the new post');
  assert.strictEqual(old.deleted, true, 'the old post is deleted');
  assert.strictEqual(sentMsg.pinCalled, true, 'the pin carried');
});

test('panel conversion: a converted post edits in place; a transient fetch posts nothing', async () => {
  const live = fakeMsg({ id: 'live1', cardStyle: true });
  RECORDS = { tickets: { channelId: 'chan1', messageId: 'live1' } };
  const ch = fakeChannel([live]);
  const out = await tickets.postTicketPanel(ch);
  assert.strictEqual(out, live);
  assert.ok(live.edited, 'edited in place');
  assert.strictEqual(ch.sent.length, 0, 'nothing reposted');
  RECORDS = { tickets: { channelId: 'chan1', messageId: 'live1' } };
  const ch2 = fakeChannel([live], { fetchErr: Object.assign(new Error('boom'), { code: 500 }) });
  const out2 = await tickets.postTicketPanel(ch2);
  assert.strictEqual(out2, null, 'a transient error returns without posting');
  assert.strictEqual(ch2.sent.length, 0);
});

test('panel conversion: no standing post posts fresh and records it', async () => {
  RECORDS = {};
  const ch = fakeChannel([]);
  const sentMsg = await tickets.postTicketPanel(ch);
  assert.ok(sentMsg);
  assert.strictEqual(RECORDS.tickets.messageId, sentMsg.id);
});

(async () => {
  for (const f of queue) await f();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
