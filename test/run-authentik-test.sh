#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Dominik Laton
# SPDX-License-Identifier: MIT
# Integration test against a REAL authentik (starts postgres, redis, authentik, mocks, uploader).
set -euo pipefail
cd "$(dirname "$0")"
[ "${SKIP_BUILD:-}" = 1 ] || ./build-image.sh >/dev/null
F=docker-compose.authentik.yml
trap 'docker compose -f $F down -v >/dev/null 2>&1' EXIT
docker compose -f $F up -d >/dev/null
echo "Waiting for authentik …"
for i in $(seq 1 90); do [ "$(curl -s -o /dev/null -w '%{http_code}' http://localhost:9000/-/health/ready/)" = 200 ] && break; sleep 5; done
node authentik-setup.js
APP_URL=http://localhost:3002 IDP=authentik IDP_HOST=authentik PASSWORD='Test-Passw0rt!' COMPOSE_FILE=$F node e2e-oidc.js
