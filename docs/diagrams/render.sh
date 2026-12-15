#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Dominik Laton
# SPDX-License-Identifier: MIT
# Renders every Mermaid source (*.mmd) in this folder to a PNG next to it.
# The PNGs are committed because not every Markdown viewer (e.g. the GitHub
# mobile app) renders Mermaid. Run after changing a .mmd file.
#
# Optional: CHROME=/path/to/chrome to use an existing Chrome/Chromium.
set -euo pipefail
cd "$(dirname "$0")"
cfg=$(mktemp); trap 'rm -f "$cfg"' EXIT
if [ -n "${CHROME:-}" ]; then
  printf '{"executablePath":"%s","args":["--no-sandbox","--headless"]}' "$CHROME" > "$cfg"
else
  echo '{"args":["--no-sandbox"]}' > "$cfg"
fi
for f in *.mmd; do
  npx --yes @mermaid-js/mermaid-cli@12.2.0 -p "$cfg" -i "$f" -o "${f%.mmd}.png" -s 2 -b white
done
