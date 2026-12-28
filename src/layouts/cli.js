// Owner tooling for the layout store. Every write goes through the
// loader (src/layouts/index.js); a replaced or removed layout is
// archived in data/layouts/archive/, never deleted. The running bot
// notices the change within its watch interval and re-posts the
// standing panel through the panel's own refresh.
//
//   node src/layouts/cli.js list
//   node src/layouts/cli.js set "<Surface name>" <file.json>
//   node src/layouts/cli.js remove "<Surface name>"
//
// The file is what Menu Forge sends back ({ name, payload }, or a
// bare message payload). Inside the container: docker exec
// oath-forsaken-bot node src/layouts/cli.js ...
const fs = require('node:fs');
const layouts = require('./index');

function main(argv) {
  const [cmd, name, file] = argv;
  if (cmd === 'list') {
    const rows = layouts.listLayouts();
    if (!rows.length) console.log('No stored layouts: every surface runs on its built-in version.');
    for (const r of rows) console.log(`${r.file}\t${r.name || '(no name in file)'}\t${r.version || '?'}`);
    return 0;
  }
  if (cmd === 'set' && name && file) {
    let raw;
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) {
      console.error(`Not stored: ${file} is not readable JSON (${err.message}).`);
      return 1;
    }
    const res = layouts.saveLayout(name, raw);
    if (!res.ok) { console.error(`Not stored: ${res.reason}.`); return 1; }
    console.log(`Stored the layout for ${layouts.surfaceKey(name)} (${layouts.versionOf(name)}).${res.archived ? ` The previous one is archived at ${res.archived}.` : ''}`);
    return 0;
  }
  if (cmd === 'remove' && name) {
    const res = layouts.removeLayout(name);
    if (!res.ok) { console.error(`Nothing removed: ${res.reason} for ${layouts.surfaceKey(name)}.`); return 1; }
    console.log(`Removed the layout for ${layouts.surfaceKey(name)}; it is archived at ${res.archived}. The built-in version is back.`);
    return 0;
  }
  console.error('Usage: node src/layouts/cli.js list | set "<Surface name>" <file.json> | remove "<Surface name>"');
  return 2;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { main };
