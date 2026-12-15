#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Dominik Laton
# SPDX-License-Identifier: MIT
# Prints the package state of an image (Python version, Debian and Python packages), sorted.
# If the state of two images differs, there are new updates.
set -euo pipefail
docker run --rm --entrypoint sh "$1" -c '
  python -V 2>&1
  dpkg-query -W -f "deb:\${Package} \${Version}\n"
  python -c "import importlib.metadata as m; [print(\"py:\" + d.metadata[\"Name\"].lower(), d.version) for d in m.distributions()]"
' | sort -u
