// Tests for the modal Label migration (Dec 25, 2026): every form
// now builds on the current pattern - each text input rides in a
// Label component (type 18) that carries the label, and the input
// itself carries no label of its own. The helper moves the label
// word for word, and two real form builders (the application form
// and the bounty contract form) serialize to the new shape with
// every field, label, and word unchanged.
// Run with: node test/modal-label-tests.js
const assert = require('node:assert');
const { TextInputBuilder, TextInputStyle } = require('discord.js');
const { labelForTextInput } = require('../src/utils');
const config = require('../src/config');
const recruit = require('../src/applications/recruit');
const ownerControls = require('../src/staff/owner-controls');

let passed = 0;
function ok(name) { passed += 1; console.log(`ok ${passed} - ${name}`); }

function labelParts(modalJson) {
  return modalJson.components.map((c) => {
    assert.strictEqual(c.type, 18, 'every modal component is a Label (type 18)');
    assert.strictEqual(c.component.type, 4, 'the Label wraps a text input (type 4)');
    assert.strictEqual(c.component.label, undefined, 'the input carries no label of its own');
    return { label: c.label, id: c.component.custom_id };
  });
}

{
  const input = new TextInputBuilder()
    .setCustomId('field1')
    .setLabel('Your name')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(12)
    .setPlaceholder('Zezima')
    .setValue('preset');
  const j = labelForTextInput(input).toJSON();
  assert.strictEqual(j.type, 18);
  assert.strictEqual(j.label, 'Your name');
  assert.strictEqual(j.component.custom_id, 'field1');
  assert.strictEqual(j.component.placeholder, 'Zezima');
  assert.strictEqual(j.component.value, 'preset');
  assert.strictEqual(j.component.required, true);
  assert.strictEqual(j.component.max_length, 12);
  assert.strictEqual(j.component.label, undefined);
  ok('the helper moves the label onto the Label and keeps every other field');
}

{
  const modal = recruit.buildFormModal('iron', null).toJSON();
  const parts = labelParts(modal);
  assert.ok(parts.length >= 2, 'the application form carries its questions');
  const questions = config.recruit.types.iron.questions;
  assert.deepStrictEqual(parts.map((p) => p.label), questions.map((q) => q.label), 'application labels, word for word, in order');
  assert.deepStrictEqual(parts.map((p) => p.id), questions.map((q) => q.id), 'application field ids unchanged');
  ok('the application form serializes to Labels with its labels unchanged');
}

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

console.log(`\nmodal-label-tests: ${passed} groups passed`);
