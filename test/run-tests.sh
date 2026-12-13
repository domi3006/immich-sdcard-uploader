#!/usr/bin/env bash
# Baut den Uploader-Container und testet ihn gegen Mock-Immich v2 und v3 (+ Passwortschutz).
set -euo pipefail
cd "$(dirname "$0")"
[ "${SKIP_BUILD:-}" = 1 ] || ./build-image.sh >/dev/null
run() {
  export MOCK_MAJOR=$1 APP_PASSWORD=$2
  docker compose -f docker-compose.test.yml up -d --force-recreate --wait >/dev/null
  local cid ip
  cid=$(docker compose -f docker-compose.test.yml ps -q sd-uploader)
  ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$cid")
  APP_URL=http://localhost:3000/ LAN_URL="http://$ip:3000/" MOCK_URL=http://localhost:2283 node e2e.js || rc=$?
  docker compose -f docker-compose.test.yml logs sd-uploader | tail -n 5
  return ${rc:-0}
}
trap "docker compose -f docker-compose.test.yml down -v >/dev/null 2>&1; docker compose -f docker-compose.oidc.yml down -v >/dev/null 2>&1" EXIT
run 3 ""
run 2 ""
run 3 "geheim123"
docker compose -f docker-compose.test.yml down -v >/dev/null 2>&1

# Mehrbenutzer mit Mock-OIDC (schnell, ohne authentik)
O=docker-compose.oidc.yml
docker compose -f $O up -d --wait >/dev/null
COMPOSE_FILE=$O APP_URL=http://localhost:3001 IDP=mock IDP_HOST=oidc node e2e-oidc.js || rc=$?
docker compose -f $O down -v >/dev/null 2>&1
exit ${rc:-0}
