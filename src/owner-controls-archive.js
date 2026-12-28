// ARCHIVE - NOT WIRED, NOT LOADED (Dec 28, 2026; owner rule:
// archive, never delete).
//
// What is here, copied verbatim from src/staff/owner-controls.js
// as it stood on main at 8e7bc01c, and why it was archived:
// - buildBountyModal / handleOwnerControlsModal: the Owner
//   Controls bounty form (octl:bounty), the typed modal that
//   collected the old /bounty post inputs (contract, days,
//   proof type, proof target, proof amount) and ran
//   bounty.postBountyContract on submit. It opened from the
//   Owner Controls Bounty button from Dec 11, 2026 (the button
//   sat on Staff Controls for a day before that) until
//   Dec 28, 2026, when the owner ruled the typed form out
//   ("I hate forms. Unless they are truly needed.") and posting
//   contracts moved to the Bounty Controls panel
//   (src/staff/bounty-controls.js on main): pickers for the
//   contract, the proof type and the proof target, steppers for
//   the days and the amount, and an add-a-target step that
//   writes a new target into the pool itself. The Owner
//   Controls Bounty button is a link to that panel now, so no
//   live route reaches this form.
// - The three TEXT lines the submit answered with
//   (bountyBadDays / bountyBadAmount / bountyBadProofType) and
//   the PROOF_TYPES list ride with it.
//
// This file is a reference copy: it references helpers that
// live in src/staff/owner-controls.js (ModalBuilder,
// TextInputBuilder, TextInputStyle, labelForTextInput,
// isOwner) and in src/community/bounty.js
// (postBountyContract), and is not runnable standalone.
// Nothing requires it. The one touch from the verbatim copy:
// the submit's three TEXT.bountyBad* reads point at
// ARCHIVED_TEXT above, where those lines are housed.

// ---- The wording the submit answered with (from TEXT, housed ----------------
// ---- in one object so this file still parses) -------------------------------

const ARCHIVED_TEXT = {
  bountyBadDays: 'Days must be a whole number from 1 to 90, or left blank. Nothing was posted.',
  bountyBadAmount: 'Proof amount must be a whole number of 1 or more, or left blank. Nothing was posted.',
  bountyBadProofType: (v) => `Proof type "${v}" is not one of: drop, kc, xp, clog. Nothing was posted.`,
};

// ---- The form builder (verbatim) -------------------------------------------

function buildBountyModal() {
  const input = (id, label, required, maxLength, placeholder) => {
    const b = new TextInputBuilder()
      .setCustomId(id)
      .setLabel(label)
      .setStyle(TextInputStyle.Short)
      .setRequired(required)
      .setMaxLength(maxLength);
    if (placeholder) b.setPlaceholder(placeholder);
    return labelForTextInput(b);
  };
  return new ModalBuilder()
    .setCustomId('octl:bounty')
    .setTitle('Post bounty contract')
    .addLabelComponents(
      input('contract', 'Contract', true, 100, 'Pool contract name, or next:PvM / next:Skilling'),
      input('days', 'Days override (optional)', false, 3),
      input('proof_type', 'Proof type (optional): drop, kc, xp, clog', false, 10),
      input('proof_target', 'Proof target (optional)', false, 100),
      input('proof_amount', 'Proof amount (optional)', false, 10),
    );
}

// ---- Bounty modal submit ------------------------------------------------------
// The modal carries the old /bounty post inputs as plain text; parse
// and validate them here (a bad value is an ephemeral error naming
// the problem, nothing posts), then run the same posting logic the
// slash command ran - bounty.postBountyContract. Owner-gated exactly
// like the panel's buttons.
const PROOF_TYPES = ['drop', 'kc', 'xp', 'clog'];
async function handleOwnerControlsModal(interaction) {
  if (interaction.customId !== 'octl:bounty') return;
  if (!isOwner(interaction)) {
    await interaction.reply({ content: TEXT.ownerOnly, ephemeral: true });
    return;
  }
  const get = (id) => interaction.fields.getTextInputValue(id).trim();
  const query = get('contract');
  const daysRaw = get('days');
  const proofTypeRaw = get('proof_type');
  const proofTarget = get('proof_target') || null;
  const amountRaw = get('proof_amount');

  let daysOverride = null;
  if (daysRaw) {
    if (!/^\d+$/.test(daysRaw) || Number(daysRaw) < 1 || Number(daysRaw) > 90) {
      await interaction.reply({ content: ARCHIVED_TEXT.bountyBadDays, ephemeral: true });
      return;
    }
    daysOverride = Number(daysRaw);
  }
  let proofType = null;
  if (proofTypeRaw) {
    const v = proofTypeRaw.toLowerCase();
    if (!PROOF_TYPES.includes(v)) {
      await interaction.reply({ content: ARCHIVED_TEXT.bountyBadProofType(proofTypeRaw), ephemeral: true });
      return;
    }
    proofType = v;
  }
  let proofAmount = null;
  if (amountRaw) {
    if (!/^\d+$/.test(amountRaw) || Number(amountRaw) < 1) {
      await interaction.reply({ content: ARCHIVED_TEXT.bountyBadAmount, ephemeral: true });
      return;
    }
    proofAmount = Number(amountRaw);
  }

  const { postBountyContract } = require('../community/bounty');
  await postBountyContract(interaction, { query, daysOverride, proofType, proofTarget, proofAmount });
}
