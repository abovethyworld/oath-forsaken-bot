# The Box — scrapped and inactive pieces

Everything in this branch is OFF. Nothing here runs. It is kept so
nothing is ever lost, per the owner's archive-never-delete rule
(Dec 22, 2026 cleanup).

Boxed from main on Dec 22, 2026:
- src/tickets-archive.js — the old ticket engine, retired Dec 20, 2026
  when Contact Staff moved to the conversation engine. Was already
  unwired on main; moved here so main only holds live code.
- src/modmail-archive.js — the old /modmail command handler, retired
  Dec 19, 2026. Same story.

Boxed from main on Dec 24, 2026 (55 files, the Dec 24, 2026 repo
inventory; the owner's ruling: box all 55):
- assets/countdown/ (19 files) — the pre-rendered launch countdown
  banners. The module that posted them was deleted Dec 15, 2026;
  nothing on main reads the folder.
- tools/one-shot/ (9 files) — one-time setup, backfill, role
  assembly, and emoji upload scripts, each already run.
- assets/boss-icons/ (20 files) — the boss-icon set only the
  one-shot scripts read; the runtime reads its boss icons from
  assets/party-board/boss-icons/ instead.
- tools/migrate-to-sqlite.js — the Stage 5 one-shot migrator; the
  migration already ran.
- tools/export-from-sqlite.js — the rollback exporter built for the
  first 24h after the Stage 5 flip; that window has closed.
- tools/sim-tenure.js — the Nov 5, 2026 membership and tenure rework
  simulators; the rework shipped.
- tools/warm-item-icons.js — a manual icon warmer nothing runs.
- tools/vm-emoji-upload.py — a by-hand bulk emoji uploader for the
  server host; nothing invokes it.
- tools/vm-update-embeds.py — a by-hand embed updater for the server
  host; nothing invokes it.
- tools/test-bounty-verify.js — an offline bounty-proof smoke test
  the suite runner never called.

Boxed from main on Dec 27, 2026:
- src/modmail-archive.js (new section) — the legacy modmail lane's
  dormant start copies, handleModmailSelect and handleModmailModal
  out of src/conversations/modmail.js. No live route reached them
  since the pick moved to the conversation engine's confirm door
  on Dec 26, 2026; the live start flow is the engine's, covered in
  test/conversations-tests.js on main.
- test/modmail-dormant-archive-tests.js — the test cases that
  exercised those copies (out of modmail-picker-tests,
  modmail-repair-tests, and modmail-session2-tests on main),
  boxed with them as the record of what the copies did.

Boxed from main on Dec 28, 2026 (branch box/bounty-modal-20261228,
off box/modmail-dormant-20261227):
- src/owner-controls-archive.js — the Owner Controls bounty modal,
  buildBountyModal and handleOwnerControlsModal (the octl:bounty
  typed form) out of src/staff/owner-controls.js, with the three
  TEXT lines and the PROOF_TYPES list it used. The owner ruled
  the typed form out ("I hate forms"); posting contracts moved
  to the Bounty Controls panel's pickers on main the same day,
  and the Owner Controls Bounty button became a link to that
  panel.
- test/bounty-modal-archive-tests.js — the test cases that
  exercised the form (out of owner-controls-tests and
  modal-label-tests on main), boxed with it as the record of
  what the form did.

Still on main on purpose (look dead, are not):
- src/wrapped-demo.js — the live recap deck borrows its comp reader.
- src/teams.js — retired team panel, but the file carries the RSN link
  store half the bot imports.
- src/needs-attention.js — panel retired, but the Staff Hub reads its
  queue math. Only its empty job slot came off main.
- src/plugin-connect.js — switched off by flag, but the website still
  reads its code store.
