#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Dominik Laton
# SPDX-License-Identifier: MIT
# Integration test against a REAL Immich (+ mock OIDC). Requires Docker, Node + Playwright, Python with Pillow + piexif, ffmpeg.
set -euo pipefail
cd "$(dirname "$0")"
[ "${SKIP_BUILD:-}" = 1 ] || ./build-image.sh >/dev/null
F=docker-compose.immich.yml
CARD=$(mktemp -d)
cleanup() {
  rc=$?
  if [ $rc -ne 0 ]; then
    echo "--- Failed (rc=$rc): container status and logs ---"
    docker compose -f $F ps -a || true
    docker compose -f $F logs --tail 60 || true
  fi
  docker compose -f $F down -v >/dev/null 2>&1
  rm -rf "$CARD"
}
trap cleanup EXIT
docker compose -f $F down -v >/dev/null 2>&1 || true
docker compose -f $F up -d >/dev/null
TZ=Europe/Berlin python3 make-card.py "$CARD" >/dev/null
echo "Waiting for Immich (the first start with database migration takes a while) …"
KEYS=$(node immich-setup.js)
for i in $(seq 1 30); do curl -sf http://localhost:3001/healthz >/dev/null && break; sleep 2; done
KEYS="$KEYS" CARD="$CARD" APP_URL=http://localhost:3001 IMMICH=http://localhost:2283 node e2e-immich.js
