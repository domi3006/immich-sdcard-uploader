#!/usr/bin/env bash
# Baut das Uploader-Image einmal für alle Testläufe (Tag: sd-uploader:test).
# Hinter einem TLS-Proxy: CA_BUNDLE=/pfad/zum/ca.crt ./build-image.sh
set -euo pipefail
cd "$(dirname "$0")/.."
args=()
if [ -n "${CA_BUNDLE:-}" ]; then args+=(--secret "id=ca_bundle,src=$CA_BUNDLE"); fi
# Sicherheitsupdates des Basis-Images einmal pro Tag neu einspielen (siehe Dockerfile);
# SECURITY_UPDATES=none überspringt sie, wenn deb.debian.org nicht erreichbar ist
args+=(--build-arg "SECURITY_UPDATES=${SECURITY_UPDATES:-$(date +%F)}")
docker build "${args[@]}" -t "${SDU_IMAGE:-sd-uploader:test}" .
