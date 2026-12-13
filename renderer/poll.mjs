// Look-portrait renderer poller (Dec 13, 2026).
//
// Runs on the bot VM host (NOT in the bot's Docker image — it needs the
// host's Chromium). Polls the OSRS Fitness Worker's bot-auth render queue,
// renders each pending look with the render bundle (three.js + headless
// Chrome, bundle/ beside this file), and uploads the PNG back through the
// Worker, which stores it in R2. Until a look is rendered its portrait
// route 404s — nothing is ever faked.
//
// Env (from .env beside this file, or the service's EnvironmentFile):
//   BOT_API_SECRET     the shared secret for the Worker's bot routes
//   CHARACTER_API_URL  Worker base (default https://osrsfitness.oathforsaken.cc)
//   CHROME             Chromium binary (default: chromium-browser on PATH)
//   POLL_MS            poll interval (default 15000)
//   BUNDLE_DIR         render bundle dir (default ./bundle)
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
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

// Download any wardrobe GLBs the bundle lists but this machine lacks.
// The bundle ships files.json: ["item/1050.glb", "kit/hair-3.glb", ...]
// relative to the Worker's kit route. Existing files are never re-fetched.
let wardrobeSynced = false;
async function syncWardrobe() {
  const manifestPath = join(BUNDLE_DIR, 'files.json');
  if (!existsSync(manifestPath)) return; // bundle embeds its GLBs; nothing to sync
  const files = JSON.parse(readFileSync(manifestPath, 'utf8'));
  let fetched = 0;
  for (const rel of files) {
    const dest = join(WARDROBE_DIR, rel);
    if (existsSync(dest)) continue;
    const res = await api(`/api/bot/kit/${rel}`);
    const buf = Buffer.from(await res.arrayBuffer());
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(`${dest}.tmp`, buf);
    renameSync(`${dest}.tmp`, dest);
    fetched += 1;
  }
  if (fetched) console.log(`renderer: wardrobe synced, ${fetched} new files`);
  wardrobeSynced = true;
}

function runBundle(job) {
  return new Promise((resolve, reject) => {
    const out = join(OUT_DIR, `${job.key}.png`);
    // The bundle's contract (Job A1): `node render.mjs --job <json> --out <png>`
    // with CHROME in the environment; it exits non-zero rather than fake a PNG.
    execFile(process.execPath, [join(BUNDLE_DIR, 'render.mjs'), '--job', JSON.stringify(job), '--out', out], {
      env: { ...process.env, CHROME },
      timeout: 180000,
      maxBuffer: 16 * 1024 * 1024,
    }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`render ${job.key} failed: ${stderr || err.message}`));
      if (!existsSync(out)) return reject(new Error(`render ${job.key} wrote no PNG`));
      resolve(out);
    });
  });
}

async function cycle() {
  if (!wardrobeSynced) await syncWardrobe();
  const res = await api('/api/bot/renders/pending');
  const { pending } = await res.json();
  if (!Array.isArray(pending) || !pending.length) return;
  console.log(`renderer: ${pending.length} pending`);
  for (const job of pending) {
    try {
      const png = await runBundle(job);
      const pngBase64 = readFileSync(png).toString('base64');
      await api('/api/bot/renders/upload', { method: 'POST', body: { key: job.key, pngBase64 } });
      console.log(`renderer: done ${job.key}`);
    } catch (err) {
      console.error(`renderer: ${err.message}`);
    }
  }
}

console.log(`renderer: polling ${API} every ${POLL_MS}ms, bundle at ${BUNDLE_DIR}`);
mkdirSync(OUT_DIR, { recursive: true });
for (;;) {
  try {
    await cycle();
  } catch (err) {
    console.error(`renderer: cycle failed: ${err.message}`);
  }
  await new Promise((r) => setTimeout(r, POLL_MS));
}
