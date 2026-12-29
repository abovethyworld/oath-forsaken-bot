# Card service

The render engine for every card picture the bot posts: /kc, /clog,
/skills, the compare family, /activity, the bounty poster, the staff
panels (Reminders, WOM Sync, Staff Hub, Needs Attention, Quiet
Roster), and the rest of the routes listed in the file's header.

The bot computes every number itself and POSTs display data as JSON;
this service is a pure renderer with no data access of its own, so
there is one card look across the site and the bot. Every response
is a PNG.

## What lives here

- `card_service.py` - the service itself (routes in its header).
- `test_poster.py` - the bounty poster guard: renders posters from
  synthetic pictures and fails if a subject picture lands
  speck-sized in its frame or a set contract's poster drops a
  member of its set. `deploy-card-service.sh` runs it against the
  deployed service on every deploy.
- `panel/` - the total-level panel renderer (`render_total.py` plus
  its baked picture pieces), imported by the service for
  `/api/cards/total`. Homed here Dec 23, 2026; before that it lived
  only in the website's tools folder.
- `board_card_handler.py` - the Goal Board share-card renderer
  (`render_board`, `/api/cards/board`). Its source of truth used to
  sit in the website repo as a drop-in file; it runs inside this
  service, so it lives here now. The website keeps only its API
  call.

## Where it runs

- Live home: `/opt/oath-forsaken-bot/services/card-service/` on the
  bot VM (address in the `CARD_SERVICE_HOST` environment variable;
  no address is committed to this repo), under the
  `oathforsaken-cards.service`
  systemd unit (moved there Dec 22, 2026; it previously ran from
  the website's folder, `/var/www/oathforsaken/tools/`, whose copy
  stays in place as the 24h fallback).
- Binds `127.0.0.1:8902` (stdlib + Pillow). nginx proxies
  `https://oathforsaken.cc/api/cards/` to it.
- Card art and fonts are the service's own copies in the live
  home's `assets/` folder (`CARD_ASSETS` points there): the
  PirataOne and Rye fonts, the Cinzel/Inter font set, the mascot
  poster, the wax seal, and the skill / boss / rank-icon /
  wrapped art sets. A website rebuild can no longer break bot
  cards by renaming its built assets.

## How the bot calls it

Bot code POSTs JSON to `$CARD_API_URL/<route>` (default
`https://oathforsaken.cc/api/cards`) and attaches the returned PNG
byte for byte. Callers: `src/cards/showoff.js` (`fetchCard`),
`src/cards/activity.js`, `src/staff/staff-card.js`,
`src/staff/quiet-roster.js`, `src/community/bounty.js`,
`src/teams.js`. If the service is down, card commands fall back to
plain embeds.

## This repo copy is the source of truth

`card_service.py`, `panel/`, and `board_card_handler.py` here are
byte-identical to the live files. Edit them here, commit, then
deploy. The asset copies in the live home are deployed from the
website's asset tree once (Dec 23, 2026) and are not tracked here;
refresh them by copying the same set again.

## Deploy

Run `deploy-card-service.sh` from this folder (or anywhere; it
finds its own path). Set `CARD_SERVICE_HOST` to the bot VM's
address first; the script stops with a clear message when the
variable is unset, and no address is committed to this repo. It:

1. Backs up the outgoing live files on the VM to dated `.bak`
   copies in the live home.
2. Copies the repo files into the live home.
3. Restarts `oathforsaken-cards.service`.
4. Verifies with real renders: a lore card, a total card, and a
   board card must each come back as a PNG. If a check fails, the
   script says so and the `.bak` copies are the rollback: copy
   them back and restart the service.
