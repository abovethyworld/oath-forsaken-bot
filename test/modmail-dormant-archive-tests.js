// ARCHIVE - NOT WIRED, NOT RUN (Dec 27, 2026). The test cases
// that exercised the legacy modmail lane's dormant start copies
// (handleModmailSelect / handleModmailModal in
// src/conversations/modmail.js), boxed with the copies they
// covered when the copies moved to src/modmail-archive.js on
// this branch - the owner's rule: archive, never delete.
//
// What the cases pinned, and why they cannot run against what
// stands live: the flow they drove (pick -> first-message form
// -> open, with the first message relayed before the open and
// mirrored into the thread) is gone. The live start door is the
// conversation engine's: the pick answers with a confirm card
// and the confirm opens the thread with nothing sent
// (conversations.handleStartSelect / handleStartConfirm), and
// its coverage stands in test/conversations-tests.js on main.
// The cases below are copied verbatim from the three files
// named in each section head, with the helpers they used; like
// the code they covered, they are a reference record, not a
// runnable suite - their worlds and harnesses stayed with the
// live files on main.
//
// The behaviours that DO stand live keep their coverage on
// main: the panel Start button and the picker payload
// (test/modmail-picker-tests.js, kept cases), the started
// card's standing shapes (same file), the close outcomes and
// the relay classes (test/modmail-repair-tests.js and
// test/modmail-session2-tests.js, kept cases).

// ═══ From test/modmail-picker-tests.js (main) ═══════════════

  // ─── Picker select ────────────────────────────────────────────────
  await check('Picker select (staff): modal for the picked member, message field only', async () => {
    const rec = recorder();
    await handleModmailSelect({
      customId: 'modmail:pick',
      values: ['200000000000000001'],
      user: STAFF_USER,
      member: staffMember(true),
      ...rec,
    });
    assert.strictEqual(rec.calls.showModal.length, 1);
    const modal = rec.calls.showModal[0];
    assert.strictEqual(modal.data.custom_id, 'modmail:start:200000000000000001');
    assert.strictEqual(modal.data.title, TEXT.modalTitle);
    const inputs = modal.toJSON().components.map((row) => row.component);
    assert.strictEqual(inputs.length, 1);
    assert.strictEqual(inputs[0].custom_id, 'message');
    assert.strictEqual(inputs[0].required, false);
    assert.strictEqual(rec.calls.reply.length, 0);
  });

  await check('Picker select (non-staff): staff-only pop-up, no modal', async () => {
    const rec = recorder();
    await handleModmailSelect({
      customId: 'modmail:pick',
      values: ['200000000000000001'],
      user: { id: '100000000000000009', username: 'regular' },
      member: staffMember(false),
      ...rec,
    });
    assert.strictEqual(rec.calls.showModal.length, 0);
    assert.strictEqual(rec.calls.reply[0].content, TEXT.staffOnly);
  });

  await check('Picker select with no value: silent no-op', async () => {
    const rec = recorder();
    await handleModmailSelect({
      customId: 'modmail:pick',
      values: [],
      user: STAFF_USER,
      member: staffMember(true),
      ...rec,
    });
    assert.strictEqual(rec.calls.showModal.length, 0);
    assert.strictEqual(rec.calls.reply.length, 0);
  });

  // ─── First-message modal submit ───────────────────────────────────
  await check('Modal submit with a first message: DM relayed, thread opened, card confirmation', async () => {
    const target = targetUser('200000000000000011', 'pickedperson');
    const world = makeWorld([target]);
    const rec = recorder();
    await handleModmailModal({
      customId: 'modmail:start:200000000000000011',
      user: STAFF_USER,
      member: staffMember(true),
      guild: world.guild,
      client: world.client,
      fields: { getTextInputValue: (id) => (id === 'message' ? 'Hello from staff' : '') },
      ...rec,
    });
    // The user got exactly one DM, the anonymous staff embed
    // carrying the typed words.
    assert.strictEqual(target.sent.length, 1);
    assert.strictEqual(partsOf(target.sent[0])[1], 'Hello from staff');
    assert.strictEqual(partsOf(target.sent[0])[0], `**${TEXT.dmAuthor}**`);
    // The thread opened: header first, then the staff mirror.
    assert.strictEqual(world.parent.created.length, 1);
    assert.strictEqual(world.thread.sent.length, 2);
    assert.strictEqual(partsOf(world.thread.sent[1])[0], '**staffer**');
    // Confirmation is an ephemeral card naming the thread.
    assert.strictEqual(rec.calls.deferReply[0].ephemeral, true);
    assert.strictEqual(rec.calls.editReply.length, 1);
    const card = partsOf(rec.calls.editReply[0]).join('\n');
    assert.ok(card.includes('**pickedperson**'));
    assert.ok(card.includes('<#thread1>'));
  });

  await check('Modal submit with no first message: thread opens, nothing sent to the user', async () => {
    const target = targetUser('200000000000000012', 'quietperson');
    const world = makeWorld([target]);
    const rec = recorder();
    await handleModmailModal({
      customId: 'modmail:start:200000000000000012',
      user: STAFF_USER,
      member: staffMember(true),
      guild: world.guild,
      client: world.client,
      fields: { getTextInputValue: () => '' },
      ...rec,
    });
    assert.strictEqual(target.sent.length, 0);
    assert.strictEqual(world.parent.created.length, 1);
    assert.strictEqual(world.thread.sent.length, 1); // header only
    assert.strictEqual(rec.calls.editReply.length, 1);
  });

  await check('Modal submit for a member who already left: bad-user pop-up, nothing opened', async () => {
    const world = makeWorld([]);
    const rec = recorder();
    await handleModmailModal({
      customId: 'modmail:start:200000000000000099',
      user: STAFF_USER,
      member: staffMember(true),
      guild: world.guild,
      client: world.client,
      fields: { getTextInputValue: () => 'hi' },
      ...rec,
    });
    assert.strictEqual(rec.calls.reply.length, 1);
    assert.strictEqual(rec.calls.reply[0].content, TEXT.badUser);
    assert.strictEqual(rec.calls.reply[0].ephemeral, true);
    assert.strictEqual(rec.calls.deferReply.length, 0);
    assert.strictEqual(world.parent.created.length, 0);
  });

  await check('Modal submit when the DM fails: failure pop-up, no thread opened', async () => {
    const target = targetUser('200000000000000013', 'closeddms');
    const world = makeWorld([target], { dmFails: true });
    const rec = recorder();
    await handleModmailModal({
      customId: 'modmail:start:200000000000000013',
      user: STAFF_USER,
      member: staffMember(true),
      guild: world.guild,
      client: world.client,
      fields: { getTextInputValue: () => 'Hello?' },
      ...rec,
    });
    assert.strictEqual(rec.calls.editReply.length, 1);
    assert.strictEqual(rec.calls.editReply[0].content, TEXT.dmFailed);
    assert.strictEqual(world.parent.created.length, 0);
  });

  await check('Modal submit (non-staff): staff-only pop-up, nothing opened', async () => {
    const target = targetUser('200000000000000014', 'someone');
    const world = makeWorld([target]);
    const rec = recorder();
    await handleModmailModal({
      customId: 'modmail:start:200000000000000014',
      user: { id: '100000000000000009', username: 'regular' },
      member: staffMember(false),
      guild: world.guild,
      client: world.client,
      fields: { getTextInputValue: () => 'hi' },
      ...rec,
    });
    assert.strictEqual(rec.calls.reply[0].content, TEXT.staffOnly);
    assert.strictEqual(world.parent.created.length, 0);
    assert.strictEqual(target.sent.length, 0);
  });

// ═══ From test/modmail-repair-tests.js (main) ═══════════════

// The startModal helper the boxed cases drive:
function startModal(world, userId, firstMessage) {
  const calls = { reply: [], deferReply: [], editReply: [] };
  return {
    calls,
    customId: `modmail:start:${userId}`,
    user: { id: '100000000000000001', username: 'staffer', displayAvatarURL: () => null },
    member: staffMember(),
    guild: world.guild,
    client: world.client,
    fields: { getTextInputValue: () => firstMessage },
    reply: async (p) => { calls.reply.push(p); },
    deferReply: async (p) => { calls.deferReply.push(p); },
    editReply: async (p) => { calls.editReply.push(p); },
  };
}

test('(d3) a staff-started open that fails alerts Bot Health and says the first message went out', async () => {
  const target = makeUser('300000000000000206', 'repair-d3');
  await withFile(STATE_FILE, freshState(), async () => {
    await withFile(LOG_FILE, {}, async () => {
      const world = makeWorld({ targets: [target], threadKnobs: { createThrows: true } });
      await modmail.handleModmailModal(startModal(world, target.id, 'hello from staff'));
      const a = alerts.find((x) => keyIs(x, 'modmail-open-failed'));
      assert.ok(a, 'the staff-path open-failed alert posted');
      assert.ok(a.text.includes(target.id), 'the alert names the member');
      assert.ok(a.text.includes('WAS delivered'), 'the alert says the first message reached the member');
    });
  });
});

// ─── (e) class 10, no duplicate on a staff retry ─────────────────
test('(e) a staff retry after a failed first open makes one conversation and never re-sends the message', async () => {
  const target = makeUser('300000000000000208', 'repair-e');
  await withFile(STATE_FILE, freshState(), async () => {
    await withFile(LOG_FILE, {}, async () => {
      const world = makeWorld({ targets: [target], threadKnobs: { createThrows: true } });
      const first = startModal(world, target.id, 'the one message');
      await modmail.handleModmailModal(first);
      assert.strictEqual(target.sent.length, 1, 'the first message reached the member once');
      assert.ok(partsOf(first.calls.editReply[0]).join('\n').includes('Your message was sent'), 'the card says it was sent');
      // The staffer picks them again (the card's instruction), with no
      // first message this time; the thread now opens.
      world.knobs.createThrows = false;
      const retry = startModal(world, target.id, '');
      await modmail.handleModmailModal(retry);
      // And presses Start once more for good measure.
      await modmail.handleModmailModal(startModal(world, target.id, ''));
      assert.strictEqual(target.sent.length, 1, 'the member still has exactly one message');
      const okCreates = world.threads.size;
      assert.strictEqual(okCreates, 1, 'exactly one thread exists');
      const convs = Object.entries(readState().conversations).filter(([id]) => id === target.id);
      assert.strictEqual(convs.length, 1, 'one conversation record');
      assert.strictEqual(convs[0][1].threadId, 'thread1', 'the record points at the one thread');
      assert.ok(partsOf(retry.calls.editReply[0]).join('\n').includes('Modmail started'), 'the retry card confirms the start');
      assert.strictEqual(logLinesFor(target.id).filter((l) => l.from === 'staff').length, 1, 'the transcript holds the message once');
    });
  });
});

// ─── Code fix: the started card notes a failed mirror ────────────
let cardUserSeq = 220;
async function startWith(threadKnobs, firstMessage, username) {
  cardUserSeq += 1;
  const target = makeUser(`300000000000000${cardUserSeq}`, username);
  let card = null;
  let world = null;
  await withFile(STATE_FILE, freshState(), async () => {
    await withFile(LOG_FILE, {}, async () => {
      world = makeWorld({ targets: [target], threadKnobs });
      const modal = startModal(world, target.id, firstMessage);
      await modmail.handleModmailModal(modal);
      card = partsOf(modal.calls.editReply[0])[1];
    });
  });
  return { card, world, target };
}

test('(card) mirror fails, plain line posts: the card says the message is there as a plain line', async () => {
  const { card, world } = await startWith({ sendThrows: (p) => !!p.components && !isHeader(p) }, 'opening words', 'repair-c1');
  assert.ok(card.startsWith('Modmail started with **repair-c1**: <#thread1>'), 'the start line is unchanged');
  assert.ok(card.includes('its card could not be posted in the thread. It is there as a plain line instead.'), 'the mirror-failed note is on the card');
  assert.ok(world.threads.get('thread1').sent.some((p) => typeof p.content === 'string' && p.content.includes('opening words')), 'the plain line is in the thread');
});

test('(card) mirror and plain line both fail: the card says it is not in the thread', async () => {
  const { card } = await startWith({ sendThrows: (p) => !isHeader(p) && (!!p.components || String(p.content || '').includes('opening words')) }, 'opening words', 'repair-c2');
  assert.ok(card.includes('it could not be posted in the thread. It is not in the thread.'), 'the missing note is on the card');
});

test('(card) mirror works: the card is exactly the plain start line', async () => {
  const { card, world } = await startWith({}, 'opening words', 'repair-c3');
  assert.strictEqual(card, 'Modmail started with **repair-c3**: <#thread1>', 'no note when the mirror worked');
  assert.deepStrictEqual(relayDescs(world.threads.get('thread1')), ['opening words'], 'the mirror embed is in the thread');
  const none = await startWith({}, '', 'repair-c4');
  assert.strictEqual(none.card, 'Modmail started with **repair-c4**: <#thread1>', 'no note with no first message');
});

// ═══ From test/modmail-session2-tests.js (main) ═════════════

// ─── Classes 9+10: staff start - mirror fallback, open-failure card ─
function modalInteraction(world, rec, userId, firstMessage) {
  return {
    customId: `modmail:start:${userId}`,
    user: { id: '100000000000000001', username: 'staffer', displayAvatarURL: () => null },
    member: staffMember(),
    guild: world.guild,
    client: world.client,
    fields: { getTextInputValue: () => firstMessage },
    ...rec,
  };
}
function recorder() {
  const calls = { reply: [], deferReply: [], editReply: [], showModal: [] };
  return {
    calls,
    reply: async (p) => { calls.reply.push(p); },
    deferReply: async (p) => { calls.deferReply.push(p); },
    editReply: async (p) => { calls.editReply.push(p); },
    showModal: async (p) => { calls.showModal.push(p); },
  };
}

test('class 10: staff start with a delivered first message and a failed open - the card says the message was sent', async () => {
  const target = makeUser('200000000000000111', 'member11');
  await withFile(STATE_FILE, { panelMessageId: null, conversations: {} }, async () => {
    await withFile(LOG_FILE, {}, async () => {
      const world = makeWorld({ targets: [target], createThrows: true });
      const rec = recorder();
      await modmail.handleModmailModal(modalInteraction(world, rec, target.id, 'first words for you'));
      assert.strictEqual(target.sent.length, 1, 'the first message reached the member');
      const card = partsOf(rec.calls.editReply[0]).join('\n');
      assert.ok(card.includes('Your message was sent'), 'the card says the message was sent');
      assert.ok(card.includes('could not be opened'), 'the card says the thread failed');
    })();
  })();
});

test('class 10b: staff start with no first message and a failed open - the plain failed card', async () => {
  const target = makeUser('200000000000000112', 'member12');
  await withFile(STATE_FILE, { panelMessageId: null, conversations: {} }, async () => {
    await withFile(LOG_FILE, {}, async () => {
      const world = makeWorld({ targets: [target], createThrows: true });
      const rec = recorder();
      await modmail.handleModmailModal(modalInteraction(world, rec, target.id, ''));
      const card = partsOf(rec.calls.editReply[0]).join('\n');
      assert.ok(card.includes('Could not open the modmail thread'), 'the plain failed text');
      assert.ok(!card.includes('Your message was sent'), 'nothing claims a send that never happened');
    })();
  })();
});

test('class 9: staff start mirror failure posts the first message as a plain line', async () => {
  const target = makeUser('200000000000000113', 'member13');
  await withFile(STATE_FILE, { panelMessageId: null, conversations: {} }, async () => {
    await withFile(LOG_FILE, {}, async () => {
      // Embed posts into the thread fail (header included); plain
      // content posts succeed.
      const world = makeWorld({ targets: [target], threadKnobs: { sendThrows: (p) => !!p.components } });
      const rec = recorder();
      await modmail.handleModmailModal(modalInteraction(world, rec, target.id, 'opening words here'));
      assert.ok(world.thread.sent.some((p) => typeof p.content === 'string' && p.content.includes('opening words here')), 'the first message is in the thread as a plain line');
      const card = partsOf(rec.calls.editReply[0]).join('\n');
      assert.ok(card.includes('Modmail started'), 'the card still confirms the start');
    })();
  })();
});
