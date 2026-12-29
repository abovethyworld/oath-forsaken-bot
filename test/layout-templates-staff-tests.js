// Tests for the staff, leaver, community and competition surfaces
// wired into the layout store (src/layouts/): with no stored layout
// each builder hands back its own payload untouched; with the pack's
// template stored, the surface posts the template with its slots
// filled by the builder's live values, or falls back to the built-in
// payload where the store's checks refuse it. The templates are
// inline copies from the Menu Forge templates pack (v3), which lives
// outside the repo.
// Run with: node test/layout-templates-staff-tests.js
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PACK = {
  "Member 360": {
    "name": "Member 360 (template)",
    "payload": {
      "flags": 32768,
      "components": [
        {
          "type": 17,
          "accent_color": 10688033,
          "components": [
            {
              "type": 12,
              "items": [
                {
                  "media": {
                    "url": "attachment://member-360.png"
                  },
                  "description": "Member 360: [Member name]"
                }
              ]
            },
            {
              "type": 14,
              "spacing": 1,
              "divider": true
            },
            {
              "type": 1,
              "components": [
                {
                  "type": 2,
                  "style": 2,
                  "label": "View Notes",
                  "custom_id": "m360:notes:[User ID]"
                },
                {
                  "type": 2,
                  "style": 1,
                  "label": "Start Modmail",
                  "custom_id": "m360:mm:[User ID]"
                }
              ]
            }
          ]
        }
      ],
      "allowed_mentions": {
        "parse": []
      }
    }
  },
  "Standing Watch Entry": {
    "name": "Standing Watch Entry (template)",
    "payload": {
      "flags": 32768,
      "components": [
        {
          "type": 17,
          "accent_color": 10688033,
          "components": [
            {
              "type": 10,
              "content": "## ⛧ Standing watch ⛧\n<@[User ID]> — standing roles changed by hand, and the record does not match.\nRoles say: **[Standing]** · Record says: **[Record standing]**\nChanged by: <@[Changed by ID]>\nRecord as [Standing] updates the record to match the roles. Dismiss leaves both as they are."
            },
            {
              "type": 14,
              "spacing": 1,
              "divider": true
            },
            {
              "type": 1,
              "components": [
                {
                  "type": 2,
                  "style": 4,
                  "label": "Record [Member name] as [Standing]",
                  "custom_id": "swatch:record:[User ID]"
                },
                {
                  "type": 2,
                  "style": 2,
                  "label": "Dismiss",
                  "custom_id": "swatch:dismiss:[User ID]"
                }
              ]
            }
          ]
        }
      ],
      "allowed_mentions": {
        "parse": []
      }
    }
  },
  "Bounty — Board Post": {
    "name": "Bounty — Board Post (template)",
    "payload": {
      "flags": 32768,
      "embeds": [],
      "components": [
        {
          "type": 17,
          "accent_color": 11158049,
          "components": [
            {
              "type": 10,
              "content": "<@&[Role ID]>"
            },
            {
              "type": 10,
              "content": "━━━━━━ ⧧ ━━━━━━\n⧧ **A new contract: [Bounty target]** ⧧\n[Bounty blurb]\nReward: <@&[Reward role ID]>\n⏳ Closes <t:[Date]:R>"
            },
            {
              "type": 12,
              "items": [
                {
                  "media": {
                    "url": "attachment://bounty-poster.png"
                  },
                  "description": "[Picture]"
                }
              ]
            },
            {
              "type": 14
            },
            {
              "type": 1,
              "components": [
                {
                  "type": 2,
                  "custom_id": "bounty:claim:[Bounty ID]",
                  "label": "Submit Proof",
                  "style": 4,
                  "emoji": {
                    "id": "[Emoji ID]",
                    "name": "zamoraksymbol"
                  }
                },
                {
                  "type": 2,
                  "label": "Wiki Link",
                  "style": 5,
                  "url": "[Wiki URL]",
                  "emoji": {
                    "name": "📖"
                  }
                }
              ]
            }
          ]
        }
      ],
      "allowed_mentions": {
        "roles": [
          "[Role ID]"
        ]
      }
    }
  },
  "Competition Card": {
    "name": "Competition Card (template)",
    "payload": {
      "embeds": [
        {
          "title": "⧧ Comp Week — [Competition] ⧧",
          "color": 7012366,
          "description": "**[Competition]** — <t:[Date]:F> to <t:[End date]:F>\n**Owner this week:** [Member mention]\nClaimed by [Claimed by mention] — pings for this week go to them.\n\n⬜ **Poll posted:** still missing\n✅ **Winner picked:** done\n⬜ **Wise Old Man comp created:** still missing — [Note]\n⬜ **Announcement drafted:** still missing\n\n**Needs fixing:** [Reason]\n\n## Final standings\n1. **[RSN]** — [Count]\n\nThe winner announcement draft is posted below, in this thread only, ready for the owner to post. The bot does not post it anywhere."
        }
      ],
      "components": [
        {
          "type": 1,
          "components": [
            {
              "type": 2,
              "custom_id": "compcard:claim",
              "label": "Claim This Week",
              "style": 1
            },
            {
              "type": 2,
              "custom_id": "compcard:refresh",
              "label": "Refresh",
              "style": 2
            }
          ]
        }
      ],
      "allowed_mentions": {
        "parse": []
      }
    }
  },
  "Conversation — Notes View": {
    "name": "Conversation — Notes View (template)",
    "payload": {
      "flags": 32768,
      "components": [
        {
          "type": 17,
          "accent_color": 10688033,
          "components": [
            {
              "type": 10,
              "content": "## Notes for [Member name] ([Count])\n\n**#[Note number]** — [Author] · [Date]\n[Note]"
            },
            {
              "type": 14,
              "spacing": 1,
              "divider": true
            },
            {
              "type": 1,
              "components": [
                {
                  "type": 3,
                  "custom_id": "note:open:[User ID]",
                  "placeholder": "Pick a note to open it",
                  "options": [
                    {
                      "label": "#[Note number] — [Note]",
                      "description": "[Date] · by [Author]",
                      "value": "[Note number]"
                    }
                  ]
                }
              ]
            }
          ]
        }
      ]
    }
  },
  "Wipe — Confirm": {
    "name": "Wipe — Confirm (template)",
    "payload": {
      "content": "Wipe <#[Channel ID]>? Every message in it goes except pinned ones. Messages older than 14 days cannot be bulk deleted and stay.",
      "components": [
        {
          "type": 1,
          "components": [
            {
              "type": 2,
              "style": 4,
              "label": "Yes, Wipe It",
              "custom_id": "wipe:confirm"
            },
            {
              "type": 2,
              "style": 2,
              "label": "Cancel",
              "custom_id": "wipe:cancel"
            }
          ]
        }
      ]
    }
  },
  "Suggestion Post": {
    "name": "Suggestion Post (template)",
    "payload": {
      "flags": 32768,
      "embeds": [],
      "components": [
        {
          "type": 17,
          "accent_color": 11158049,
          "components": [
            {
              "type": 10,
              "content": "## [Suggestion title]\n\n[Suggestion details]"
            },
            {
              "type": 10,
              "content": "-# Suggested by [Member name] · <t:[Date]:f>"
            }
          ]
        }
      ],
      "allowed_mentions": {
        "parse": []
      }
    }
  },
  "Restore Offer": {
    "name": "Restore Offer (template)",
    "payload": {
      "content": "Staff removed **[Member name] ([RSN])** from the clan. Taking off their clan chat rank is on the checklist.\nIf this was a mistake, press Restore within 7 days.",
      "components": [
        {
          "type": 1,
          "components": [
            {
              "type": 2,
              "style": 4,
              "label": "Restore",
              "custom_id": "cleanup:restore:[User ID]"
            }
          ]
        }
      ]
    }
  },
  "Staff Controls — Force Unlink Confirm": {
    "name": "Staff Controls — Force Unlink Confirm (template)",
    "payload": {
      "content": "Clear **[RSN]** for <@[User ID]>? This removes the link and clears the saved record claim.",
      "components": [
        {
          "type": 1,
          "components": [
            {
              "type": 2,
              "style": 4,
              "label": "Clear it",
              "custom_id": "forceunlink:confirm:[User ID]:[RSN]"
            },
            {
              "type": 2,
              "style": 2,
              "label": "Cancel",
              "custom_id": "forceunlink:cancel"
            }
          ]
        }
      ],
      "allowed_mentions": {
        "parse": []
      }
    }
  }
};

const layouts = require('../src/layouts');

let passed = 0;
let failed = 0;
const queue = [];
const test = (name, fn) => queue.push({ name, fn });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'layout-templates-staff-'));
let health = [];
function reset() {
  for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { recursive: true, force: true });
  health = [];
  layouts._setStoreDirForTest(dir);
  layouts._setHealthSinkForTest((key, text) => health.push({ key, text }));
}

// Every builder calls layouts.applyLayout through the module object;
// the spy records what the store decided for each call.
const realApply = layouts.applyLayout;
let calls = [];
layouts.applyLayout = (name, built, opts) => {
  const r = layouts.resolveLayout(name, built, opts);
  calls.push({ name, built, opts: opts || {}, source: r.source, payload: r.payload });
  return r.payload;
};
function lastCall(name) {
  const hit = calls.filter((c) => c.name === name);
  assert.ok(hit.length, `the builder called applyLayout for "${name}"`);
  return hit[hit.length - 1];
}
function store(name) {
  const r = layouts.saveLayout(name, PACK[name]);
  assert.ok(r.ok, `saved the "${name}" template: ${r.reason || ''}`);
}

const J = (x) => JSON.parse(JSON.stringify(x, (k, v) => (v && typeof v.toJSON === 'function' && !Array.isArray(v) ? v.toJSON() : v)));
const textsIn = (p) => {
  const out = [];
  const walk = (o) => {
    if (Array.isArray(o)) { o.forEach(walk); return; }
    if (!o || typeof o !== 'object') return;
    if (o.type === 10 && typeof o.content === 'string') out.push(o.content);
    Object.values(o).forEach(walk);
  };
  walk(J(p.components || []));
  return out;
};
const idsIn = (p) => {
  const out = [];
  const walk = (o) => {
    if (Array.isArray(o)) { o.forEach(walk); return; }
    if (!o || typeof o !== 'object') return;
    if (typeof o.custom_id === 'string') out.push(o.custom_id);
    Object.values(o).forEach(walk);
  };
  walk(J(p.components || []));
  return out;
};
const noMarkers = (p) => assert.ok(!/\[[A-Z][A-Za-z0-9 #'/-]{0,40}\](?!\()/.test(JSON.stringify(J({ c: p.content, e: p.embeds, k: p.components }))), 'no slot marker left standing');

// (a) empty store: the builder's own payload, untouched.
function assertBuiltIn(name, payload) {
  const c = lastCall(name);
  assert.strictEqual(c.source, 'built-in');
  assert.strictEqual(payload, c.built, 'the same object the builder made');
  assert.strictEqual(layouts.resolveLayout(name, payload).source, 'built-in');
}

// ---- fixtures ---------------------------------------------------------
const USER = '333333333333333333';
const STAFFER = '111111111111111111';
const NOW = Date.parse('2026-12-19T12:00:00Z');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

const showoff = require('../src/cards/showoff');
const realFetch = showoff.fetchCard;
const m360 = require('../src/staff/member-360');
const sw = require('../src/leavers/standing-watch');
const bounty = require('../src/community/bounty');
const card = require('../src/competitions/comp-card');
const notes = require('../src/staff/notes');
const wipe = require('../src/staff/wipe');
const sugg = require('../src/community/suggestions');
const cleanup = require('../src/leavers/leaver-cleanup');
const pluginConnect = require('../src/website/plugin-connect');
const config = require('../src/config');

function m360Data() {
  return m360.buildCardData(USER, {
    now: () => NOW,
    standingRecord: () => null,
    member: () => ({ roleIds: new Set([config.roles.friend]), joinedAt: null }),
  });
}
async function m360Card(png) {
  showoff.fetchCard = async () => png;
  try { return await m360.cardPayload(m360Data(), 'memberone'); } finally { showoff.fetchCard = realFetch; }
}

const WATCH = { userId: USER, implied: 'member', recorded: 'guest', actorId: STAFFER, name: 'memberone' };
const watchPayload = () => sw.buildPayload(sw.entryText(WATCH), sw.entryButtons(WATCH.userId, WATCH.implied, WATCH.name), sw.entrySlots(WATCH));

const BOUNTY = {
  target: 'Infernal Cape', location: 'The Inferno', threat: 'Easy', lane: 'PvM',
  winners: 1, proof: { type: 'drop', target: 'Infernal cape', amount: null },
  pet: false, blurb: null, winLine: null, days: 7,
  wiki: 'https://oldschool.runescape.wiki/w/Infernal_cape', image: null,
  active: true, winnerId: null, winnerIds: [], createdAt: 1700000000000,
  expiresAt: 1700604800000, createdBy: '111',
};

const COMP_START = Date.UTC(2026, 11, 25, 15, 0, 0);
const CAL = [{ summary: 'Raid of the Week', start: { dateTime: new Date(COMP_START).toISOString() } }];
const TUE = Date.UTC(2026, 11, 22, 14, 0, 0);
const compWeek = () => card.stageWeek(card.nextComp(CAL, TUE));

const NOTES = [
  { id: 1, text: 'First note', authorTag: 'staffer', at: Date.parse('2026-12-01T15:00:00Z') },
  { id: 2, text: 'Second note', authorTag: 'otherstaff', at: Date.parse('2026-12-10T15:00:00Z') },
];

const SUGGESTION = { title: 'More raids', details: 'Weekly ToB learner runs, please.', anon: false, displayName: 'memberone', at: NOW };

// ---- Member 360 ------------------------------------------------------
test('Member 360: empty store posts the built-in card', async () => {
  reset();
  const p = await m360Card(PNG);
  assertBuiltIn('Member 360', p);
  assert.strictEqual(p.flags, 1 << 15);
  assert.strictEqual(p.files[0].name, 'member-360.png');
});
test('Member 360: the stored template fills name and id, keeps the picture file', async () => {
  reset();
  store('Member 360');
  const p = await m360Card(PNG);
  const c = lastCall('Member 360');
  assert.strictEqual(c.source, 'stored');
  assert.strictEqual(c.opts.editsInPlace, true);
  const box = J(p.components)[0];
  assert.strictEqual(box.components[0].items[0].description, 'Member 360: memberone');
  assert.strictEqual(box.components[0].items[0].media.url, 'attachment://member-360.png');
  assert.deepStrictEqual(idsIn(p), [`m360:notes:${USER}`, `m360:mm:${USER}`]);
  assert.strictEqual(p.files[0].name, 'member-360.png');
  assert.deepStrictEqual(p.allowedMentions, { parse: [] });
  noMarkers(p);
});
test('Member 360: card service down, the template\'s picture is not attached, so the built-in text card posts', async () => {
  reset();
  store('Member 360');
  const p = await m360Card(null);
  assert.strictEqual(lastCall('Member 360').source, 'built-in');
  assert.deepStrictEqual(p.files, []);
  assert.ok(textsIn(p)[0].startsWith('## Member 360: memberone'));
  assert.strictEqual(health.length, 1);
});

// ---- Standing Watch Entry --------------------------------------------
test('Standing Watch Entry: empty store posts the built-in entry', () => {
  reset();
  const p = watchPayload();
  assertBuiltIn('Standing Watch Entry', p);
});
test('Standing Watch Entry: the stored template fills the person, standing and name; resolved forms stay built-in', () => {
  reset();
  store('Standing Watch Entry');
  const p = watchPayload();
  const c = lastCall('Standing Watch Entry');
  assert.strictEqual(c.source, 'stored');
  assert.strictEqual(c.opts.editsInPlace, true);
  assert.match(textsIn(p)[0], new RegExp(`<@${USER}> — standing roles changed by hand`));
  assert.match(textsIn(p)[0], /Roles say: \*\*Member\*\*/);
  // The record's standing and the actor are different values from
  // the roles' standing and the member: each stands in its own
  // spot ([Record standing], [Changed by ID]), not borrowed.
  assert.match(textsIn(p)[0], /Record says: \*\*Guest\*\*/);
  assert.match(textsIn(p)[0], new RegExp(`Changed by: <@${STAFFER}>`));
  const labels = J(p.components)[0].components.find((x) => x.type === 1).components.map((b) => b.label);
  assert.deepStrictEqual(labels, ['Record memberone as Member', 'Dismiss']);
  assert.deepStrictEqual(idsIn(p), [`swatch:record:${USER}`, `swatch:dismiss:${USER}`]);
  noMarkers(p);
  calls = [];
  const resolved = sw.buildPayload('⛧ Standing watch ⛧\nResolved.', null);
  assert.strictEqual(calls.length, 0, 'a resolved entry does not go through the store');
  assert.deepStrictEqual(idsIn(resolved), []);
});

// ---- Bounty — Board Post ---------------------------------------------
test('Bounty — Board Post: empty store posts the built-in board post', () => {
  reset();
  const p = bounty.boardPayload(BOUNTY, { bountyId: '222', png: PNG, rewardRoleId: '333' });
  assertBuiltIn('Bounty — Board Post', p);
  assert.deepStrictEqual(idsIn(p), ['bounty:claim:222']);
});
test('Bounty — Board Post: the stored template fills target, blurb, date, ids, emoji and wiki link', () => {
  reset();
  store('Bounty — Board Post');
  const p = bounty.boardPayload(BOUNTY, { bountyId: '222', png: PNG, rewardRoleId: '333' });
  const c = lastCall('Bounty — Board Post');
  assert.strictEqual(c.source, 'stored');
  assert.strictEqual(c.opts.editsInPlace, true);
  const texts = textsIn(p);
  assert.strictEqual(texts[0], `<@&${config.bounty.notifyRoleId}>`);
  // The reward line names the reward role, not the ping role:
  // [Role ID] is the ping line's, [Reward role ID] the reward's.
  assert.ok(texts[1].includes('Reward: <@&333>'), texts[1]);
  assert.ok(!texts[1].includes(`Reward: <@&${config.bounty.notifyRoleId}>`));
  assert.ok(texts[1].includes('**A new contract: Infernal Cape**'));
  assert.ok(texts[1].includes('The drop has to be earned after the contract posts. First hunter back with the drop takes the title.'));
  assert.ok(texts[1].includes('⏳ Closes <t:1700604800:R>'));
  const box = J(p.components)[0];
  const gallery = box.components.find((x) => x.type === 12);
  assert.strictEqual(gallery.items[0].media.url, 'attachment://bounty-poster.png');
  assert.strictEqual(gallery.items[0].description, 'Bounty: Infernal Cape');
  const row = box.components.find((x) => x.type === 1);
  assert.strictEqual(row.components[0].custom_id, 'bounty:claim:222');
  assert.strictEqual(row.components[0].emoji.id, String(config.bounty.claimEmojiId));
  assert.strictEqual(row.components[1].url, BOUNTY.wiki);
  assert.strictEqual(p.files[0].name, 'bounty-poster.png');
  assert.deepStrictEqual(p.allowedMentions, { roles: [config.bounty.notifyRoleId] }, 'the built-in mention rule');
  noMarkers(p);
});
test('Bounty — Board Post: a closed post (no buttons) stays built-in', () => {
  reset();
  store('Bounty — Board Post');
  calls = [];
  const p = bounty.boardPayload(BOUNTY, { bountyId: '222', png: null, statusText: 'Contract closed.', close: true });
  assert.strictEqual(calls.length, 0);
  assert.deepStrictEqual(idsIn(p), []);
});

// ---- Competition Card ------------------------------------------------
test('Competition Card: empty store posts the built-in classic embed', () => {
  reset();
  const p = card.cardPayload(compWeek());
  assertBuiltIn('Competition Card', p);
  assert.strictEqual(p.flags, undefined);
  assert.strictEqual(p.embeds.length, 1);
});
test('Competition Card: the stored template stays a classic embed with the live name, date and owner', () => {
  reset();
  store('Competition Card');
  const week = compWeek();
  week.ownerId = STAFFER;
  const p = card.cardPayload(week);
  const c = lastCall('Competition Card');
  assert.strictEqual(c.source, 'stored');
  assert.strictEqual(c.opts.editsInPlace, true);
  assert.strictEqual(p.flags & (1 << 15), 0, 'still classic');
  const e = p.embeds[0];
  assert.strictEqual(e.title, '⧧ Comp Week — Raid of the Week ⧧');
  const start = Math.floor(new Date(week.startISO).getTime() / 1000);
  const end = Math.floor(new Date(week.endISO).getTime() / 1000);
  assert.notStrictEqual(end, start);
  // [Date] is the start and [End date] the end: the end spot does
  // not borrow the start's value.
  assert.ok(e.description.startsWith(`**Raid of the Week** — <t:${start}:F> to <t:${end}:F>`), e.description);
  assert.ok(e.description.includes(`**Owner this week:** <@${STAFFER}>`));
  assert.deepStrictEqual(idsIn(p), ['compcard:claim', 'compcard:refresh']);
});
test('Competition Card: a claimed week names the claimer spot with the built card\'s own value', () => {
  reset();
  store('Competition Card');
  const week = compWeek();
  week.ownerId = STAFFER;
  week.claimedBy = 'memberone';
  const p = card.cardPayload(week);
  assert.strictEqual(lastCall('Competition Card').source, 'stored');
  assert.ok(p.embeds[0].description.includes(`Claimed by <@${STAFFER}> — pings for this week go to them.`), p.embeds[0].description);
});
test('Competition Card: a V2 layout is refused (the card is edited in place)', () => {
  reset();
  layouts.saveLayout('Competition Card', { name: 'Competition Card', payload: { flags: 1 << 15, components: [{ type: 17, components: [{ type: 10, content: 'x' }, { type: 1, components: [{ type: 2, style: 1, label: 'Claim', custom_id: 'compcard:claim' }, { type: 2, style: 2, label: 'Refresh', custom_id: 'compcard:refresh' }] }] }] } });
  const p = card.cardPayload(compWeek());
  assert.strictEqual(lastCall('Competition Card').source, 'built-in');
  assert.strictEqual(p.embeds.length, 1);
  assert.match(health[0].text, /changes the message style/);
});

// ---- Conversation — Notes View ---------------------------------------
test('Conversation — Notes View: empty store posts the built-in list', () => {
  reset();
  const p = notes.notesViewPayload('memberone', USER, NOTES);
  assertBuiltIn('Conversation — Notes View', p);
});
test('Conversation — Notes View: the stored template fills the person and newest note, the menu keeps its live options', () => {
  reset();
  store('Conversation — Notes View');
  const p = notes.notesViewPayload('memberone', USER, NOTES);
  const c = lastCall('Conversation — Notes View');
  assert.strictEqual(c.source, 'stored');
  const t = textsIn(p)[0];
  assert.ok(t.startsWith('## Notes for memberone (2)'));
  assert.ok(t.includes('otherstaff'));
  assert.ok(t.includes('Second note'));
  const menu = J(p.components)[0].components.find((x) => x.type === 1).components[0];
  assert.strictEqual(menu.custom_id, `note:open:${USER}`);
  assert.deepStrictEqual(menu.options.map((o) => o.value), ['2', '1'], 'the live options, newest first');
  noMarkers(p);
});
test('Conversation — Notes View: the note number is the note\'s own, not the list count', () => {
  reset();
  store('Conversation — Notes View');
  // Two notes, the newest numbered 5: the heading counts the list
  // (2) and the note line numbers the note (5) — [Note number]
  // does not borrow [Count]'s value.
  const numbered = [
    { id: 3, text: 'Older note', authorTag: 'staffer', at: Date.parse('2026-12-01T15:00:00Z') },
    { id: 5, text: 'Newest note', authorTag: 'otherstaff', at: Date.parse('2026-12-10T15:00:00Z') },
  ];
  const p = notes.notesViewPayload('memberone', USER, numbered);
  assert.strictEqual(lastCall('Conversation — Notes View').source, 'stored');
  const t = textsIn(p)[0];
  assert.ok(t.startsWith('## Notes for memberone (2)'), t);
  assert.ok(t.includes('**#5**'), t);
  assert.ok(!t.includes('**#2**'), t);
  noMarkers(p);
});

// ---- Wipe — Confirm --------------------------------------------------
test('Wipe — Confirm: empty store posts the built-in confirm', () => {
  reset();
  const p = wipe.confirmPayload();
  assertBuiltIn('Wipe — Confirm', p);
  assert.strictEqual(p.ephemeral, true);
});
test('Wipe — Confirm: the stored template fills the channel and keeps the reply private', () => {
  reset();
  store('Wipe — Confirm');
  const p = wipe.confirmPayload();
  const c = lastCall('Wipe — Confirm');
  assert.strictEqual(c.source, 'stored');
  assert.strictEqual(c.opts.editsInPlace, true);
  assert.ok(p.content.startsWith(`Wipe <#${config.botIds.wipeChannelId}>?`));
  assert.strictEqual(p.ephemeral, true);
  assert.deepStrictEqual(idsIn(p), ['wipe:confirm', 'wipe:cancel']);
  noMarkers(p);
});

// ---- Suggestion Post -------------------------------------------------
test('Suggestion Post: empty store posts the built-in post', () => {
  reset();
  const p = sugg.suggestionPayload(SUGGESTION);
  assertBuiltIn('Suggestion Post', p);
});
test('Suggestion Post: the stored template fills title, details, author and time', () => {
  reset();
  store('Suggestion Post');
  const p = sugg.suggestionPayload(SUGGESTION);
  assert.strictEqual(lastCall('Suggestion Post').source, 'stored');
  const texts = textsIn(p);
  assert.strictEqual(texts[0], '## More raids\n\nWeekly ToB learner runs, please.');
  assert.strictEqual(texts[1], `-# Suggested by memberone · <t:${Math.floor(NOW / 1000)}:f>`);
  noMarkers(p);
});
test('Suggestion Post: an anonymous post stays built-in (the template names the author)', () => {
  reset();
  store('Suggestion Post');
  calls = [];
  const p = sugg.suggestionPayload({ ...SUGGESTION, anon: true });
  assert.strictEqual(calls.length, 0);
  assert.ok(textsIn(p)[1].startsWith('-# Submitted anonymously'));
  assert.ok(!JSON.stringify(J(p.components)).includes('memberone'));
});

// ---- Restore Offer, Force Unlink Confirm -----------------------------
test('Restore Offer: the stored template fills name, RSN and id', () => {
  reset();
  const built = cleanup.removalOfferPayload('memberone', ['Main Guy'], USER);
  assertBuiltIn('Restore Offer', built);
  store('Restore Offer');
  const p = cleanup.removalOfferPayload('memberone', ['Main Guy'], USER);
  assert.strictEqual(lastCall('Restore Offer').source, 'stored');
  assert.ok(p.content.startsWith('Staff removed **memberone (Main Guy)** from the clan.'));
  assert.deepStrictEqual(idsIn(p), [`cleanup:restore:${USER}`]);
});
test('Force Unlink Confirm: stored for a plain name; a name whose button id percent-encodes falls back', () => {
  reset();
  assertBuiltIn('Staff Controls — Force Unlink Confirm', pluginConnect.forceUnlinkConfirmPayload(USER, 'MainGuy'));
  store('Staff Controls — Force Unlink Confirm');
  const p = pluginConnect.forceUnlinkConfirmPayload(USER, 'MainGuy');
  assert.strictEqual(lastCall('Staff Controls — Force Unlink Confirm').source, 'stored');
  assert.deepStrictEqual(idsIn(p), [`forceunlink:confirm:${USER}:MainGuy`, 'forceunlink:cancel']);
  assert.strictEqual(p.ephemeral, true);
  const q = pluginConnect.forceUnlinkConfirmPayload(USER, 'Main Guy');
  assert.strictEqual(lastCall('Staff Controls — Force Unlink Confirm').source, 'built-in');
  assert.deepStrictEqual(idsIn(q), [`forceunlink:confirm:${USER}:Main%20Guy`, 'forceunlink:cancel']);
});

(async () => {
  for (const { name, fn } of queue) {
    try {
      await fn();
      passed += 1;
      console.log(`ok ${passed + failed} - ${name}`);
    } catch (err) {
      failed += 1;
      console.log(`not ok ${passed + failed} - ${name}: ${err.message}`);
    }
  }
  layouts.applyLayout = realApply;
  layouts._setStoreDirForTest(null);
  layouts._setHealthSinkForTest(null);
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`Results: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
