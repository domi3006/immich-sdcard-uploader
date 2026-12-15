# Contributing and development

Technical documentation for everyone working on the code. Setup and usage for end users are
described in the [README](README.md).

## Architecture

One container with a **React user interface** (Vite) and a **Python backend** (Starlette/uvicorn,
httpx).

![System overview](docs/diagrams/architecture.png)

- **Browser:** reads the SD card (File System Access API or `<input type=file>`), shows the
  preview and drives matching, upload, stacks and albums (`web/src/lib/controller.js`).
- **Backend:** sign-in (OIDC), user settings and a thin proxy to Immich under `/app/*`. The API
  key never leaves the server. Uploads are streamed to Immich 1:1 without buffering.
- **Docker:** multi-stage build (`node:22-alpine` builds the frontend, `python:3.12-slim` runs it).

### Module dependencies

Frontend (`web/src`): the components only talk to the controller and the stores; all access to
the SD card, the backend and the worker goes through `lib/`. The edges from the components to
`lib/store.js` are left out for readability.

![Frontend module dependencies](docs/diagrams/frontend-modules.png)

Backend (`backend/sdu`):

![Backend module dependencies](docs/diagrams/backend-modules.png)

### Backend endpoints

| Endpoint | Purpose |
|---|---|
| `GET /app/me`, `GET /app/config` | User, Immich version, album prefix |
| `PUT /app/settings`, `DELETE /app/settings` | Save (after a connection test) or delete the user's Immich settings (multi-user only) |
| `POST /app/known` | Quick check: file name + size against Immich's metadata search |
| `POST /app/check` | Check by SHA-1 (`bulk-upload-check`), fallback for `/app/known` |
| `POST /app/upload` | Upload, streamed to `POST /api/assets` |
| `POST /app/stack` | Stack RAW+JPG (`POST /stacks`, on 404 fallback to `PUT /assets` with `stackParentId`) |
| `POST /app/album` | Create an album or add assets |
| `/auth/*` | OIDC login, callback, logout |
| `GET /healthz` | Health check |

## Technical details

### Flow at a glance

From choosing the card to the finished albums:

![Upload flow](docs/diagrams/upload-flow.png)

Sign-in in multi-user mode:

![Sign-in flow](docs/diagrams/sign-in-flow.png)

### Reading the SD card

On Android the card sits behind the Storage Access Framework: every file access costs a fixed
delay, regardless of the amount of data. With thousands of files the number of accesses
therefore determines the duration, not the bandwidth.

- **Folder scan** (`lib/files.js`): `getFile()` per folder with 8 parallel accesses.
- **Capture dates** (`lib/scan.js`, `lib/exif.js`): 8 parallel accesses. Only the first 72 KB
  are read (a JPEG APP1 segment is at most 64 KB, Sony ARW files have their headers at the
  start), if needed once up to 512 KB.
- **RAW+JPG** with the same name in the same folder form one shot. Only the JPG is read; the ARW
  takes over date and camera (without the preview image, whose bytes belong to the other file).
  The ARW is only read if the JPG has no EXIF date.
- Without an EXIF date the file date is used and passed to Immich as "camera time" without a
  time zone.
- The log shows the duration of scanning and reading as well as the number of files opened.

### Thumbnails

`lib/thumbs.js` does not decode images:

- Photos: the preview JPEG embedded by the camera (only its byte range, a few KB), rotated via
  CSS according to the EXIF orientation.
- Videos: Sony's `PRIVATE/M4ROOT/THMBNL/<clip>T01.JPG` (shown, not uploaded).
- Only if neither exists: downscaling via `createImageBitmap`.
- Loading starts only when the tile becomes visible (IntersectionObserver), at most 3 at a time.

### Matching with Immich

1. **Quick check** (`/app/known`): the backend queries `POST /search/metadata` for the capture
   days ±1 day (adjacent days merged, 1000 assets per page, with `withExif` and `withDeleted`)
   and compares `originalFileName` + `exifInfo.fileSizeInByte`. The files are not read for
   this. Files not found count as new; if Immich has them after all (e.g. renamed),
   `POST /assets` reports `duplicate` on upload.
2. **Fallback** (search not possible, e.g. API key without `asset.read`): SHA-1 of every file in a
   web worker (`crypto.subtle`, a JS implementation without a secure context), then
   `bulk-upload-check`. Checksums are cached in `localStorage`.

### Upload, stacks and albums

- 2 parallel uploads, up to 3 attempts. The backend streams with timeouts
  `connect=30 s, write=120 s, read=300 s`; if Immich drops the connection, it answers with 502.
- Immich ≤ v2 needs `deviceAssetId`/`deviceId`, from v3 on these fields are forbidden – the app
  detects the version via `/server/version`.
- After the upload, RAW+JPG are stacked (JPG first = cover). Only one file per shot goes into the
  album, preferably the JPG.

### User interface

React is the only runtime dependency. The file list lives outside React in small stores
(`lib/store.js`, `useSyncExternalStore`); memoized tiles, a throttled progress display (80 ms)
and `content-visibility` keep thousands of tiles smooth. The rules from
`.claude/skills/vercel-react-best-practices` apply to new code.

## Local development

```bash
cd backend && pip install -r requirements-dev.txt
IMMICH_URL=… IMMICH_API_KEY=… python -m sdu     # port 3000
cd web && npm install && npm run dev            # Vite forwards /app and /auth to the backend
```

## Tests

| Script | What |
|---|---|
| `backend`: `python -m pytest` | All endpoints against a simulated Immich, encryption/sessions compatible with the Node.js version, URL validation |
| `web`: `npm test` | EXIF reader, parallel reading, folder scan, time ranges for the quick check |
| `test/run-tests.sh` | Container + Playwright (**Android/Pixel 7 emulation**) against a mock Immich (v2 and v3, following the OpenAPI spec): single user, password protection, multi-user with mock OIDC, checksum fallback |
| `test/run-immich-test.sh` | **Real Immich** (server, Postgres, Redis) with a simulated a6000 card (3 days, RAW+JPG, picture without EXIF, video): preview, partial import, quick check, stacks, album names. Needs Python with Pillow + piexif and ffmpeg |
| `test/run-traefik-test.sh` | **Real Traefik v3** with both examples from `deploy/traefik/`; checks that a slow upload (> 60 s) only succeeds with `readTimeout: 0` (`SKIP_E2E=1` for a quick run) |
| `test/run-authentik-test.sh` | **Real authentik**: provider, groups, users via API; complete login/logout and user settings |

```bash
cd test && ./run-tests.sh && ./run-immich-test.sh && ./run-authentik-test.sh   # Docker, Node 20+, Playwright
```

The scripts build the image once via `test/build-image.sh` (`SKIP_BUILD=1` uses an existing
one). Behind a TLS proxy: `CA_BUNDLE=/path/ca.crt ./build-image.sh`.
`SCREENSHOT=1 ./run-immich-test.sh` renews the README's preview image `docs/screen-preview.png`.

The diagrams in this file are rendered from the Mermaid sources in `docs/diagrams/*.mmd`. After
changing a source, run `docs/diagrams/render.sh` and commit the updated PNG together with it
(the PNGs are committed because not every Markdown viewer, e.g. the GitHub mobile app, renders
Mermaid).

## Contributions: pull requests only

- `main` is protected, direct pushes are blocked (for admins as well).
- Changes go through a dedicated branch and a pull request against `main`; related commits may
  be bundled in one pull request (see [Commits](#commits)).
- Merging is only possible when **all tests** are green and the branch is based on the current
  `main`. The history stays linear: "Rebase and merge" only.
- All text in the repository (documentation, comments, commit messages, pull requests) is
  written in English.

### Commits

- **Small:** every commit is a self-contained change after which build and tests are green. This
  keeps `git bisect` possible. A task may consist of several commits.
- **Revertable:** every commit can be undone on its own with `git revert` without breaking other
  parts. Changes that touch several places are split into steps that each work on their own
  (e.g. introduce the new code first, then switch over, then remove the old code).
- **Message in English, past tense**, prefixed with a name scope from the path: folder,
  subfolder if any, and file or area without extension, each separated by `: `.

```text
web: src: lib: scan: added parallel reading of capture dates
backend: sdu: immich: fixed album lookup for empty names
.github: workflows: docker: added weekly rebuild
README: added setup section for Traefik
```

  If a commit touches several areas, their common parent folder comes first
  (e.g. `web: src: …`); if there is none, the change usually belongs in several commits.

## CI and Docker image

`.github/workflows/docker.yml` runs all tests on every push and pull request (unit tests, E2E with
mock Immich, real Immich, real authentik, Traefik) and then builds the image for `linux/amd64`
and `linux/arm64`. On pushes to `main` and tags `v*` it is published to
`ghcr.io/domi3006/immich-sdcard-uploader` (`latest`, version number, `sha-…`). Pull requests are
only built.

![CI and releases](docs/diagrams/ci-and-releases.png)

A new GHCR package is private at first: set it to "Public" under *GitHub → Packages → Package
settings*.

## Security scan

`.github/workflows/security.yml` runs on every pull request, on `main` and daily:

- `pip-audit` for `backend/requirements*.txt`, `npm audit --audit-level=moderate` for `web/`
- Trivy for the built image: fails on **fixable** HIGH/CRITICAL findings; the run summary lists
  all HIGH/CRITICAL findings, including those without an available fix.

The Dockerfile installs the security updates of the Debian base image during the build
(`ARG SECURITY_UPDATES`, in CI the current date, so the build cache renews the step daily; if
`apt-get update` fails, the build fails). `pip` is removed from the image afterwards.
`docker.yml` additionally rebuilds `latest` weekly, `patch-release.yml` the releases
(see [Automatic security patches](#automatic-security-patches)). Without access to
`deb.debian.org`: `SECURITY_UPDATES=none ./build-image.sh`.

## Releases

Version numbers follow [Semantic Versioning](https://semver.org/): `vMAJOR.MINOR.PATCH`.
PATCH = bug fixes, MINOR = new features without required changes, MAJOR = changes that require
an adjustment of the setup (possible at any time with `0.x`).

1. Update `version` in `web/package.json` (and `package-lock.json`) via a pull request.
2. GitHub → *Releases → Draft a new release* → new tag `vX.Y.Z` on `main`.
3. The tag starts the workflow; after green tests the images `X.Y.Z`, `X.Y` and `X` appear
   (`X` only from 1.0 on; it is skipped for `0.x`).

### Automatic security patches

`.github/workflows/patch-release.yml` runs on Mondays:

1. Takes the newest release `vX.Y.Z` and rebuilds **its code**; for this,
   `.github/patch-release/security-updates.Dockerfile` is appended to the Dockerfile (Debian
   updates, removing pip) – so it works for older releases as well.
2. Compares the package state (`.github/patch-release/fingerprint.sh`) with the published image
   `X.Y.Z`. Without changes the run ends.
3. Otherwise: Trivy check, all E2E tests of the release with the new image, then images
   `X.Y.(Z+1)`, `X.Y` and `X`, a git tag and a GitHub release listing the changed packages.

Notes:
- The patch tag points to the same commit as `vX.Y.Z`; `version` in `web/package.json` therefore
  stays at `X.Y.Z` (the code is unchanged after all).
- A manual release afterwards takes the next free number (e.g. `v1.0.2` or `v1.1.0`).
- Start manually: *Actions → Sicherheits-Patch-Release → Run workflow*, with `dry_run` to only
  check. Pull requests that change the workflow run automatically as a dry run.
- The workflow creates tags and releases with the `GITHUB_TOKEN`; on purpose this does not
  trigger the regular Docker workflow (which would overwrite the image without the security
  patch).

## Security

- Login via authorization code flow with PKCE, `state` and `nonce`; ID token checks of `iss`,
  `aud`, `exp`, `nonce`.
- Session as an HMAC-signed `HttpOnly`, `SameSite=Lax` cookie (with `Secure` over HTTPS).
- State-changing requests from foreign origins are rejected.
- API keys are encrypted with AES-256-GCM (`/data/users.json`, mode `600`) and never delivered to
  the browser. Storage format and cookies are compatible with the earlier Node.js version.
- The container runs as an unprivileged user.

## Project structure

```
backend/sdu/app.py        Routes, Immich proxy (upload streaming, quick check), static files
backend/sdu/config.py     Configuration from environment variables
backend/sdu/auth.py       OIDC login and sessions
backend/sdu/store.py      User settings (AES-256-GCM)
backend/sdu/immich.py     Immich API access, connection test
backend/tests/            pytest
web/src/components/       React components (settings, picker, days/tiles, album, progress)
web/src/lib/controller.js Flow: reading, matching, upload, stacks, albums
web/src/lib/store.js      Minimal external store for React (useSyncExternalStore)
web/src/lib/api.js        Calls to the backend (/app/*)
web/src/lib/files.js      File types, Sony card layout, folder scan
web/src/lib/scan.js       Parallel reading of capture dates (RAW+JPG only once)
web/src/lib/exif.js       EXIF reader (date, camera, embedded preview)
web/src/lib/ranges.js     Time ranges for the quick check
web/src/lib/thumbs.js     Thumbnails from the SD card (lazy, max. 3 in parallel)
web/src/workers/          SHA-1 in a web worker (fallback)
deploy/traefik/           Traefik examples (labels, dynamic file, static excerpt)
test/                     Mock Immich, mock OIDC, authentik setup, E2E tests
```

## Licenses

The project is licensed under the [MIT License](LICENSE). Every source file starts with
[SPDX](https://spdx.dev/learn/handling-license-info/) headers in its comment syntax; add them to
new files as well (JSON files and images have none):

```text
SPDX-FileCopyrightText: 2026 Dominik Laton
SPDX-License-Identifier: MIT
```

During the build, Vite writes the
license texts of the bundled libraries to `THIRD-PARTY-LICENSES.md` (`build.license` in
`web/vite.config.js`); the backend serves the file as `text/plain`.
