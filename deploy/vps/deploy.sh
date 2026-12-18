#!/usr/bin/env bash
# Builds and starts the board on a server over SSH: deploy/vps/deploy.sh <ssh-host> [folder]
# The folder (~/projects/boardchief by default) holds compose.yaml, .env, data/ and app/.
set -euo pipefail
HOST="${1:?Usage: deploy/vps/deploy.sh <ssh-host> [folder]}"
DEST="projects/${2:-boardchief}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ssh "$HOST" "mkdir -p $DEST/app $DEST/data"
rsync -az --delete --exclude .git --exclude node_modules --exclude dist --exclude data "$ROOT/" "$HOST:$DEST/app/"
rsync -az "$ROOT/deploy/vps/compose.yaml" "$HOST:$DEST/compose.yaml"
ssh "$HOST" "cd $DEST && test -f .env || { echo 'Missing $DEST/.env (see app/deploy/vps/env.example)'; exit 1; }; docker compose up -d --build && docker compose ps"
