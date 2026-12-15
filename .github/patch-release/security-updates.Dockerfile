
# SPDX-FileCopyrightText: 2026 Dominik Laton
# SPDX-License-Identifier: MIT
# ---------- security patch (appended by .github/workflows/patch-release.yml) ----------
# Applies the current Debian security updates and removes pip – also for releases whose
# Dockerfile cannot do that itself yet. The release's code stays unchanged.
USER root
ARG SECURITY_UPDATES=yes
RUN if [ "$SECURITY_UPDATES" != none ]; then \
      apt-get update --error-on=any \
      && apt-get upgrade -y --no-install-recommends \
      && rm -rf /var/lib/apt/lists/*; \
    fi \
 && (python -m pip uninstall -y pip >/dev/null 2>&1 || true)
USER app
