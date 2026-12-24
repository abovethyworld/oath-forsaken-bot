// One-time message-history backfill for /activity (Dec 11, 2026).
//
// Walks every guild text channel and thread the bot can see, fetching
// message history back to the guild's start, and writes per-member,
// per-channel, per-hour message counts to data/activity-merge.json.
// The running bot merges that file on its next flush tick — only
// hours before live tracking started, and only once per channel
// (see mergeBackfill in src/cards/activity.js), so re-running this script
// can never double-count. Deleted messages are unrecoverable: the
// sweep counts what still exists. Voice is NOT backfilled — no
// record of past voice presence exists.
//
// Run INSIDE the live container (needs DISCORD_TOKEN in env):
//   node tools/one-shot/activity-backfill.js
// Non-bot authors only. Bot-command invocations count, like live.
require('dotenv').config();
const fs = require('node:fs');
const path = require('node:path');
const { Client, GatewayIntentBits, ChannelType } = require('discord.js');
const config = require('../../src/config');

const OUT = path.join(__dirname, '..', '..', 'data', 'activity-merge.json');
// The guild launched Nov 22-23, 2026; this floor just stops the walk
// cleanly at empty history instead of paging forever.
const FLOOR_MS = Date.UTC(2026, 10, 20);
const PAGE_MS = 300; // gentle pacing on top of discord.js's own rate-limit queue
const HOUR_MS = 3600 * 1000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One page fetch with a hard timeout: a wedged request on one
// channel must not stall the whole sweep (first run, Dec 11, 2026,
// hung silently on a thread fetch and had to be killed).
function fetchPage(ch, before) {
  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('page fetch timed out')), 25000));
  return Promise.race([ch.messages.fetch({ limit: 100, before }), timeout]).catch(() => null);
}

async function walkChannel(ch, section) {
  let before = undefined;
  let pages = 0;
  for (;;) {
    const page = await fetchPage(ch, before);
    if (!page || page.size === 0) break;
    pages++;
    if (pages % 20 === 0) console.log(`backfill: …#${ch.name || ch.id} page ${pages} (${section.messages} so far)`);
    let oldest = null;
    for (const msg of page.values()) {
      oldest = msg;
      if (msg.author && msg.author.bot) continue;
      if (msg.createdTimestamp < FLOOR_MS) continue;
      const hk = String(Math.floor(msg.createdTimestamp / HOUR_MS));
      const hours = section.hours[hk] || (section.hours[hk] = {});
      hours[msg.author.id] = (hours[msg.author.id] || 0) + 1;
      section.messages++;
    }
    if (!oldest || page.size < 100 || oldest.createdTimestamp < FLOOR_MS) {
      if (oldest) section.oldestId = oldest.id;
      break;
    }
    section.oldestId = oldest.id;
    before = oldest.id;
    await sleep(PAGE_MS);
  }
}

async function main() {
  if (!process.env.DISCORD_TOKEN) throw new Error('DISCORD_TOKEN missing from env');
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages],
  });
  await client.login(process.env.DISCORD_TOKEN);
  // login() resolves before the gateway finishes the initial guild
  // sync; enumerating channels before READY would see an empty cache.
  if (!client.isReady()) {
    await new Promise((resolve) => client.once('clientReady', resolve));
  }
  const guild = await client.guilds.fetch(config.guildId);
  console.log(`backfill: guild ${guild.name} (${guild.id})`);

  // Sources: every text/news channel and forum, plus every thread
  // (active and archived) under them that the bot can see.
  const sources = new Map();
  for (const ch of guild.channels.cache.values()) {
    if ([ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum].includes(ch.type)) {
      sources.set(ch.id, ch);
    }
  }
  for (const ch of [...sources.values()]) {
    if (!ch.threads) continue;
    try {
      const active = await ch.threads.fetchActive();
      for (const t of active.threads.values()) sources.set(t.id, t);
      let hasMore = true;
      let beforeTs = undefined;
      while (hasMore) {
        const arch = await ch.threads.fetchArchived({ type: 'public', limit: 100, before: beforeTs }).catch(() => null);
        if (!arch) break;
        for (const t of arch.threads.values()) sources.set(t.id, t);
        hasMore = arch.hasMore && arch.threads.size > 0;
        if (hasMore) beforeTs = arch.threads.last().archivedAt;
      }
    } catch (e) {
      console.log(`backfill: threads of #${ch.name} skipped (${e.message})`);
    }
  }

  const imp = { mergeId: Date.now(), generatedAt: new Date().toISOString(), channels: {} };
  let total = 0;
  for (const ch of sources.values()) {
    if (!ch.messages) { // forums carry no messages of their own; their posts are threads, walked separately
      console.log(`backfill: #${ch.name || ch.id} skipped (no message history of its own)`);
      continue;
    }
    const section = { oldestId: null, messages: 0, hours: {} };
    try {
      await walkChannel(ch, section);
    } catch (e) {
      console.log(`backfill: #${ch.name || ch.id} skipped (${e.message})`);
      continue;
    }
    imp.channels[ch.id] = section;
    total += section.messages;
    console.log(`backfill: #${ch.name || ch.id} — ${section.messages} messages, oldest ${section.oldestId || 'none'}`);
  }

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const tmp = `${OUT}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(imp));
  fs.renameSync(tmp, OUT);
  console.log(`backfill: wrote ${OUT} — ${total} messages across ${Object.keys(imp.channels).length} channels/threads`);
  await client.destroy();
}

main().then(() => process.exit(0)).catch((e) => { console.error('backfill failed:', e); process.exit(1); });
