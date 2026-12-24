// One-time clan-chat history backfill for the quiet roster
// (Dec 12, 2026).
//
// Walks #clan-chat (config.channels.clanChat) back to the relay's
// start and writes per-day, per-RSN clan-chat line counts to
// data/activity-cc-merge.json. The running bot merges that file on
// its next flush tick — only days before live CC counting started,
// and only once (see mergeCcBackfill in src/cards/activity.js), so
// re-running this script can never double-count.
//
// Only the DropTracker bridge's own posts are read, and only the
// ones in the relayed chat shape ("**RSN**: …" — see parseCcRsn in
// src/cards/activity.js); the game-event broadcasts the bridge posts in
// the same channel are skipped. Counts only: message text is parsed
// for the speaker name in memory and never written anywhere.
//
// Run INSIDE the live container (needs DISCORD_TOKEN in env):
//   node tools/one-shot/cc-backfill.js
require('dotenv').config();
const fs = require('node:fs');
const path = require('node:path');
const { Client, GatewayIntentBits } = require('discord.js');
const config = require('../../src/config');
const activity = require('../../src/cards/activity');
const { normName } = require('../../src/membership');

const { parseCcRsn, DROPTRACKER_BOT_ID } = activity._test;
const OUT = path.join(__dirname, '..', '..', 'data', 'activity-cc-merge.json');
// The relay's first line landed Nov 16, 2026; the floor just stops
// the walk cleanly at empty history instead of paging forever.
const FLOOR_MS = Date.UTC(2026, 10, 16);
const PAGE_MS = 300; // gentle pacing on top of discord.js's own rate-limit queue

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One page fetch with a hard timeout, same guard as the message
// backfill: a wedged request must not stall the whole sweep.
function fetchPage(ch, before) {
  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('page fetch timed out')), 25000));
  return Promise.race([ch.messages.fetch({ limit: 100, before }), timeout]).catch(() => null);
}

async function main() {
  if (!process.env.DISCORD_TOKEN) throw new Error('DISCORD_TOKEN missing from env');
  const channelId = (config.channels || {}).clanChat;
  if (!channelId) throw new Error('config.channels.clanChat is not set');
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages],
  });
  await client.login(process.env.DISCORD_TOKEN);
  if (!client.isReady()) {
    await new Promise((resolve) => client.once('clientReady', resolve));
  }
  const ch = await client.channels.fetch(channelId);
  if (!ch || !ch.messages) throw new Error(`channel ${channelId} has no message history`);
  console.log(`cc-backfill: #${ch.name || ch.id}`);

  const days = {};
  let lines = 0;
  let posts = 0;
  let before = undefined;
  for (;;) {
    const page = await fetchPage(ch, before);
    if (!page || page.size === 0) break;
    let oldest = null;
    for (const msg of page.values()) {
      oldest = msg;
      if (!msg.author || msg.author.id !== DROPTRACKER_BOT_ID) continue;
      if (msg.createdTimestamp < FLOOR_MS) continue;
      posts++;
      const rsn = parseCcRsn(msg.content);
      if (!rsn) continue; // a game-event broadcast, not a chat line
      const key = normName(rsn);
      if (!key) continue;
      const dk = new Date(msg.createdTimestamp).toISOString().slice(0, 10);
      const day = days[dk] || (days[dk] = {});
      day[key] = (day[key] || 0) + 1;
      lines++;
    }
    if (!oldest || page.size < 100 || oldest.createdTimestamp < FLOOR_MS) break;
    before = oldest.id;
    await sleep(PAGE_MS);
  }

  const imp = { mergeId: Date.now(), generatedAt: new Date().toISOString(), days };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const tmp = `${OUT}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(imp));
  fs.renameSync(tmp, OUT);
  console.log(`cc-backfill: wrote ${OUT} — ${lines} clan-chat lines (${posts} bridge posts read) across ${Object.keys(days).length} days`);
  await client.destroy();
}

main().then(() => process.exit(0)).catch((e) => { console.error('cc-backfill failed:', e); process.exit(1); });
