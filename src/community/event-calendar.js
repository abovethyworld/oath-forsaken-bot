// Google Calendar → Discord event embed (bot idea #11).
// Reads the public "Oath Forsaken Event Calendar" via API key,
// posts a Zamorak-themed 30-day agenda in #event-calendar.
// Refreshes daily + on the Staff Controls "Calendar sync" button
// (the /calendar-sync command was retired in the Dec 10, 2026
// command cleanup; the button sat on Owner Controls for a day,
// then the owner moved it to Staff Controls on Dec 11, 2026;
// syncCalendar below is what the button runs).
const {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
} = require('discord.js');
const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const { atomicWrite } = require('../store');

const { ZAMORAK_RED, safeFetch, safeFetchResult, clampDesc, needChannel, HOUR_MS, isCardStyle } = require('../utils');
const layouts = require('../layouts');
const EVENT_CALENDAR_CHANNEL_ID = config.eventCalendar?.channelId; // #event-calendar
const BOT_COMMANDS_CHANNEL_ID = config.eventCalendar?.botCommandsChannelId; // #bot-commands
const CALENDAR_ID = process.env.GCAL_CALENDAR_ID || '';
const API_KEY = process.env.GCAL_API_KEY || '';
// Source messages in #bot-commands holding the embed images (per EMBED_IMAGE_SOURCES.md rule).
// The bot resolves fresh signed CDN URLs from these on each sync so they never expire.
const THUMBNAIL_MSG_ID = process.env.GCAL_THUMBNAIL_MSG_ID || config.eventCalendar?.thumbnailMsgId || '';
const BANNER_MSG_ID = process.env.GCAL_BANNER_MSG_ID || config.eventCalendar?.bannerMsgId || '';
// Fallback static URLs (will expire if they're signed links — prefer message IDs above)
const THUMBNAIL_URL = process.env.GCAL_THUMBNAIL_URL || '';
const BANNER_URL = process.env.GCAL_BANNER_URL || '';

// Cache resolved image URLs for 12h — signed CDN URLs last ~24h,
// so no need to re-fetch the source message on every daily sync.
let imageUrlCache = { thumbnail: null, banner: null, at: 0 };
const IMAGE_CACHE_TTL = 12 * HOUR_MS;

// Resolve the embed image URL. A configured static URL (Drive) wins;
// otherwise fetch a fresh signed attachment URL from a #bot-commands source message.
async function resolveImageUrl(client, channelId, messageId, fallbackUrl, cacheKey) {
  if (fallbackUrl) return fallbackUrl;
  if (!messageId) return fallbackUrl;
  const now = Date.now();
  if (cacheKey && imageUrlCache[cacheKey] && now - imageUrlCache.at < IMAGE_CACHE_TTL) {
    return imageUrlCache[cacheKey];
  }
  try {
    const guild = client.guilds.cache.get(config.guildId);
    const channel = guild?.channels.cache.get(channelId);
    if (!channel) return fallbackUrl;
    const msg = await safeFetch(channel.messages.fetch(messageId), 'event-calendar fetch');
    const url = msg?.attachments.first()?.url;
    const resolved = url || fallbackUrl;
    if (cacheKey && resolved) {
      imageUrlCache[cacheKey] = resolved;
      imageUrlCache.at = now;
    }
    return resolved;
  } catch {
    return fallbackUrl;
  }
}

function publicCalendarUrl() {
  if (!CALENDAR_ID) return 'https://calendar.google.com';
  return `https://calendar.google.com/calendar/embed?src=${encodeURIComponent(CALENDAR_ID)}`;
}

// Returns the events array on success (possibly empty). Returns null when
// the fetch itself failed (missing config, HTTP error, network error) so
// callers can leave the live agenda untouched instead of wiping it.
async function fetchEvents() {
  if (!CALENDAR_ID || !API_KEY) {
    console.error('Calendar: GCAL_CALENDAR_ID or GCAL_API_KEY not set');
    return null;
  }
  const now = new Date();
  const thirtyDays = new Date(now.getTime() + 30 * 24 * 3600 * 1000);
  const url =
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(CALENDAR_ID)}/events` +
    `?key=${API_KEY}` +
    `&timeMin=${now.toISOString()}&timeMax=${thirtyDays.toISOString()}` +
    `&singleEvents=true&orderBy=startTime&maxResults=50`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) {
      console.error('Calendar fetch failed:', res.status);
      return null;
    }
    const data = await res.json();
    return data.items || [];
  } catch (err) {
    console.error('Calendar fetch error:', err.message);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Google Calendar returns event descriptions as HTML. The agenda post
// is plain text, so every description passes through this one door
// before it reaches the post: paragraph and line-break tags become
// real line breaks (a paragraph break or a doubled break tag is a
// blank line), every other tag is stripped, HTML entities decode to
// their characters, runs of 3+ newlines collapse to one blank line,
// and the result is trimmed. (Dec 30, 2026: the Friend Slop Friday
// entry reached the post with its <p> and <br> tags showing raw.)
function plainDescription(html) {
  if (!html) return '';
  let text = String(html);
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/<\/p\s*>/gi, '\n\n');
  text = text.replace(/<p(\s[^>]*)?>/gi, '');
  text = text.replace(/<[^>]+>/g, '');
  text = text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (m, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/gi, '&');
  text = text.replace(/\r\n?/g, '\n');
  text = text.replace(/[ \t]+\n/g, '\n');
  text = text.replace(/\n{3,}/g, '\n\n');
  return text.trim();
}

// Discord timestamp: <t:UNIX:F> renders in each viewer's local timezone.
function discordTimestamp(dateStr) {
  if (!dateStr) return null;
  const d = new Date(dateStr);
  if (isNaN(d)) return null;
  return `<t:${Math.floor(d.getTime() / 1000)}:F>`;
}

function buildEmbed(events, thumbnailUrl = THUMBNAIL_URL, bannerUrl = BANNER_URL) {
  const embed = new EmbedBuilder()
    .setTitle('⛧ Event Calendar ⛧')
    .setColor(ZAMORAK_RED)
    .setDescription('*Next 30 days. Times show in your own timezone.*')
    .setTimestamp();

  if (thumbnailUrl) embed.setThumbnail(thumbnailUrl);
  if (bannerUrl) embed.setImage(bannerUrl);

  if (events.length === 0) {
    embed.addFields({ name: '\u200b', value: '*No events scheduled for the next 30 days.*' });
    return { embed, components: [viewCalendarButton()] };
  }

  // Discord caps an embed description at 4096 characters and rejects the
  // whole payload past that, which silently stops the sync. Budget the
  // sections: add them one at a time while they fit in the assembled
  // description (header + separators + sections). A section that does
  // not fit is SKIPPED, never a stop: one monster event title would
  // otherwise take every later event down with it and post the header
  // alone.
  const header = '*Next 30 days. Times show in your own timezone.*';
  const separator = '\n\n⛧ ━━━━━━━━━━━━━━━━ ⛧\n\n';
  const DESCRIPTION_MAX = 4096;
  const sections = [];
  let totalLength = header.length;
  for (const ev of events.slice(0, 10)) {
    const name = ev.summary || 'Untitled event';
    const startTs = discordTimestamp(ev.start?.dateTime || ev.start?.date);
    const endTs = discordTimestamp(ev.end?.dateTime || ev.end?.date);
    const isAllDay = ev.start?.date && !ev.start?.dateTime;

    let timeLine;
    if (isAllDay) {
      timeLine = startTs ? `**Starts:** ${startTs} (all day)` : '**Starts:** TBD';
    } else {
      timeLine = `**Starts:** ${startTs || 'TBD'}\n**Ends:** ${endTs || 'TBD'}`;
    }

    const cleaned = ev.description ? plainDescription(ev.description) : '';
    const desc = cleaned ? `\n\n${cleaned.slice(0, 300)}` : '';
    const section = `## ⛧ *${name}*\n\n${timeLine}${desc}`;
    // First section is joined to the header with '\n\n'; later ones with the separator.
    const addedLength = (sections.length === 0 ? 2 : separator.length) + section.length;
    if (totalLength + addedLength > DESCRIPTION_MAX) continue;
    sections.push(section);
    totalLength += addedLength;
  }

  embed.setDescription(clampDesc(header + '\n\n' + sections.join(separator)));

  return { embed, components: [viewCalendarButton()] };
}

// The post in the new card style (Dec 25, 2026, Surface 10 of the
// card-style run): one red container holding the title and the intro
// line, the event sections as text, the banner picture in the
// gallery slot at the foot, a divider, then the same View Calendar
// button. The words come from buildEmbed, the single source, read
// back as JSON so the two forms can never drift. When a thumbnail
// URL resolves, the title and intro stand in a Section with the
// calendar art as its Thumbnail accessory; no thumbnail URL is
// configured today, so the standing post carries the plain heading
// form, exactly as the classic post carries no thumbnail today.
const HOUSE_RED = 0xA31621;

// Thumbnail sizes (Discord's component reference, Dec 17, 2026):
// Large Responsive 0, Large 1, Medium Responsive 2, Medium 3,
// Small 4. The responsive values shrink the picture on their own
// when the message has less room, such as on a phone, so the words
// beside the picture keep the room. The heading block here is the
// title plus one short intro line and the art is the calendar's
// identity picture, not the content, so it takes Medium Responsive:
// medium beside the heading on a wide screen, stepped down on its
// own when the message narrows. The installed discord.js (14.27.0)
// exposes no size setter and no size constant on ThumbnailBuilder,
// so the value rides the builder's data, which the builder's
// toJSON carries into the payload unchanged (pinned in
// test/event-calendar-v2-tests.js).
const THUMBNAIL_SIZE_MEDIUM_RESPONSIVE = 2;

function buildPayload(events, thumbnailUrl = THUMBNAIL_URL, bannerUrl = BANNER_URL) {
  const { embed } = buildEmbed(events, thumbnailUrl, bannerUrl);
  const json = embed.toJSON();
  const header = '*Next 30 days. Times show in your own timezone.*';
  const description = String(json.description || '');
  let body = description.startsWith(header)
    ? description.slice(header.length).replace(/^\n\n/, '')
    : description;
  if (!body && Array.isArray(json.fields) && json.fields.length) {
    body = json.fields.map((f) => f.value).join('\n\n');
  }
  const container = new ContainerBuilder().setAccentColor(HOUSE_RED);
  const titleDisplay = new TextDisplayBuilder().setContent(`## ${json.title}`);
  const introDisplay = new TextDisplayBuilder().setContent(header);
  if (thumbnailUrl) {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(titleDisplay, introDisplay)
        .setThumbnailAccessory(new ThumbnailBuilder({
          media: { url: thumbnailUrl },
          size: THUMBNAIL_SIZE_MEDIUM_RESPONSIVE,
        })),
    );
  } else {
    container.addTextDisplayComponents(titleDisplay, introDisplay);
  }
  if (body) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(body));
  }
  if (bannerUrl) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL(bannerUrl),
      ),
    );
  }
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(viewCalendarButton());
  // The classic post's embed timestamp becomes a small subtext line
  // at the foot of the frame, so a member can still see how fresh
  // the agenda is.
  if (json.timestamp) {
    const unix = Math.floor(new Date(json.timestamp).getTime() / 1000);
    if (Number.isFinite(unix)) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`-# <t:${unix}:R>`),
      );
    }
  }
  return { flags: MessageFlags.IsComponentsV2, components: [container] };
}

// The live values a stored calendar layout can carry, read off the
// built-in payload so they are word for word what it shows:
// [Event list] the agenda (or the no-events line), [Updated] the
// refresh stamp's unix seconds.
function calendarSlots(payload) {
  const texts = [];
  const walk = (o) => {
    if (Array.isArray(o)) { o.forEach(walk); return; }
    if (!o || typeof o !== 'object') return;
    const j = typeof o.toJSON === 'function' ? o.toJSON() : o;
    if (j.type === 10 && typeof j.content === 'string') texts.push(j.content);
    for (const v of Object.values(j)) if (v && typeof v === 'object') walk(v);
  };
  walk(payload.components);
  const slots = {};
  const stamp = texts.find((t) => /^-# <t:\d+:R>$/.test(t));
  if (stamp) slots.Updated = stamp.match(/\d+/)[0];
  const fixed = new Set(['## ⛧ Event Calendar ⛧', '*Next 30 days. Times show in your own timezone.*']);
  const body = texts.filter((t) => t !== stamp && !fixed.has(t));
  slots['Event list'] = body.join('\n\n') || '*No events scheduled for the next 30 days.*';
  return slots;
}

function carriesCalendarTitle(message) {
  try {
    return JSON.stringify((message && message.components) || []).includes('Event Calendar');
  } catch {
    return false;
  }
}

function viewCalendarButton() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setLabel('View Calendar')
      .setStyle(ButtonStyle.Link)
      .setURL(publicCalendarUrl())
  );
}

// Persisted calendar message ids, keyed by channel id: { channelId: messageId }.
// Reads go through the store's snapshot read and writes through its
// atomic write (Stage 5: both follow STORE_BACKEND).
const MESSAGE_ID_FILE = path.join(__dirname, '..', '..', 'data', 'event-calendar.json');

function loadPostedMessageId(channelId) {
  const data = require('../store').loadJsonPlain(MESSAGE_ID_FILE, () => null);
  return (data && data[channelId]) || null;
}

function savePostedMessageId(channelId, messageId) {
  const existing = require('../store').loadJsonPlain(MESSAGE_ID_FILE, () => null);
  const data = existing && typeof existing === 'object' ? existing : {};
  data[channelId] = messageId;
  atomicWrite(MESSAGE_ID_FILE, data);
}

async function syncCalendar(client, channelId = EVENT_CALENDAR_CHANNEL_ID) {
  const guild = client.guilds.cache.get(config.guildId);
  if (!guild) return;
  const channel = await needChannel(client, channelId, 'event-calendar');
  if (!channel) {
    console.error('Calendar: #event-calendar channel not found');
    // A missing channel is a real failure (Dec 9, 2026): record it
    // instead of the job wrapper logging this run as OK.
    try { require('../job-status').recordFail('calendar', new Error('event-calendar channel not found')); } catch { /* status file only */ }
    // Alert Bot Health directly (fix pass): recordFail alone was
    // buried by the wrapper's lastOk, so /status read "ok" and
    // nobody heard. (The sync command path returns as before.)
    try { await require('../bot-health').alertHealth(client, 'job:calendar', 'Event calendar sync failed: the event-calendar channel was not found.'); } catch { /* alerting must never reach the sync */ }
    return;
  }
  const events = await fetchEvents();
  if (!events) {
    // Fetch failed (Google outage, missing config, network) — leave the
    // existing agenda in place rather than replacing it with "no events".
    console.error('Calendar: fetch failed, leaving the existing embed untouched');
    try { require('../job-status').recordFail('calendar', new Error('Google Calendar fetch failed')); } catch { /* status file only */ }
    try { await require('../bot-health').alertHealth(client, 'job:calendar', 'Event calendar sync failed: the Google Calendar fetch failed. The existing agenda was left in place.'); } catch { /* alerting must never reach the sync */ }
    return;
  }
  // Resolve fresh signed image URLs so embeds never break on expiry.
  const thumbnailUrl = await resolveImageUrl(client, BOT_COMMANDS_CHANNEL_ID, THUMBNAIL_MSG_ID, THUMBNAIL_URL, 'thumbnail');
  const bannerUrl = await resolveImageUrl(client, BOT_COMMANDS_CHANNEL_ID, BANNER_MSG_ID, BANNER_URL, 'banner');
  // The owner's stored layout (src/layouts) posts in place of the
  // built-in frame when one stands and passes the payload check. The
  // 30-day list is a live slot the layout must carry ([Event list]),
  // so an edit can never freeze the agenda; the pictures stay fresh.
  const built = buildPayload(events, thumbnailUrl, bannerUrl);
  const payload = layouts.applyPanelLayout('Event Calendar', built, {
    slots: calendarSlots(built),
    required: ['Event list'],
  });

  // Find existing calendar message to update, or post new one. Prefer the
  // persisted message id: the scan fallback only covers the last 20 messages,
  // so once the embed scrolls past that window every sync would duplicate it.
  let existing = null;
  const storedId = loadPostedMessageId(channel.id);
  if (storedId) {
    const res = await safeFetchResult(channel.messages.fetch(storedId), 'event-calendar fetch');
    if (res.error && !res.gone) {
      // Transient Discord error: the stored message may still be
      // there. Falling through to the scan/post path here posted a
      // duplicate calendar and overwrote the stored id (Dec 12,
      // 2026, the panel class fix). Leave the existing embed
      // untouched; the next sync retries.
      console.error('Calendar: stored message fetch failed (transient), leaving the existing embed untouched');
      return;
    }
    const m = res.value;
    if (m && m.author.id === client.user.id) existing = m;
  }
  if (!existing) {
    const messages = await safeFetch(channel.messages.fetch({ limit: 20 }), 'event-calendar scan');
    if (messages) {
      existing = messages.find(
        (m) =>
          m.author.id === client.user.id &&
          (m.embeds.some(
            (e) =>
              e.title === '⛧ Event Calendar ⛧' ||
              e.title === 'Oath Forsaken Event Calendar' ||
              e.title === '⛧ Upcoming Events ⛧'
          ) ||
            carriesCalendarTitle(m))
      );
    }
  }
  if (existing && !isCardStyle(existing)) {
    // One-time conversion: Discord sets the new style when a message
    // is created and never by edit, so a pre-style post is replaced
    // once. The new post goes up first and the record repoints to it;
    // only then is the old post deleted, and a pin on the old post
    // carries to the new one. A failed send leaves the old post and
    // the record exactly as they stand.
    const sent = await channel.send(payload).catch((e) => { console.error("[event-calendar.js] Non-fatal error:", e.message); return null; });
    if (sent) {
      const wasPinned = Boolean(existing.pinned);
      savePostedMessageId(channel.id, sent.id);
      if (wasPinned) await sent.pin().catch(() => {});
      await existing.delete().catch(() => {});
      console.log('Calendar: converted the standing post to the new card style');
    } else {
      console.error('Calendar: conversion send failed, leaving the existing embed untouched');
    }
  } else if (existing) {
    await existing.edit(payload).catch((e) => console.error("[event-calendar.js] Non-fatal error:", e.message));
    if (existing.id !== storedId) savePostedMessageId(channel.id, existing.id);
    console.log('Calendar: updated existing embed');
  } else {
    const sent = await channel.send(payload).catch((e) => console.error("[event-calendar.js] Non-fatal error:", e.message));
    if (sent) savePostedMessageId(channel.id, sent.id);
    console.log('Calendar: posted new embed');
  }
}

// No slash commands: /calendar-sync was retired in the Dec 10, 2026
// command cleanup. The manual refresh lives on the Staff Controls
// panel as the "Calendar sync" button, which runs syncCalendar.
const commands = [];

module.exports = { commands, syncCalendar, fetchEvents, buildEmbed, buildPayload, plainDescription, calendarSlots, THUMBNAIL_SIZE_MEDIUM_RESPONSIVE };
