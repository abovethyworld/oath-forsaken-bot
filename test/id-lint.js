// Lint test: no hardcoded Discord IDs in src/ (except config-adjacent files).
// All 17-19 digit IDs must live in config.json. utils.js may have fallbacks.
// Run with: node test/id-lint.js
const fs = require('node:fs');
const path = require('node:path');

const SRC_DIR = path.join(__dirname, '..', 'src');
// Files allowed to contain hardcoded IDs (config-adjacent or fallbacks),
// matched by base name anywhere in the tree. The one-shot setup scripts
// (setup-phase2.js, setup-structure.js) live in tools/one-shot/, outside
// src/, so they no longer need an entry here.
const ALLOWLIST = new Set(['config.js', 'utils.js']);

const ID_PATTERN = /\b\d{17,19}\b/g;

let violations = [];

// Recurse into the feature folders (Dec 23, 2026): the tree moved into
// src/<branch>/ folders, and a top-level-only scan silently skipped
// most of the bot.
function walkJs(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkJs(p));
    else if (e.isFile() && e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

for (const full of walkJs(SRC_DIR)) {
  const file = path.relative(SRC_DIR, full).split(path.sep).join('/');
  if (ALLOWLIST.has(path.basename(full))) continue;
  const content = fs.readFileSync(full, 'utf8');
  const lines = content.split('\n');
  lines.forEach((line, i) => {
    // Skip comments
    const code = line.split('//')[0];
    const matches = code.match(ID_PATTERN);
    if (matches) {
      violations.push(`${file}:${i + 1}: ${matches.join(', ')}`);
    }
  });
}

if (violations.length > 0) {
  console.log('HARDCODED ID VIOLATIONS:');
  violations.forEach((v) => console.log(`  ${v}`));
  console.log(`\n${violations.length} violation(s). Move these IDs to config.json.`);
  process.exit(1);
} else {
  console.log('ID lint passed: no hardcoded Discord IDs in src/.');
}
