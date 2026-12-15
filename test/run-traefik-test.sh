#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Dominik Laton
# SPDX-License-Identifier: MIT
# Checks the Traefik examples from deploy/traefik/ with a real Traefik v3:
#  - variant Docker labels    -> http://labels.localhost:8080/
#  - variant dynamic file     -> http://file.localhost:8080/
# The example files are adapted only minimally (host name, entrypoint without TLS, test image).
# Additionally: a slow upload (> 60 s) works with readTimeout 0 and fails with the Traefik default.
set -euo pipefail
cd "$(dirname "$0")"
[ "${SKIP_BUILD:-}" = 1 ] || ./build-image.sh >/dev/null
W=$(mktemp -d)
NET=sdu_traefik_test
P=sdu-traefik-test
cleanup() {
  docker compose -p $P -f "$W/labels.yml" -f "$W/stack.yml" down -v >/dev/null 2>&1 || true
  docker network rm $NET >/dev/null 2>&1 || true
  rm -rf "$W"
}
trap cleanup EXIT
docker network create $NET >/dev/null

# --- take over the examples and adapt them for the test
python3 - "$W" "$NET" <<'PY'
import re, sys
w, net = sys.argv[1], sys.argv[2]
src = '../deploy/traefik/'
lab = open(src + 'docker-compose.labels.yml').read()
lab = lab.replace('Host(`sd.example.com`)', 'Host(`labels.localhost`)')
lab = lab.replace('entrypoints=websecure', 'entrypoints=web,slow')
lab = re.sub(r'\n\s+- traefik\.http\.routers\.sd-uploader\.tls[^\n]*', '', lab)
lab = lab.replace('ghcr.io/domi3006/immich-sdcard-uploader:latest', '${SDU_IMAGE:-sd-uploader:test}')
lab = lab.replace('traefik.docker.network=proxy', f'traefik.docker.network={net}')
lab = lab.replace('container_name: immich_sd_uploader', 'container_name: sdu_labels')
lab = re.sub(r'networks:\n  proxy:\n    external: true', f'networks:\n  proxy:\n    external: true\n    name: {net}', lab)
assert 'tls' not in lab.split('labels:')[1].split('volumes:')[0]
open(f'{w}/labels.yml', 'w').write(lab)

dyn = open(src + 'dynamic/sd-uploader.yml').read()
dyn = dyn.replace('Host(`sd.example.com`)', 'Host(`file.localhost`)')
dyn = dyn.replace('        - websecure\n', '        - web\n        - slow\n')
dyn = re.sub(r'\n      tls:\n        certResolver: letsencrypt', '', dyn)
dyn = dyn.replace('http://immich_sd_uploader:3000', 'http://sdu_file:3000')
open(f'{w}/sd-uploader.yml', 'w').write(dyn)
PY
mkdir "$W/dynamic" && mv "$W/sd-uploader.yml" "$W/dynamic/"
cat > "$W/.env" <<'ENV'
IMMICH_URL=http://immich_server:2283
IMMICH_API_KEY=test-key
ALBUM_PREFIX=camera
ENV
cat > "$W/stack.yml" <<YML
services:
  immich_server:
    image: node:22-alpine
    environment: { MOCK_MAJOR: "3", MOCK_API_KEY: test-key }
    volumes: ["$PWD/mock-immich:/mock:ro"]
    command: ["node", "/mock/server.js"]
    ports: ["2283:2283"]
    networks: [proxy]
  sdu-file:
    image: \${SDU_IMAGE:-sd-uploader:test}
    container_name: sdu_file
    env_file: .env
    networks: [proxy]
  traefik:
    image: \${TRAEFIK_IMAGE:-traefik:v3}
    command:
      - --entrypoints.web.address=:80
      - --entrypoints.web.transport.respondingtimeouts.readtimeout=0
      - --entrypoints.slow.address=:81
      - --providers.docker.exposedbydefault=false
      - --providers.docker.network=$NET
      - --providers.file.directory=/etc/traefik/dynamic
      - --providers.file.watch=true
    ports: ["8080:80", "8081:81"]
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock:ro
      - $W/dynamic:/etc/traefik/dynamic:ro
    networks: [proxy]
YML
cd "$W"
docker compose -p $P -f labels.yml -f stack.yml up -d >/dev/null
cd - >/dev/null

grep -q 'labels.localhost' /etc/hosts 2>/dev/null || { echo '127.0.0.1 labels.localhost file.localhost' >> /etc/hosts 2>/dev/null || true; }
for h in labels file; do
  for i in $(seq 1 60); do
    curl -sf "http://$h.localhost:8080/healthz" >/dev/null && break
    sleep 1
  done
done

rc=0
for h in labels file; do
  [ "${SKIP_E2E:-}" = 1 ] && { curl -sf "http://$h.localhost:8080/app/config" >/dev/null && echo "  ✔ $h: reachable" || { echo "  ✘ $h"; rc=1; }; continue; }
  echo
  echo "=== Traefik, variant $h ==="
  APP_URL="http://$h.localhost:8080/" MOCK_URL=http://localhost:2283 node e2e.js || rc=1
done

# --- slow upload (~80 s) through both entrypoints at the same time
echo
echo "=== Slow upload (~80 s) ==="
head -c 1600000 /dev/urandom > "$W/slow.jpg"
up() {
  curl -s -o /dev/null -w '%{http_code}' --max-time 300 --limit-rate 20k -H 'origin: http://file.localhost:'"$1" \
    -F 'fileCreatedAt=2025-07-14T10:00:00.000Z' -F 'fileModifiedAt=2025-07-14T10:00:00.000Z' -F 'isFavorite=false' \
    -F "assetData=@$W/slow.jpg;filename=SLOW$1.JPG;type=image/jpeg" "http://file.localhost:$1/app/upload" || true
}
up 8080 > "$W/r0" & up 8081 > "$W/r60" & wait
r0=$(cat "$W/r0"); r60=$(cat "$W/r60")
if [ "$r0" = 201 ]; then echo "  ✔ readTimeout 0: slow upload arrived (HTTP $r0)"; else echo "  ✘ readTimeout 0: HTTP $r0"; rc=1; fi
if [ "$r60" != 201 ]; then echo "  ✔ Traefik default (60 s) aborts (HTTP ${r60:-000}) – the note in the docs is needed"; else echo "  ✘ default timeout did not abort"; rc=1; fi
exit $rc
