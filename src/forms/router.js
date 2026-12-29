// The forms steps' one door (Dec 28, 2026): every button, select,
// and modal the three shared steps emit routes through here, and
// the door is the test account's alone. The canary check
// (conversations.isTestAccount) runs before any dispatch, and each
// step's handlers check it again, so a forwarded component id
// gains anyone else nothing: the answer is the not-open line and
// no state moves.
//
// DORMANT: no live form, button, or command wires into the steps.
// This router exists so the deployed steps can be walked end to
// end on the test account through the bot's real routing
// (src/buttons.js for buttons, src/index.js for selects and
// modals) and for no other reason, until a surface is converted
// onto a step at the owner's word.
const namePicker = require('./name-picker');
const numberStepper = require('./number-stepper');
const savedNames = require('./saved-names');

// The test-account door, read lazily the way staff-link.js reads
// it (the conversations engine owns the one read of the canary ID).
let isTestAccountDoor = null;
function isTestAccount(userId) {
  if (!isTestAccountDoor) {
    try { isTestAccountDoor = require('../conversations/conversations').isTestAccount; } catch { isTestAccountDoor = () => false; }
  }
  return isTestAccountDoor(userId);
}

const REFUSAL = 'That step is not open yet.';

async function refuse(interaction) {
  await interaction.reply({ content: REFUSAL, ephemeral: true }).catch(() => {});
}

// Buttons: fstep:np:add:<sid>, fstep:ns:<action>:<sid>,
// fstep:sn:<action>:<sid>.
async function handleFormsButton(interaction) {
  if (!isTestAccount(interaction.user.id)) return refuse(interaction);
  const step = interaction.customId.split(':')[1];
  if (step === 'np') return namePicker.handleNamePickerButton(interaction);
  if (step === 'ns') return numberStepper.handleStepperButton(interaction);
  if (step === 'sn') return savedNames.handleSavedNamesButton(interaction);
  return undefined;
}

// String selects: fstep:np:pick:<sid>, fstep:sn:pick:<sid>.
async function handleFormsSelect(interaction) {
  if (!isTestAccount(interaction.user.id)) return refuse(interaction);
  const step = interaction.customId.split(':')[1];
  if (step === 'np') return namePicker.handleNamePickerSelect(interaction);
  if (step === 'sn') return savedNames.handleSavedNamesSelect(interaction);
  return undefined;
}

// Modals: fstepnp:add:<sid> (Name Picker), fstepsn:add:<sid>
// (Saved Names). The modal router in src/index.js splits on the
// first segment, so the step name rides in it.
async function handleFormsModal(interaction) {
  if (!isTestAccount(interaction.user.id)) return refuse(interaction);
  if (interaction.customId.startsWith('fstepnp:')) return namePicker.handleNamePickerModal(interaction);
  if (interaction.customId.startsWith('fstepsn:')) return savedNames.handleSavedNamesModal(interaction);
  return undefined;
}

module.exports = {
  handleFormsButton,
  handleFormsSelect,
  handleFormsModal,
  isTestAccount,
};
