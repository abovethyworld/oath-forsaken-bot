# Look-portrait renderer

Renders saved character looks (outfit + design + pet) into the portraits the
website, the Discord card and the public routes serve. Portraits render on
demand: a save (or an editor preview) enqueues the look in the fitness
Worker's D1 queue; this service polls the queue, renders, and uploads the
PNG back through the Worker into R2. Until then the portrait route 404s —
nothing is ever faked.

## Layout on the bot VM

- `/opt/oath-forsaken-renderer/poll.mjs` — this poller (from this folder).
- `/opt/oath-forsaken-renderer/bundle/` — the render bundle from the fitness
  repo's Job A1 (entry.js + run.mjs; plain node, no npm packages). The
  wardrobe GLBs download from the Worker's bot-auth kit route into
  `bundle/wardrobe/` on first run — `files.json` beside the poller lists
  all 11,152 paths (~325 MB); the sync resumes across restarts.
- `/opt/oath-forsaken-renderer/.env` — `BOT_API_SECRET=...` (chmod 600) and
  optionally `CHARACTER_API_URL`, `CHROME`, `POLL_MS`.
- Chrome: the bot VM's snap Chromium cannot do the bundle's DevTools
  handshake (its profile dir lands in the snap's private /tmp, so the
  DevToolsActivePort file never appears). google-chrome-stable is installed
  from Google's .deb instead and the renderer .env sets
  `CHROME=google-chrome`. Keep that on any rebuild of this box.
- Service: `oath-forsaken-renderer.service` (this folder), running on the
  host (it needs the host's Chromium; the bot's Docker image has none).

## Deploy / update

Copy `poll.mjs` and any new `bundle/` over the VM copies, then
`sudo systemctl restart oath-forsaken-renderer`. The bot's own autodeploy
does not manage this service.
