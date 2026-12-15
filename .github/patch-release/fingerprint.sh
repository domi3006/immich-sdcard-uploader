#!/usr/bin/env bash
# Gibt den Paketstand eines Images aus (Python-Version, Debian- und Python-Pakete), sortiert.
# Unterscheidet sich der Stand zweier Images, gibt es neue Updates.
set -euo pipefail
docker run --rm --entrypoint sh "$1" -c '
  python -V 2>&1
  dpkg-query -W -f "deb:\${Package} \${Version}\n"
  python -c "import importlib.metadata as m; [print(\"py:\" + d.metadata[\"Name\"].lower(), d.version) for d in m.distributions()]"
' | sort -u
