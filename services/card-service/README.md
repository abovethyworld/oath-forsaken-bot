# Card service

The render engine for every card picture the bot posts: /kc, /clog,
/skills, the compare family, /activity, the bounty poster, the staff
panels (Reminders, WOM Sync, Staff Hub, Needs Attention, Quiet
Roster), and the rest of the routes listed in the file's header.

The bot computes every number itself and POSTs display data as JSON;
this service is a pure renderer with no data access of its own, so
there is one card look across the site and the bot. Every response
is a PNG.

## Where it runs

- Live file: `/var/www/oathforsaken/tools/card_service.py` on the
  bot VM (151.145.33.218), under the `oathforsaken-cards.service`
  systemd unit.
- Binds `127.0.0.1:8902` (stdlib + Pillow). nginx proxies
  `https://oathforsaken.cc/api/cards/` to it.
- Card art and fonts come from the site's asset tree
  (`CARD_ASSETS`, default `/var/www/oathforsaken/assets`); the
  service reads them in place and ships none of its own.

## How the bot calls it

Bot code POSTs JSON to `$CARD_API_URL/<route>` (default
`https://oathforsaken.cc/api/cards`) and attaches the returned PNG
byte for byte. Callers: `src/cards/showoff.js` (`fetchCard`),
`src/cards/activity.js`, `src/staff/staff-card.js`,
`src/staff/quiet-roster.js`, `src/community/bounty.js`,
`src/teams.js`. If the service is down, card commands fall back to
plain embeds.

## This repo copy is the source of truth

`card_service.py` here is byte-identical to the live file. Edit it
here, commit, then deploy. Before this home existed the live file
was kept only on the VM with dated `.bak` backups beside it; those
backups stay on the VM as history, but no change starts there any
more.

## Deploy

Run `deploy-card-service.sh` from this folder (or anywhere; it
finds its own path). It:

1. Backs up the outgoing live file on the VM to a dated `.bak`
   beside it (`card_service.py.bak-YYYYMMDD-HHMMSS`).
2. Copies the repo file over the live path.
3. Restarts `oathforsaken-cards.service`.
4. Verifies with a real render: POSTs a small `/lore` card to the
   service on the VM and checks the answer is a PNG. If the check
   fails, the script says so and the `.bak` is the rollback: copy
   it back over the live path and restart the service.
