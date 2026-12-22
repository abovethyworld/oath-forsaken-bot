// Regression test for the Dec 18, 2026 triple-post bug: the reminder
// job sent the Friday start post every 30 minutes because it saved its
// posted-state with store.saveJson, which store.js does not export
// (the send succeeded, the save threw, the marker never landed).
// This runs the real runCompReminders twice against a stub channel
// and pins that the second run posts nothing.
const assert = require('node:assert');
const fs = require('node:fs');

const { runCompReminders, _internals } = require('../src/competitions/comp-reminders');
const STATE_FILE = _internals.STATE_FILE;

// Fri Jan 1, 2027, 09:00 ET: fallback cycle offset 21 = Skill of the
// Week start day (the calendar read returns null without GCAL env,
// so the fallback path drives this test deterministically).
const FRI = new Date('2027-01-01T14:00:00Z');

(async () => {
  const backup = fs.existsSync(STATE_FILE) ? fs.readFileSync(STATE_FILE, 'utf8') : null;
  try {
    fs.rmSync(STATE_FILE, { force: true });
    const sent = [];
    const channel = { send: async (payload) => { sent.push(payload); return {}; } };
    const client = { channels: { fetch: async () => channel } };

    const first = await runCompReminders(client, FRI);
    assert.strictEqual(first, 1, 'first run posts the start reminder');
    assert.strictEqual(sent.length, 1);
    assert.ok(fs.existsSync(STATE_FILE), 'the posted-state file exists after the run');

    const second = await runCompReminders(client, FRI);
    assert.strictEqual(second, 0, 'second run posts nothing (state was saved)');
    assert.strictEqual(sent.length, 1, 'still exactly one send after two runs');

    console.log('comp-reminders-dedupe-tests: all passed');
  } finally {
    if (backup === null) fs.rmSync(STATE_FILE, { force: true });
    else fs.writeFileSync(STATE_FILE, backup);
  }
})().catch((e) => { console.error(`FAIL - ${e.message}`); process.exitCode = 1; });
