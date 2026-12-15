# syntax=docker/dockerfile:1
# ---------- 1. React-Oberfläche bauen ----------
FROM --platform=$BUILDPLATFORM node:22-alpine AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
# Optionales CA-Zertifikat für Builds hinter einem TLS-Proxy: --secret id=ca_bundle,src=…
RUN --mount=type=secret,id=ca_bundle,required=false \
    if [ -s /run/secrets/ca_bundle ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca_bundle; fi; \
    npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

# ---------- 2. Python-Laufzeit ----------
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 \
    PORT=3000 DATA_DIR=/data STATIC_DIR=/app/static
WORKDIR /app
COPY backend/requirements.txt ./
# Wechselt der Wert (CI: Tagesdatum), läuft der folgende Schritt trotz Build-Cache neu.
# "none" überspringt die Updates (nur für Umgebungen ohne Zugriff auf deb.debian.org).
ARG SECURITY_UPDATES=yes
# Sicherheitsupdates des Basis-Images einspielen (z. B. glibc, OpenSSL), auch wenn das offizielle
# Image noch nicht neu gebaut wurde. pip wird nach der Installation entfernt: zur Laufzeit nicht
# gebraucht, und damit entfallen auch dessen Schwachstellen im fertigen Image.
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
