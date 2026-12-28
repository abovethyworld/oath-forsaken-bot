// Staff-only channel wipe panel. The panel lives in
// #bot-commands-staff (staff only) but always wipes the public
// #bot-commands test channel, wherever the panel is posted.
// The panel button asks for an ephemeral confirmation first;
// confirming bulk-deletes the target channel's messages except
// pinned ones. Discord refuses bulk deletes for messages older
// than 14 days, so those are counted and left.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { isStaff, DAY_MS } = require('../utils');
const layouts = require('../layouts');

// Public #bot-commands: the channel this panel wipes.
const TARGET_CHANNEL_ID = require('../config').botIds?.wipeChannelId;

const FOURTEEN_DAYS = 14 * DAY_MS;
const wiping = new Set();

// The ephemeral confirm, through the layout store ("Wipe —
// Confirm"). Cancel and Confirm update this same message with plain
// content, so the stored layout must keep the classic style.
function confirmPayload() {
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('wipe:confirm')
      .setLabel('Yes, Wipe It')
      .setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId('wipe:cancel')
      .setLabel('Cancel')
      .setStyle(ButtonStyle.Secondary),
  );
  const payload = {
    content: `Wipe <#${TARGET_CHANNEL_ID}>? Every message in it goes `
      + 'except pinned ones. Messages older than 14 days cannot be '
      + 'bulk deleted and stay.',
    ephemeral: true,
    components: [row],
  };
  return layouts.applyLayout('Wipe — Confirm', payload, {
    editsInPlace: true,
    slots: TARGET_CHANNEL_ID ? { 'Channel ID': String(TARGET_CHANNEL_ID) } : {},
  });
}

async function handleWipeButton(interaction) {
  const parts = interaction.customId.split(':');
  const action = parts[1];

  if (action === 'ask') {
    if (!isStaff(interaction)) {
      return interaction.reply({ content: 'Staff only.', ephemeral: true });
    }
    return interaction.reply(confirmPayload());
  }

  if (action === 'cancel') {
    return interaction.update({ content: 'Wipe cancelled.', components: [] });
  }

  if (action === 'confirm') {
    if (!isStaff(interaction)) {
      return interaction.reply({ content: 'Staff only.', ephemeral: true });
    }
    const channel = await interaction.client.channels
      .fetch(TARGET_CHANNEL_ID).catch(() => null);
    if (!channel) {
      return interaction.update({
        content: 'Wipe channel not found. It is not set up.', components: [],
      });
    }
    if (wiping.has(channel.id)) {
      return interaction.update({
        content: 'A wipe is already running here.', components: [],
      });
    }
    wiping.add(channel.id);
    await interaction.update({ content: 'Wiping...', components: [] });
    let deleted = 0;
    let skippedOld = 0;
    try {
      const pinned = await channel.messages.fetchPinned().catch(() => null);
      const pinnedIds = new Set(pinned ? [...pinned.keys()] : []);
      let before;
      for (let i = 0; i < 50; i++) {
        const batch = await channel.messages.fetch(
          { limit: 100, ...(before ? { before } : {}) });
        if (!batch.size) break;
        before = batch.last().id;
        const now = Date.now();
        const keep = (m) => !pinnedIds.has(m.id);
        const deletable = batch.filter(
          (m) => keep(m) && now - m.createdTimestamp < FOURTEEN_DAYS);
        skippedOld += batch.filter(
          (m) => keep(m) && now - m.createdTimestamp >= FOURTEEN_DAYS).size;
        if (deletable.size === 1) {
          await deletable.first().delete().catch(() => {});
          deleted += 1;
        } else if (deletable.size > 1) {
          const gone = await channel.bulkDelete(deletable, true)
            .catch(() => null);
          deleted += gone ? gone.size : 0;
        }
        if (batch.size < 100) break;
      }
    } finally {
      wiping.delete(channel.id);
    }
    return interaction.followUp({
      content: `Wiped ${deleted} message${deleted === 1 ? '' : 's'} `
        + `from <#${channel.id}>.`
        + (skippedOld
          ? ` ${skippedOld} older than 14 days were left `
            + '(Discord will not bulk delete those).'
          : ''),
      ephemeral: true,
    });
  }
}

module.exports = { handleWipeButton, confirmPayload };
