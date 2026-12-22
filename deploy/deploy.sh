#!/usr/bin/env bash
# Run on your computer: bash deploy/deploy.sh root@srvNN.mikr.us 10123
# Sends the application (never data/) and runs deploy-local.sh on the server.
set -euo pipefail
target=${1:?Podaj cel, np. root@srv20.mikr.us}
port=${2:?Podaj port SSH, np. 10123}
cd "$(dirname "$0")/.."

tar -cz --exclude=__pycache__ start.py studio web deploy/deploy-local.sh |
  ssh -p "$port" "$target" '
set -e
new=$(mktemp -d)
trap "rm -rf \"$new\"" EXIT
tar -xz --no-same-owner -C "$new"
bash "$new/deploy/deploy-local.sh"
'
