// ARCHIVE - NOT WIRED, NOT LOADED (Dec 19, 2026, modmail pass
// session 2, class 17; owner rule: archive, never delete - the
// same treatment src/teams.js got on Dec 15, 2026).
//
// What is here, copied verbatim from src/modmail.js as it stood at
// 5512d03, and why it was archived:
// - modmailCommand: the /modmail slash handler. Its command list
//   has been empty since the Dec 14, 2026 restructure (the panel
//   picker is the only start door), so no live route could reach
//   it - but it was a second copy of the start flow carrying the
//   same defects as the live one, and the tests exercised the
//   unfixed twin. The live flow is handleModmailModal in
//   src/modmail.js; the picker tests now cover that flow only.
// - resolveStartTarget / candidateLines / loadLinks /
//   membersByIdOf: the name/RSN text resolver for a type-a-name
//   door that no longer exists. No live caller remained (tests
//   only). Kept in case a text-only surface ever needs it again.
//
// This file is a reference copy: it references helpers that live
// in src/modmail.js (relayToUser, openConversation, logLine,
// buildStaffThreadEmbed, buildStartedCard, canUse, TEXT) and is
// not runnable standalone. Nothing requires it.

// ---- Slash command (archived) ---------------------------------------------
// /modmail <user> [message]: the staff-side start the owner pictured.
// Creates (or reuses) the user's thread under the Modmail channel; when a
// first message is given it is relayed to the user word for word,
// otherwise the thread just opens and staff type in it.
async function modmailCommand(interaction) {
  if (!canUse(interaction)) {
    await interaction.reply({ content: TEXT.staffOnly, ephemeral: true });
    return;
  }
  const target = interaction.options.getUser('user');
  const firstMessage = interaction.options.getString('message');
  let member = null;
  try { member = await interaction.guild.members.fetch(target.id); } catch { member = null; }
  if (!member) {
    await interaction.reply({ content: TEXT.badUser, ephemeral: true });
    return;
  }
  await interaction.deferReply({ ephemeral: true });
  if (firstMessage) {
    try {
      await relayToUser(interaction.client, target.id, firstMessage, { guild: interaction.guild });
    } catch {
      await interaction.editReply({ content: TEXT.dmFailed });
      return;
    }
  }
  const { thread } = await openConversation(interaction.client, target, 'staff');
  if (firstMessage) {
    logLine(target.id, 'staff', firstMessage);
    if (thread) {
      await thread.send({
        embeds: [buildStaffThreadEmbed({
          staffName: interaction.user.username,
          staffAvatar: interaction.user.displayAvatarURL(),
          text: firstMessage,
        })],
        allowedMentions: { parse: [] },
      }).catch(() => {});
    }
  }
  await interaction.editReply({
    embeds: [buildStartedCard({
      username: target.username,
      threadId: thread ? thread.id : null,
      failed: !thread,
    })],
  });
}

// ---- Internal member resolution (archived) ----------------------------------
// The shipped start doors are Discord's own pickers (the panel's
// user select menu, the command's user option) - nobody types a
// name. This resolver survives for any future surface that can only
// offer text: it is the notes system's resolveMemberQuery over the
// same inputs (the RSN Lookup matcher across Discord names +
// linked RSNs, a direct name pass for unlinked members, and a
// pasted Discord ID taken as-is). Returns the notes shape:
// { status: 'id'|'one'|'many'|'none', userId?, candidates }.
const LINKS_FILE = path.join(__dirname, '..', 'data', 'rsn-links.json');

function loadLinks() {
  const d = loadJsonSafe(LINKS_FILE, () => ({}));
  return d && typeof d === 'object' ? d : {};
}

// The membersById shape findMatches/resolveMemberQuery read, built
// from the guild member cache (same shape as the notes system's).
function membersByIdOf(guild) {
  const out = {};
  const cache = guild && guild.members && guild.members.cache;
  if (cache && typeof cache.forEach === 'function') {
    cache.forEach((m) => {
      out[m.id] = { username: m.user ? m.user.username : '', displayName: m.displayName || '' };
    });
  }
  return out;
}

function resolveStartTarget(guild, query, injected = {}) {
  const links = injected.links !== undefined ? injected.links : loadLinks();
  const membersById = injected.membersById !== undefined ? injected.membersById : membersByIdOf(guild);
  return resolveMemberQuery(query, links, membersById);
}

// Candidate lines for the fallback's ambiguous answer (display
// name, active RSN when linked, and the ID to paste for an exact
// retry) - same rendering as the notes system's candidate list.
function candidateLines(candidates) {
  return (candidates || []).slice(0, 5).map((c) => {
    const rsn = c.activeRsn ? ` (RSN: ${c.activeRsn})` : '';
    return `• ${c.displayName || c.userId}${rsn} — \`${c.userId}\``;
  }).join('\n');
}

// The resolver's wording lived in modmail's TEXT table while it
// was wired; kept with the code it belonged to:
//   noMatch: (query) => `No member matches "${query}". Try their Discord name, a linked RSN, or paste their Discord ID.`,
//   ambiguous: (lines) => `That name matches more than one member. Run it again with the exact name, or paste their Discord ID:\n${lines}`,


// ═══ Boxed Dec 27, 2026: the legacy lane's dormant start copies ═══
// Copied verbatim from src/conversations/modmail.js as it stood
// at 77d9f926 on main, when the settled-panels fold (the same
// pass) took the module's own header copies out and the owner's
// 'Fix it' ruling sent these copies to the box.
//
// What is here and why it was archived:
// - handleModmailSelect / handleModmailModal: this module's own
//   picker answer and first-message form handler. The pick has
//   answered through the conversation engine's start door since
//   Dec 26, 2026 (index.js sends modmail:pick and every modmail
//   modal submit to conversations.handleStartSelect /
//   handleStartModal, and the live door shows a confirm card,
//   never a form), so no live route could reach these copies -
//   but the tests still exercised them, which let the suite
//   claim coverage for a start flow nobody can open. Their
//   cases were boxed with them in
//   test/modmail-dormant-archive-tests.js on this branch.
//   The live start flow is the engine's confirm door; its
//   coverage stands in test/conversations-tests.js on main.
//
// This section is a reference copy: it references helpers that
// live in src/conversations/modmail.js (canUse, relayToUser,
// openConversation, logLine, buildStaffThreadPayload,
// buildStartedCardPayload, alertHealth, TEXT) and is not
// runnable standalone. Nothing requires it.

// DORMANT (Dec 26, 2026): this module's own picker answer and the
// modal handler below it are the legacy lane's copies and no live
// route reaches them - index.js sends the modmail:pick select and
// every modmail modal submit to the conversation engine's start
// door (handleStartSelect / handleStartModal in conversations.js),
// and that door no longer shows a form at all. Kept in place under
// the house rule: archive, never delete.
//
// The picker pop-up's answer: the member is already chosen, so the
// only typing left is the optional first message - a modal holding
// just that one field, the picked ID riding in its customId.
async function handleModmailSelect(interaction) {
  if (!canUse(interaction)) {
    await interaction.reply({ content: TEXT.staffOnly, ephemeral: true });
    return;
  }
  const targetId = interaction.values && interaction.values[0];
  if (!targetId) return;
  const msgInput = new TextInputBuilder()
    .setCustomId('message')
    .setLabel(TEXT.messageLabel)
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(false)
    .setMaxLength(1900);
  const modal = new ModalBuilder()
    .setCustomId(`modmail:start:${targetId}`)
    .setTitle(TEXT.modalTitle)
    .addLabelComponents(labelForTextInput(msgInput));
  await interaction.showModal(modal);
}

async function handleModmailModal(interaction) {
  if (!canUse(interaction)) {
    await interaction.reply({ content: TEXT.staffOnly, ephemeral: true });
    return;
  }
  const userId = interaction.customId.split(':')[2];
  const firstMessage = interaction.fields.getTextInputValue('message');
  if (!userId) {
    console.error(`${TAG} start modal submit carried no target id`);
    await interaction.reply({ content: 'Something went wrong. Try again.', ephemeral: true });
    return;
  }
  let member = null;
  try { member = await interaction.guild.members.fetch(userId); } catch { member = null; }
  if (!member) {
    await interaction.reply({ content: TEXT.badUser, ephemeral: true });
    return;
  }
  await interaction.deferReply({ ephemeral: true });
  // The first message is optional: with none, the thread just opens
  // and staff type in it - nothing is sent to the user yet.
  const hasFirstMessage = !!(firstMessage && firstMessage.trim());
  if (hasFirstMessage) {
    try {
      await relayToUser(interaction.client, userId, firstMessage, { guild: interaction.guild });
    } catch {
      await interaction.editReply({ content: TEXT.dmFailed });
      return;
    }
  }
  const { thread, openFailed } = await openConversation(interaction.client, member.user, 'staff');
  if (openFailed) {
    // The staff path gets the same Bot-Health alert the DM path
    // has had since B-5 (Dec 19, 2026, modmail pass session 2,
    // class 10) - and the card below says whether the first
    // message already reached the member, so nobody retries
    // blind and sends it twice.
    await alertHealth(interaction.client, `modmail-open-failed:${userId}`, `Modmail: a staff-started thread could not be opened for user ${userId}. ${hasFirstMessage ? 'The first message WAS delivered to the member.' : 'Nothing was sent to the member.'}`).catch(() => {});
  }
  let mirror = null;
  if (hasFirstMessage) {
    logLine(userId, 'staff', firstMessage);
    if (thread) {
      await thread.send({
        ...buildStaffThreadPayload({
          staffName: interaction.user.username,
          staffAvatar: interaction.user.displayAvatarURL(),
          text: firstMessage,
        }),
        allowedMentions: { parse: [] },
      }).catch(async (err) => {
        // The mirror of the first message failed silently before
        // (class 9): the member was DMed and the card claimed
        // success, but the thread opened without the message.
        // Post the words as a plain line so the thread holds them.
        // The card below carries a note saying so (repair pass).
        console.error(`${TAG} first-message mirror failed for ${userId}:`, err.message);
        mirror = 'fallback';
        await thread.send({
          content: `**${interaction.user.username}:** ${firstMessage}`,
          allowedMentions: { parse: [] },
        }).catch((e) => {
          mirror = 'missing';
          console.error(`${TAG} first-message mirror fallback failed for ${userId}:`, e.message);
        });
      });
    }
  }
  await interaction.editReply({
    ...buildStartedCardPayload({
      username: member.user.username,
      threadId: thread ? thread.id : null,
      failed: !thread,
      sentFirst: hasFirstMessage,
      mirror,
    }),
  });
}
