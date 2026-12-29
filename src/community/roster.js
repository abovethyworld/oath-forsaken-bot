// Event roster: button-based signup for clan events.
// Event announcements carry a "Join Roster" button.
// Members click to join/leave; the roster updates live on the message.
// Data persists in data/rosters.json so it survives restarts.
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} = require('discord.js');
const crypto = require('node:crypto');
const store = require('../store');
const { ZAMORAK_RED, clampDesc, isStaff } = require('../utils');
const layouts = require('../layouts');

// Roster roles members can sign up for (OSRS group content)
const ROSTER_ROLES = ['Tank', 'DPS', 'Learner'];

function rosterEmbed(eventName, roster) {
  const total = Object.keys(roster).length;
  const lines = ROSTER_ROLES.map((role) => {
    const members = Object.entries(roster)
      .filter(([, r]) => r === role)
      .map(([uid]) => `<@${uid}>`);
    return `**${role}** (${members.length}): ${members.join(', ') || 'none'}`;
  });
  const unassigned = Object.entries(roster)
    .filter(([, r]) => !r)
    .map(([uid]) => `<@${uid}>`);
  if (unassigned.length) {
    lines.push(`**Unassigned** (${unassigned.length}): ${unassigned.join(', ')}`);
  }
  return new EmbedBuilder()
    .setTitle(`⛧ ${eventName} - Roster`)
    .setDescription(clampDesc(lines.join('\n') + `\n\n*${total} signed up - click to join, pick your role*`))
    .setColor(ZAMORAK_RED);
}

function rosterButtons(rosterId) {
  const row = new ActionRowBuilder();
  row.addComponents(
    new ButtonBuilder()
      .setCustomId(`roster:join:${rosterId}`)
      .setLabel('Join')
      .setStyle(ButtonStyle.Success)
      .setEmoji('✅')
  );
  for (const role of ROSTER_ROLES) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`roster:role:${rosterId}:${role.toLowerCase()}`)
        .setLabel(role)
        .setStyle(ButtonStyle.Secondary)
    );
  }
  row.addComponents(
    new ButtonBuilder()
      .setCustomId(`roster:leave:${rosterId}`)
      .setLabel('Leave')
      .setStyle(ButtonStyle.Danger)
      .setEmoji('❌')
  );
  return [row];
}

const HOUSE_RED = 0xA31621; // the card-style frame red (Surface 1)

// The roster post in Discord's new card style (Surface 14): one
// house-red container carrying the Components V2 flag, no embeds,
// and never a content field beside the flag. rosterEmbed stays the
// words' single source; the payload carries its title as the
// heading and its description as the text under it, word for word,
// then a divider, then the buttons inside the frame. embeds: [] is
// load-bearing on the tap update: an edit that omits it keeps the
// message's old embeds, and Discord rejects embeds beside the V2
// flag — so a classic roster post takes the new style on its first
// tap after this deploy, edited in place.
function rosterPayload(eventName, roster, rosterId) {
  const j = rosterEmbed(eventName, roster).toJSON();
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addTextDisplayComponents(new TextDisplayBuilder()
    .setContent([`## ${j.title}`, j.description].join('\n\n')));
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(...rosterButtons(rosterId));
  const payload = {
    flags: MessageFlags.IsComponentsV2,
    embeds: [],
    components: [container],
    allowedMentions: { parse: [] },
  };
  // The layout store ("Event Roster Post"). [Count] is the signed-up
  // total (the footer line's number); each role line carries its own
  // count ([Tank count], [DPS count], [Learner count],
  // [Unassigned count]). The per-role lines reuse one
  // [Member mentions], which cannot hold each role's own list, so
  // [Member mentions] is not filled. The post is edited on every
  // tap, so the style is pinned.
  const roleCount = (role) => Object.values(roster).filter((r) => r === role).length;
  return layouts.applyLayout('Event Roster Post', payload, {
    slots: {
      Event: String(eventName),
      Count: Object.keys(roster).length,
      'Tank count': roleCount('Tank'),
      'DPS count': roleCount('DPS'),
      'Learner count': roleCount('Learner'),
      'Unassigned count': Object.values(roster).filter((r) => !r).length,
      'Roster ID': String(rosterId),
    },
    editsInPlace: true,
  });
}

async function postRoster(channel, eventName, eventId) {
  const rosterId = eventId || crypto.randomBytes(8).toString('hex');
  const roster = {};
  store.saveRoster(rosterId, { eventName, roster, channelId: channel.id, messageId: null, createdAt: Date.now() });
  const msg = await channel.send(rosterPayload(eventName, roster, rosterId));
  const data = store.getRoster(rosterId);
  data.messageId = msg.id;
  store.saveRoster(rosterId, data);
  return msg;
}

async function handleRosterButton(interaction) {
  // customId: roster:<action>:<rosterId>[:<role>]
  const parts = interaction.customId.split(':');
  const action = parts[1];
  const rosterId = parts[2];
  const role = parts[3];

  const data = store.getRoster(rosterId);
  if (!data) {
    await interaction.reply({ content: 'This roster has expired.', ephemeral: true });
    return;
  }

  const userId = interaction.user.id;
  if (action === 'join') {
    if (!data.roster[userId]) {
      data.roster[userId] = null;
      store.saveRoster(rosterId, data);
    }
  } else if (action === 'leave') {
    delete data.roster[userId];
    store.saveRoster(rosterId, data);
  } else if (action === 'role' && role) {
    const roleName = ROSTER_ROLES.find((r) => r.toLowerCase() === role);
    if (!roleName) {
      await interaction.reply({ content: 'That is not a valid choice.', ephemeral: true });
      return;
    }
    if (!data.roster.hasOwnProperty(userId)) {
      data.roster[userId] = roleName;
    } else {
      data.roster[userId] = data.roster[userId] === roleName ? null : roleName;
    }
    store.saveRoster(rosterId, data);
  }

  await interaction.update(rosterPayload(data.eventName, data.roster, rosterId));
}

async function rosterCommand(interaction) {
  if (!isStaff(interaction)) {
    await interaction.reply({ content: 'Staff only.', ephemeral: true });
    return;
  }
  const eventName = interaction.options.getString('event');
  // Embed title limit is 256 chars — "⛧ {name} — Roster" prefix takes ~12
  if (eventName.length > 200) {
    await interaction.reply({ content: 'Keep the event name under 200 characters.', ephemeral: true });
    return;
  }
  const channel = interaction.channel;
  await interaction.deferReply({ ephemeral: true });
  await postRoster(channel, eventName);
  await interaction.editReply(`Roster posted for **${eventName}**.`);
}

// No slash commands: /roster was removed in the Dec 14, 2026
// restructure (owner order); the clan roster now lives as the
// Roster view on the /leaderboard card. rosterCommand, postRoster
// and the Join/Leave buttons stay for rosters already posted.
const commands = [];

module.exports = { commands, handleRosterButton, postRoster, rosterPayload, rosterEmbed, rosterButtons };
