// ARCHIVE - NOT WIRED, NOT RUN (Dec 28, 2026). The test cases
// that exercised the Owner Controls bounty modal
// (buildBountyModal / handleOwnerControlsModal, the octl:bounty
// typed form), boxed with the code they covered when the form
// moved to src/owner-controls-archive.js on this branch - the
// owner's rule: archive, never delete.
//
// What the cases pinned, and why they cannot run against what
// stands live: the form they drove (five typed fields parsed
// and validated on submit, a bad value answering with its error
// line and nothing posting) is gone. Posting contracts stands
// on the Bounty Controls panel now (pickers and steppers, the
// one typed field in its add-a-target step), and its coverage
// stands in test/bounty-controls-tests.js on main. The cases
// below are copied verbatim from the two files named in each
// section head, with the helpers they used named there; like
// the code they covered, they are a reference record, not a
// runnable suite - their harnesses stayed with the live files
// on main.
//
// The behaviours that DO stand live keep their coverage on
// main: the Bounty button as a link to the Bounty Controls
// panel and the modal's absence (test/owner-controls-tests.js),
// the panel's pickers, confirm card and close leg
// (test/bounty-controls-tests.js), and the add-a-target form's
// Label shape (test/modal-label-tests.js).

// ═══ From test/owner-controls-tests.js (main) ═══════════════

// Bounty: post a contract (the old /bounty flow; on Owner Controls
// since Dec 11, 2026 - it sat on Staff Controls for a day) -------------
const modalIx = (roleIds, values) => ixOf('octl:bounty', roleIds, {
  fields: { getTextInputValue: (id) => values[id] || '' },
});
test('owner tap on Bounty opens the modal; nothing posts yet', async () => {
  reset(); bountyPostArgs.length = 0;
  const ix = owner('octl:bounty');
  await routeButton(ix);
  assert.strictEqual(ix.log.modals.length, 1);
  assert.strictEqual(ix.log.modals[0].toJSON().custom_id, 'octl:bounty');
  assert.strictEqual(bountyPostArgs.length, 0);
});
test('a staff tap on Bounty is refused with Owner only., no modal', async () => {
  reset();
  const ix = staff('octl:bounty');
  await routeButton(ix);
  assert.deepStrictEqual(ix.log.replies, [{ content: 'Owner only.', ephemeral: true }]);
  assert.strictEqual(ix.log.modals.length, 0);
});
test('an Administrator without the owner role is refused on Bounty, no modal', async () => {
  reset();
  const ix = ixOf('octl:bounty', [NOBODY], { admin: true });
  await routeButton(ix);
  assert.deepStrictEqual(ix.log.replies, [{ content: 'Owner only.', ephemeral: true }]);
  assert.strictEqual(ix.log.modals.length, 0);
});
test('bounty modal submit runs postBountyContract with the parsed inputs', async () => {
  bountyPostArgs.length = 0;
  const ix = modalIx([OWNER], { contract: 'next:PvM', days: '7', proof_type: 'KC', proof_target: 'Zulrah', proof_amount: '25' });
  await ownerControls.handleOwnerControlsModal(ix);
  assert.deepStrictEqual(bountyPostArgs, [{ query: 'next:PvM', daysOverride: 7, proofType: 'kc', proofTarget: 'Zulrah', proofAmount: 25 }]);
});
test('bounty modal submit with a bad days value errors and posts nothing', async () => {
  bountyPostArgs.length = 0;
  const ix = modalIx([OWNER], { contract: 'next:PvM', days: 'soon' });
  await ownerControls.handleOwnerControlsModal(ix);
  assert.deepStrictEqual(ix.log.replies, [{ content: ownerControls.TEXT.bountyBadDays, ephemeral: true }]);
  assert.strictEqual(bountyPostArgs.length, 0);
});
test('bounty modal submit with a bad proof type errors and posts nothing', async () => {
  bountyPostArgs.length = 0;
  const ix = modalIx([OWNER], { contract: 'next:PvM', proof_type: 'luck' });
  await ownerControls.handleOwnerControlsModal(ix);
  assert.strictEqual(ix.log.replies.length, 1);
  assert.ok(ix.log.replies[0].content.includes('not one of'));
  assert.strictEqual(bountyPostArgs.length, 0);
});
test('a staff bounty modal submit is refused Owner only. and posts nothing', async () => {
  bountyPostArgs.length = 0;
  const ix = modalIx([STAFF_ONLY], { contract: 'next:PvM' });
  await ownerControls.handleOwnerControlsModal(ix);
  assert.deepStrictEqual(ix.log.replies, [{ content: 'Owner only.', ephemeral: true }]);
  assert.strictEqual(bountyPostArgs.length, 0);
});
test('Staff Controls no longer carries the bounty posting door', () => {

// ═══ From test/modal-label-tests.js (main) ══════════════════

{
  const modal = ownerControls.buildBountyModal().toJSON();
  const parts = labelParts(modal);
  assert.deepStrictEqual(parts.map((p) => p.label), [
    'Contract',
    'Days override (optional)',
    'Proof type (optional): drop, kc, xp, clog',
    'Proof target (optional)',
    'Proof amount (optional)',
  ]);
  assert.deepStrictEqual(parts.map((p) => p.id), ['contract', 'days', 'proof_type', 'proof_target', 'proof_amount']);
  ok('the bounty contract form serializes to Labels with its labels unchanged');
}
