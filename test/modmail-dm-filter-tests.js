// Tests for the modmail DM filter (Dec 16, 2026, full audit): a DM
// that starts with the text-command prefix is a card command, not a
// modmail. Before the filter, !kc in a DM ran the card AND opened a
// staff thread that pinged Doorman + the owner. Run with:
// node test/modmail-dm-filter-tests.js
'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { ChannelType } = require('discord.js');

const DATA = path.join(__dirname, '..', 'data');
const modmail = require('../src/conversations/modmail');

let createCalls = 0;
const parent = {
  id: 'parent-dmfilter',
  threads: {
    create: async () => { createCalls += 1; throw new Error('Missing Permissions'); },
  },
};

function dmMessage(content, sentToUser) {
  return {
    author: {
      id: 'user-dmfilter-test',
      bot: false,
      username: 'dmfilter',
      displayAvatarURL: () => '',
      send: async (p) => { sentToUser.push(p); },
    },
    channel: { type: ChannelType.DM },
    attachments: new Map(),
    content,
    client: {
      channels: { fetch: async () => parent },
      guilds: { cache: { get: () => null } },
    },
  };
}

function logLinesFor(userId) {
  const logFile = path.join(DATA, 'modmail-log.json');
  if (!fs.existsSync(logFile)) return [];
  const log = JSON.parse(fs.readFileSync(logFile, 'utf8'));
  return log[userId] || [];
}

async function main() {
  // A text command in a DM opens nothing, sends nothing, logs nothing.
  for (const content of ['!kc zulrah', '/!total', '  !gains']) {
    createCalls = 0;
    const sent = [];
    await modmail.handleModmailMessage(dmMessage(content, sent));
    assert.strictEqual(createCalls, 0, `no thread open attempted for ${JSON.stringify(content)}`);
    assert.strictEqual(sent.length, 0, `nothing sent back for ${JSON.stringify(content)}`);
    assert.deepStrictEqual(logLinesFor('user-dmfilter-test'), [], 'nothing in the transcript');
  }

  // Control: a plain DM still flows into the open path (the fake
  // parent refuses creation, so the member gets the failure notice -
  // the B-5 behaviour - proving the filter is specific to "!").
  createCalls = 0;
  const sent = [];
  await modmail.handleModmailMessage(dmMessage('hello staff, I need help', sent));
  assert.strictEqual(createCalls, 1, 'a plain DM still tries to open a thread');
  assert.strictEqual(sent.length, 1, 'the member got the open-failure notice');
  assert.ok(logLinesFor('user-dmfilter-test').some((l) => l.from === 'system'), 'the failed open is noted in the transcript');

  console.log('modmail-dm-filter-tests: all passed');
}

main().catch((err) => { console.error(err); process.exit(1); });
