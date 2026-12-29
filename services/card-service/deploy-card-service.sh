#!/usr/bin/env bash
# Deploy the card service from this repo to the bot VM.
#
# The repo copies (card_service.py, panel/, board_card_handler.py
# beside this script) are the source of truth. The live home is
# /opt/oath-forsaken-bot/services/card-service/ on the bot VM
# under oathforsaken-cards.service (moved there Dec 22, 2026; the
# old website-folder copy stays as the fallback).
#
# Steps: back up the outgoing live files to dated .bak copies in
# the live home, copy the repo files over, restart the service,
# then verify with real renders (lore, total, and board cards
# must each come back as a PNG). See README.md in this folder.
set -euo pipefail

VM_USER="ubuntu"
# No committed default: the production host address is supplied by
# the operator through the environment, never written into this repo.
VM_HOST="${CARD_SERVICE_HOST:-}"
if [ -z "$VM_HOST" ]; then
  echo "CARD_SERVICE_HOST is not set: set it to the card service host address and re-run." >&2
  exit 1
fi
SSH_KEY="$HOME/.ssh/oathbreakers/vm.key"
KNOWN_HOSTS="$HOME/.ssh/oathbreakers/known_hosts"
LIVE_HOME="/opt/oath-forsaken-bot/services/card-service"
SERVICE="oathforsaken-cards.service"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

SSH_OPTS=(-i "$SSH_KEY" -o "UserKnownHostsFile=$KNOWN_HOSTS")
STAMP="$(date +%Y%m%d-%H%M%S)"

echo "Backing up the live files with stamp ${STAMP}"
ssh "${SSH_OPTS[@]}" "${VM_USER}@${VM_HOST}" \
  "sudo cp '${LIVE_HOME}/card_service.py' '${LIVE_HOME}/card_service.py.bak-${STAMP}' && sudo cp '${LIVE_HOME}/board_card_handler.py' '${LIVE_HOME}/board_card_handler.py.bak-${STAMP}' && sudo cp -a '${LIVE_HOME}/panel' '${LIVE_HOME}/panel.bak-${STAMP}' && (sudo cp '${LIVE_HOME}/test_poster.py' '${LIVE_HOME}/test_poster.py.bak-${STAMP}' 2>/dev/null || true)"

echo "Copying the repo files to ${VM_HOST}:${LIVE_HOME}"
scp "${SSH_OPTS[@]}" "$SCRIPT_DIR/card_service.py" "$SCRIPT_DIR/board_card_handler.py" "$SCRIPT_DIR/test_poster.py" "${VM_USER}@${VM_HOST}:/tmp/"
scp -r "${SSH_OPTS[@]}" "$SCRIPT_DIR/panel" "${VM_USER}@${VM_HOST}:/tmp/card-panel-new"
ssh "${SSH_OPTS[@]}" "${VM_USER}@${VM_HOST}" \
  "sudo mv /tmp/card_service.py /tmp/board_card_handler.py /tmp/test_poster.py '${LIVE_HOME}/' && sudo rm -rf '${LIVE_HOME}/panel' && sudo mv /tmp/card-panel-new '${LIVE_HOME}/panel' && sudo chown -R clan-cards:clan-cards '${LIVE_HOME}'"

echo "Restarting ${SERVICE}"
ssh "${SSH_OPTS[@]}" "${VM_USER}@${VM_HOST}" \
  "sudo systemctl restart '${SERVICE}'"

echo "Verifying with renders"
ssh "${SSH_OPTS[@]}" "${VM_USER}@${VM_HOST}" '
  render() {
    out="$(mktemp)"
    code="$(curl -s -o "$out" -w "%{http_code}" -X POST "http://127.0.0.1:8902$1" \
      -H "Content-Type: application/json" -d "$2" || true)"
    magic="$(head -c 4 "$out" | od -An -tx1 | tr -d " \n")"
    rm -f "$out"
    [ "$code" = "200" ] && [ "$magic" = "89504e47" ]
  }
  ok=0
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if render /api/cards/lore "{\"title\":\"Deploy check\",\"text\":\"Card service render check.\"}" \
       && render /api/cards/total "{\"levels\":[50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50,50],\"total\":1200}" \
       && render /api/cards/board "{\"title\":\"Deploy check\",\"rsn\":\"Tester\",\"done\":0,\"total\":1,\"cols\":5,\"goal\":null,\"tiles\":[{\"label\":\"Tile\",\"detail\":\"\",\"pct\":0,\"done\":false,\"icon\":null,\"letter\":\"T\"}]}"; then
      ok=1; break
    fi
    sleep 1
  done
  if [ "$ok" != "1" ]; then
    echo "render check failed: lore/total/board did not all return PNGs" >&2
    exit 1
  fi
  echo "render checks ok (lore, total, board PNGs returned)"
'

echo "Running the poster guard against the deployed service"
ssh "${SSH_OPTS[@]}" "${VM_USER}@${VM_HOST}" \
  "cd '${LIVE_HOME}' && sudo -u clan-cards env CARD_ASSETS='${LIVE_HOME}/assets' python3 test_poster.py"

echo "Done. The previous live files are kept in ${LIVE_HOME} with the .bak-${STAMP} stamp."
