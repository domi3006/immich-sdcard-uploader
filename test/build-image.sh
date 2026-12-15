#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Dominik Laton
# SPDX-License-Identifier: MIT
# Builds the uploader image once for all test runs (tag: sd-uploader:test).
# Behind a TLS proxy: CA_BUNDLE=/path/to/ca.crt ./build-image.sh
set -euo pipefail
cd "$(dirname "$0")/.."
args=()
if [ -n "${CA_BUNDLE:-}" ]; then args+=(--secret "id=ca_bundle,src=$CA_BUNDLE"); fi
# Re-apply the base image's security updates once a day (see Dockerfile);
# SECURITY_UPDATES=none skips them when deb.debian.org is not reachable
args+=(--build-arg "SECURITY_UPDATES=${SECURITY_UPDATES:-$(date +%F)}")
docker build "${args[@]}" -t "${SDU_IMAGE:-sd-uploader:test}" .
