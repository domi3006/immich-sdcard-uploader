
# ---------- Sicherheits-Patch (angehängt von .github/workflows/patch-release.yml) ----------
# Spielt die aktuellen Debian-Sicherheitsupdates ein und entfernt pip – auch für Releases,
# deren Dockerfile das selbst noch nicht kann. Der Code des Releases bleibt unverändert.
USER root
ARG SECURITY_UPDATES=yes
RUN if [ "$SECURITY_UPDATES" != none ]; then \
      apt-get update --error-on=any \
      && apt-get upgrade -y --no-install-recommends \
      && rm -rf /var/lib/apt/lists/*; \
    fi \
 && (python -m pip uninstall -y pip >/dev/null 2>&1 || true)
USER app
