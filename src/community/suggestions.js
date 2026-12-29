// Suggestions panel: button -> modal -> public post with vote reactions.
// Each suggestion gets ✅/❌ votes and an auto-created discussion thread.
// The panel also offers anonymous submissions (footer shows "Submitted
// anonymously" instead of the author's name).
const {
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  MessageFlags,
  escapeMarkdown,
} = require('discord.js');
const config = require('../config');
const { ZAMORAK_RED, isStaff, deleteThreadNotification, labelForTextInput } = require('../utils');
const layouts = require('../layouts');
const COOLDOWN_MS = 5 * 60 * 1000;
const cooldowns = new Map();

function suggestionsChannelId() {
  return config.channels && config.channels.suggestions;
}

// The real Mod-Log channel, for the anonymous-suggestion author
// record. Its own config key on purpose: config.channels.modLog
// points at Mod-And-Notes (the known trap - notes.js reads it
// deliberately, note posts belong there) and must never be used
// here. Same precedent as config.pluginConnect.logChannelId.
// (Dec 16, 2026: the author record posted into the notes channel
// until the key split - the second half of the staff-log reroute.)
function anonLogChannelId() {
  return (config.suggestions && config.suggestions.logChannelId) || null;
}

function isOnCooldown(userId) {
  if (cooldowns.size >= 1000) {
    const nowMs = Date.now();
    for (const [k, at] of cooldowns) {
      if (nowMs - at > COOLDOWN_MS) cooldowns.delete(k);
    }
  }
  return Date.now() - (cooldowns.get(`suggest:${userId}`) || 0) < COOLDOWN_MS;
}

async function handleSuggestButton(interaction) {
  // customId: 'suggest:open', 'suggest:open:anon', 'suggest:open:events'
  // or 'suggest:open:events:anon'
  const eventsAnon = interaction.customId === 'suggest:open:events:anon';
  const anon = interaction.customId === 'suggest:open:anon' || eventsAnon;
  const events = interaction.customId === 'suggest:open:events' || eventsAnon;

  // Anonymous posting is limited to the same audience as the bump panel's
  // public button: staff, or holders of the configured member/Friend roles.
  if (anon) {
    const roleIds = [config.roles.member, config.roles.friend].filter(Boolean);
    const hasRole = Boolean(interaction.member && interaction.member.roles
      && interaction.member.roles.cache.some((r) => roleIds.includes(r.id)));
    if (!isStaff(interaction) && !hasRole) {
      await interaction
        .reply({ content: 'Anonymous suggestions are members and Friends of the Clan only. You can still post one with your name on it.', ephemeral: true })
        .catch(() => {});
      return;
    }
  }

  // Check the cooldown here, before the modal opens. A reply to the button
  // press renders reliably on mobile; a reply to the modal submit often
  // does not. The cooldown is set at modal submit, before any await.
  if (isOnCooldown(interaction.user.id)) {
    await interaction
      .reply({ content: 'Slow down. One suggestion every 5 minutes.', ephemeral: true })
      .catch(() => {});
    return;
  }

  const modal = new ModalBuilder()
    .setCustomId(eventsAnon ? 'suggest:modal:events:anon' : events ? 'suggest:modal:events' : anon ? 'suggest:modal:anon' : 'suggest:modal')
    .setTitle(eventsAnon ? 'Suggest an event (anonymous)' : events ? 'Suggest an event' : anon ? 'Suggest an idea (anonymous)' : 'Suggest an idea');
  const titleInput = new TextInputBuilder()
    .setCustomId('suggest:title')
    .setLabel('Title')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(100);
  const detailsInput = new TextInputBuilder()
    .setCustomId('suggest:details')
    .setLabel('Details')
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(true)
    .setMaxLength(1000);
  if (events) {
    titleInput.setPlaceholder('e.g. Wintertodt mass');
    detailsInput.setPlaceholder('What is it, when should we run it, anything else?');
  }
  modal.addLabelComponents(
    labelForTextInput(titleInput),
    labelForTextInput(detailsInput)
  );
  await interaction.showModal(modal);
}

async function handleSuggestModal(interaction) {
  // customId: 'suggest:modal', 'suggest:modal:anon', 'suggest:modal:events'
  // or 'suggest:modal:events:anon' (index.js only routes 'suggest' modals here).
  const eventsAnon = interaction.customId === 'suggest:modal:events:anon';
  const anon = interaction.customId === 'suggest:modal:anon' || eventsAnon;
  const events = interaction.customId === 'suggest:modal:events' || eventsAnon;

  const title = interaction.fields.getTextInputValue('suggest:title').trim();
  const details = interaction.fields.getTextInputValue('suggest:details').trim();
  if (!title || !details) {
    await interaction
      .reply({ content: 'Title and details cannot be blank.', ephemeral: true })
      .catch(() => {});
    return;
  }

  // Recheck the cooldown here: the check at the button can be bypassed by
  // opening several modals before the first one is submitted.
  if (isOnCooldown(interaction.user.id)) {
    await interaction
      .reply({ content: 'You suggested something recently. Try again in a few minutes.', ephemeral: true })
      .catch(() => {});
    return;
  }

  // Claim the cooldown before the first await so parallel modals cannot all pass.
  // Released again below if nothing was posted.
  const cooldownKey = `suggest:${interaction.user.id}`;
  const prevCooldown = cooldowns.get(cooldownKey);
  cooldowns.set(cooldownKey, Date.now());
  const releaseCooldown = () => {
    if (prevCooldown === undefined) cooldowns.delete(cooldownKey);
    else cooldowns.set(cooldownKey, prevCooldown);
  };

  const channelId = events ? config.channels && config.channels.eventsChat : suggestionsChannelId();
  if (!channelId) {
    await interaction
      .reply({ content: 'Suggestions are not set up yet. Tell staff.', ephemeral: true })
      .catch(() => {});
    releaseCooldown();
    return;
  }
  const channel = await interaction.client.channels.fetch(channelId).catch(() => null);
  if (!channel) {
    await interaction
      .reply({ content: 'Could not find the suggestions channel. Tell staff.', ephemeral: true })
      .catch(() => {});
    releaseCooldown();
    return;
  }

  let msg;
  try {
    msg = await channel.send(suggestionPayload({
      title, details, anon, displayName: interaction.user.displayName, at: Date.now(),
    }));
  } catch (err) {
    console.error('Suggest post failed:', err.message);
    await interaction
      .reply({ content: 'Could not post that. Tell staff.', ephemeral: true })
      .catch(() => {});
    releaseCooldown();
    return;
  }

  await msg.react('✅').catch((err) => console.warn('Suggest react failed:', err.message));
  await msg.react('❌').catch((err) => console.warn('Suggest react failed:', err.message));

  // Discussion thread per suggestion
  const thread = await msg
    .startThread({
      name: `💬 ${title}`.slice(0, 100),
      autoArchiveDuration: 4320,
      reason: 'Suggestion discussion',
    })
    .catch((err) => {
      console.warn('Suggest thread failed:', err.message);
      return null;
    });
  if (thread) {
    // A thread started from a message has no deletable notification
    // (the starter IS the suggestion post); the helper's type check
    // makes this a safe no-op there.
    await deleteThreadNotification(msg.channel, thread);
    await thread
      .send('Discuss this suggestion here. Vote with ✅ or ❌ on the post above.')
      .catch((err) => console.warn('Suggest thread message failed:', err.message));
  }

  if (anon) {
    // Staff record of who posted. The public post stays anonymous.
    const logId = anonLogChannelId();
    const logChannel = logId ? await interaction.client.channels.fetch(logId).catch(() => null) : null;
    if (logChannel) {
      await logChannel
        .send({
          content: `Anonymous suggestion posted in <#${channel.id}> by <@${interaction.user.id}>`,
          allowedMentions: { parse: [] },
        })
        .catch((err) => console.warn('Suggest anon mod-log failed:', err.message));
    } else {
      console.warn(`Suggest anon mod-log channel not found; author was ${interaction.user.id} in ${channel.id}`);
    }
  }

  await interaction
    .reply({ content: 'Posted. Members can vote with reactions.', ephemeral: true })
    .catch(() => {});
}

const HOUSE_RED = 0xA31621; // the card-style frame red (Surface 1)

// The panels and the suggestion post in Discord's new card style
// (Surface 14): one house-red container carrying the Components V2
// flag, no embeds, and never a content field beside the flag. The
// embed builders below stay the words' single source; each payload
// carries the embed's title as the heading and its description as
// the text under it, word for word, then a divider, then the
// buttons inside the frame.
function panelPayload(embed, buttonsRow) {
  const j = embed.toJSON();
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addTextDisplayComponents(new TextDisplayBuilder()
    .setContent([`## ${j.title}`, j.description].join('\n\n')));
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(buttonsRow);
  return {
    flags: MessageFlags.IsComponentsV2,
    embeds: [],
    components: [container],
    allowedMentions: { parse: [] },
  };
}

function suggestPanelEmbed() {
  return new EmbedBuilder()
    .setColor(ZAMORAK_RED)
    .setTitle('⛧ Suggestions ⛧')
    .setDescription(
      'Got an idea for the clan? Events, channels, bots, anything.\n\nThe clan votes on it.'
    );
}

function suggestPanelPayload() {
  return panelPayload(suggestPanelEmbed(), new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('suggest:open')
      .setLabel('Submit Suggestion')
      .setStyle(ButtonStyle.Danger)
      .setEmoji('💡'),
    new ButtonBuilder()
      .setCustomId('suggest:open:anon')
      .setLabel('Submit Anonymously')
      .setStyle(ButtonStyle.Secondary)
      .setEmoji('🕵️')
  ));
}

function eventSuggestPanelEmbed() {
  const E = (config.suggestions && config.suggestions.emojiIds) || {};
  return new EmbedBuilder()
    .setColor(ZAMORAK_RED)
    .setTitle('⛧ Event Suggestions ⛧')
    .setDescription(
      `<:bluepartyhat:${E.bluepartyhat}> What events do you want to see us run?\n\n<:fishing:${E.fishing}> Skilling or <:tokjad:${E.tokjad}> PvM. If you'd show up to it, we want it in here.\n\nHit the button, put your idea up, and vote ✅ or ❌ on the ones you'd come to.`
    );
}

// The layout store ("Event Suggestions Panel"). The template names
// each emoji on its own; the ids are the config's, the same ones the
// built panel's words carry.
function eventSuggestPanelPayload() {
  const E = (config.suggestions && config.suggestions.emojiIds) || {};
  const slots = {};
  if (E.bluepartyhat) slots['Blue party hat emoji ID'] = String(E.bluepartyhat);
  if (E.fishing) slots['Fishing emoji ID'] = String(E.fishing);
  if (E.tokjad) slots['Tok Jad emoji ID'] = String(E.tokjad);
  return layouts.applyLayout('Event Suggestions Panel', builtEventSuggestPanelPayload(), { slots });
}

function builtEventSuggestPanelPayload() {
  return panelPayload(eventSuggestPanelEmbed(), new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('suggest:open:events')
      .setLabel('Suggest an Event')
      .setStyle(ButtonStyle.Danger)
      .setEmoji('🎉'),
    new ButtonBuilder()
      .setCustomId('suggest:open:events:anon')
      .setLabel('Suggest an Event Anonymously')
      .setStyle(ButtonStyle.Secondary)
      .setEmoji('🕵️')
  ));
}

// One suggestion post: the title as the heading, the details as the
// text under it, and the footer line (the author's name, or the
// anonymous line) as a small line at the foot with the post time
// beside it as a Discord timestamp, where the classic embed's
// footer and timestamp stood.
function suggestionEmbed({ title, details, anon, displayName, at }) {
  return new EmbedBuilder()
    .setColor(ZAMORAK_RED)
    .setTitle(escapeMarkdown(title))
    .setDescription(escapeMarkdown(details))
    .setFooter({
      text: anon ? 'Submitted anonymously' : `Suggested by ${displayName}`,
    })
    .setTimestamp(at);
}

function suggestionPayload(opts) {
  const j = suggestionEmbed(opts).toJSON();
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  container.addTextDisplayComponents(new TextDisplayBuilder()
    .setContent([`## ${j.title}`, j.description].join('\n\n')));
  const foot = j.footer && j.footer.text ? j.footer.text : '';
  const atSec = Math.floor(new Date(j.timestamp).getTime() / 1000);
  container.addTextDisplayComponents(new TextDisplayBuilder()
    .setContent(`-# ${foot}${Number.isFinite(atSec) ? ` · <t:${atSec}:f>` : ''}`));
  const payload = {
    flags: MessageFlags.IsComponentsV2,
    embeds: [],
    components: [container],
    allowedMentions: { parse: [] },
  };
  // The layout store ("Suggestion Post"). The template names the
  // author ("Suggested by [Member name]"), so an anonymous post stays
  // built-in: its author is never put in a frame.
  if (opts.anon) return payload;
  const slots = {
    'Suggestion title': j.title,
    'Suggestion details': j.description,
    'Member name': String(opts.displayName),
  };
  if (Number.isFinite(atSec)) slots.Date = atSec;
  return layouts.applyLayout('Suggestion Post', payload, { slots });
}

module.exports = { handleSuggestButton, handleSuggestModal, suggestPanelPayload, eventSuggestPanelPayload, suggestionPayload, suggestionEmbed, suggestPanelEmbed, eventSuggestPanelEmbed, anonLogChannelId };
