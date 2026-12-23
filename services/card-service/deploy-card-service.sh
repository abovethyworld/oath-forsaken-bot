#!/usr/bin/env bash
# Deploy the card service from this repo to the bot VM.
#
# The repo copy (card_service.py beside this script) is the source
# of truth. The live file runs at /var/www/oathforsaken/tools/
# card_service.py on the bot VM under oathforsaken-cards.service.
#
# Steps: back up the outgoing live file to a dated .bak beside it,
# copy the repo file over the live path, restart the service, then
# verify with a real render (a small /lore card must come back as
# a PNG). See README.md in this folder for the full picture.
set -euo pipefail

VM_USER="ubuntu"
VM_HOST="151.145.33.218"
SSH_KEY="$HOME/.ssh/oathbreakers/vm.key"
KNOWN_HOSTS="$HOME/.ssh/oathbreakers/known_hosts"
LIVE_PATH="/var/www/oathforsaken/tools/card_service.py"
SERVICE="oathforsaken-cards.service"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SOURCE_FILE="$SCRIPT_DIR/card_service.py"

SSH_OPTS=(-i "$SSH_KEY" -o "UserKnownHostsFile=$KNOWN_HOSTS")
STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP_PATH="${LIVE_PATH}.bak-${STAMP}"

echo "Backing up the live file to ${BACKUP_PATH}"
ssh "${SSH_OPTS[@]}" "${VM_USER}@${VM_HOST}" \
  "cp '${LIVE_PATH}' '${BACKUP_PATH}'"

echo "Copying the repo file to ${VM_HOST}:${LIVE_PATH}"
scp "${SSH_OPTS[@]}" "$SOURCE_FILE" "${VM_USER}@${VM_HOST}:${LIVE_PATH}"

echo "Restarting ${SERVICE}"
ssh "${SSH_OPTS[@]}" "${VM_USER}@${VM_HOST}" \
  "sudo systemctl restart '${SERVICE}'"

echo "Verifying with a render"
ssh "${SSH_OPTS[@]}" "${VM_USER}@${VM_HOST}" '
  out="$(mktemp)"
  trap "rm -f \"$out\"" EXIT
  magic=""
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if curl -sS -X POST "http://127.0.0.1:8902/lore" \
        -H "Content-Type: application/json" \
        -d "{\"title\":\"Deploy check\",\"text\":\"Card service render check.\"}" \
        -o "$out" 2>/dev/null; then
      magic="$(head -c 4 "$out" | od -An -tx1 | tr -d " \n")"
      [ "$magic" = "89504e47" ] && break
    fi
    sleep 1
  done
  if [ "$magic" != "89504e47" ]; then
    echo "render check failed: the service did not return a PNG" >&2
    exit 1
  fi
  echo "render check ok (PNG returned)"
'

echo "Done. The previous live file is kept at ${BACKUP_PATH}"
