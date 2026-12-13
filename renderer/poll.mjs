// Look-portrait renderer poller (Dec 13, 2026).
//
// Runs on the bot VM host (NOT in the bot's Docker image — it needs the
// host's Chromium). Polls the OSRS Fitness Worker's bot-auth render queue,
// renders each pending look with the render bundle (bundle/ beside this
// file, from the fitness repo's Job A1), and uploads the PNGs back through
// the Worker, which stores them in R2. Until a look is rendered its
// portrait route 404s — nothing is ever faked.
//
// The wardrobe (11,152 GLBs, ~325 MB) mirrors once from the Worker's
// bot-auth kit route into bundle/wardrobe/ (files.json lists every path);
// existing files are never re-fetched, so a restart resumes where it left.
//
// Env (from .env beside this file, or the service's EnvironmentFile):
//   BOT_API_SECRET     the shared secret for the Worker's bot routes
//   CHARACTER_API_URL  Worker base (default https://osrsfitness.oathforsaken.cc)
//   CHROME             Chromium binary (default chromium-browser)
//   POLL_MS            poll interval (default 15000)
//   BUNDLE_DIR         render bundle dir (default ./bundle)
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
// Minimal .env loader (KEY=VALUE lines) so the service needs no deps.
try {
  for (const line of readFileSync(join(HERE, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
} catch { /* no .env file: rely on the process environment */ }

const API = (process.env.CHARACTER_API_URL || 'https://osrsfitness.oathforsaken.cc').replace(/\/$/, '');
const SECRET = process.env.BOT_API_SECRET || '';
const CHROME = process.env.CHROME || 'chromium-browser';
const POLL_MS = Number(process.env.POLL_MS || 15000);
const BUNDLE_DIR = process.env.BUNDLE_DIR || join(HERE, 'bundle');
const WARDROBE_DIR = join(BUNDLE_DIR, 'wardrobe');
const OUT_DIR = join(HERE, 'out');
const WORK_DIR = join(HERE, 'work');

if (!SECRET) {
  console.error('renderer: BOT_API_SECRET is not set; exiting');
  process.exit(1);
}

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { 'x-bot-secret': SECRET, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}`);
  return res;
}

// Mirror the wardrobe from the kit route, 8 fetches at a time. Progress is
// the files themselves; an interrupted sync resumes on the next cycle.
async function syncWardrobe() {
  const files = JSON.parse(readFileSync(join(HERE, 'files.json'), 'utf8'));
  const missing = files.filter((rel) => {
    const dest = join(WARDROBE_DIR, rel);
    return !(existsSync(dest) && statSync(dest).size > 0);
  });
  if (!missing.length) return true;
  console.log(`renderer: wardrobe sync, ${missing.length} of ${files.length} files to fetch`);
  let done = 0;
  let failed = 0;
  for (let i = 0; i < missing.length; i += 8) {
    const batch = missing.slice(i, i + 8);
    await Promise.all(batch.map(async (rel) => {
      try {
        const res = await api(`/api/bot/kit/${rel}`);
        const buf = Buffer.from(await res.arrayBuffer());
        if (!buf.length) throw new Error('empty body');
        const dest = join(WARDROBE_DIR, rel);
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(`${dest}.tmp`, buf);
        renameSync(`${dest}.tmp`, dest);
        done += 1;
      } catch (err) {
        failed += 1;
        if (failed <= 5) console.error(`renderer: kit ${rel}: ${err.message}`);
      }
    }));
    if ((i / 8) % 50 === 0 && i > 0) console.log(`renderer: wardrobe sync ${done}/${missing.length}`);
  }
  console.log(`renderer: wardrobe sync finished, ${done} fetched, ${failed} failed`);
  return failed === 0;
}

function runBundle(renders) {
  return new Promise((resolve) => {
    const reqPath = join(WORK_DIR, 'request.json');
    // The queue stores outfits as the 8-slot array (0 = empty slot); the
    // bundle's lookFiles wants the worn item ids only. Strip the zeros
    // here — the key (which names the PNG) is untouched.
    const requests = renders.map((r) => ({ ...r, outfit: (r.outfit || []).filter((id) => id > 0) }));
    writeFileSync(reqPath, JSON.stringify(requests));
    // Bundle contract (Job A1): node run.mjs --wardrobe <dir> --out <dir>
    // --request <json> --chrome <binary>; writes <out>/<key>.png per look,
    // exit 1 if any look failed (the ones that rendered are still written).
    execFile(process.execPath, [join(BUNDLE_DIR, 'run.mjs'),
      '--wardrobe', WARDROBE_DIR, '--out', OUT_DIR, '--request', reqPath, '--chrome', CHROME,
    ], { timeout: 600000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) console.error(`renderer: bundle exited ${err.code}: ${(stderr || stdout || '').slice(-500)}`);
      resolve(!err);
    });
  });
}

async function cycle() {
  const synced = await syncWardrobe();
  if (!synced) return; // renders wait until the wardrobe is whole
  const res = await api('/api/bot/renders/pending');
  const { renders } = await res.json();
  if (!Array.isArray(renders) || !renders.length) return;
  console.log(`renderer: ${renders.length} pending`);
  await runBundle(renders);
  for (const job of renders) {
    const png = join(OUT_DIR, `${job.key}.png`);
    if (!existsSync(png)) {
      console.error(`renderer: no PNG for ${job.key} (render failed; row stays pending)`);
      continue;
    }
    try {
      const pngBase64 = readFileSync(png).toString('base64');
      await api('/api/bot/renders/upload', { method: 'POST', body: { key: job.key, pngBase64 } });
      console.log(`renderer: done ${job.key}`);
    } catch (err) {
      console.error(`renderer: upload ${job.key}: ${err.message}`);
    }
  }
}

console.log(`renderer: polling ${API} every ${POLL_MS}ms, bundle at ${BUNDLE_DIR}`);
mkdirSync(OUT_DIR, { recursive: true });
mkdirSync(WORK_DIR, { recursive: true });
for (;;) {
  try {
    await cycle();
  } catch (err) {
    console.error(`renderer: cycle failed: ${err.message}`);
  }
  await new Promise((r) => setTimeout(r, POLL_MS));
}
