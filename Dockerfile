# syntax=docker/dockerfile:1
# SPDX-FileCopyrightText: 2026 Dominik Laton
# SPDX-License-Identifier: MIT
# ---------- 1. build the React user interface ----------
FROM --platform=$BUILDPLATFORM node:22-alpine AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
# Optional CA certificate for builds behind a TLS proxy: --secret id=ca_bundle,src=…
RUN --mount=type=secret,id=ca_bundle,required=false \
    if [ -s /run/secrets/ca_bundle ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca_bundle; fi; \
    npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

# ---------- 2. Python runtime ----------
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 \
    PORT=3000 DATA_DIR=/data STATIC_DIR=/app/static
WORKDIR /app
COPY backend/requirements.txt ./
# When the value changes (CI: the current date), the next step runs again despite the build cache.
# "none" skips the updates (only for environments without access to deb.debian.org).
ARG SECURITY_UPDATES=yes
# Apply the base image's security updates (e.g. glibc, OpenSSL), even if the official image has
# not been rebuilt yet. pip is removed after the installation: it is not needed at runtime, which
# also removes its vulnerabilities from the final image.
RUN --mount=type=secret,id=ca_bundle,required=false \
    if [ -s /run/secrets/ca_bundle ]; then export PIP_CERT=/run/secrets/ca_bundle; fi; \
    if [ "$SECURITY_UPDATES" != none ]; then \
      apt-get update --error-on=any \
      && apt-get upgrade -y --no-install-recommends \
      && rm -rf /var/lib/apt/lists/*; \
    fi \
 && pip install --no-compile -r requirements.txt \
 && pip uninstall -y pip \
 && useradd --system --uid 1000 --home /app app \
 && mkdir -p /data && chown app:app /data
COPY backend/sdu ./sdu
COPY --from=web /web/dist ./static
VOLUME /data
USER app
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD python -c "import os,urllib.request,ssl; s='https' if os.environ.get('TLS_CERT_FILE') else 'http'; urllib.request.urlopen(f'{s}://127.0.0.1:{os.environ[\"PORT\"]}/healthz', timeout=4, context=ssl._create_unverified_context())" || exit 1
CMD ["python", "-m", "sdu"]
