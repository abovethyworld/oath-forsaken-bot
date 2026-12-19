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
