// Per-command usage counters (Dec 15, 2026, deep review I1 - the
// Dec 11 audit's top addition). Every slash command invocation is
// counted in data/command-usage.json: { commands: { name: { count,
// since, lastAt } } }. The counts surface on the Bot status embed
// (Owner Controls) so dead commands are visible before the next
// cleanup round instead of guessed at. Recording is best-effort
// and synchronous-cheap: one small file, rewritten per invocation.
const fs = require('fs');
const path = require('path');
const { atomicWrite, loadJsonPlain } = require('./store');

const FILE = path.join(__dirname, '..', 'data', 'command-usage.json');

function loadUsage() {
  // Stage 5: through the store's snapshot read (STORE_BACKEND aware).
  const raw = loadJsonPlain(FILE, () => null);
  if (raw && typeof raw === 'object' && raw.commands && typeof raw.commands === 'object') return raw;
  return { commands: {} };
}

function record(name) {
  if (!name || typeof name !== 'string') return;
  try {
    const data = loadUsage();
    const now = new Date().toISOString();
    const entry = data.commands[name] || { count: 0, since: now, lastAt: null };
    entry.count += 1;
    entry.lastAt = now;
    data.commands[name] = entry;
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    atomicWrite(FILE, data);
  } catch (e) {
    console.error('[command-usage] record failed:', e.message);
  }
}

// Ranked snapshot for display: [{ name, count, lastAt }], most used first.
function snapshot() {
  const data = loadUsage();
  return Object.entries(data.commands)
    .map(([name, e]) => ({ name, count: e && typeof e.count === 'number' ? e.count : 0, lastAt: e ? e.lastAt : null }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

module.exports = { record, snapshot, loadUsage, FILE };
