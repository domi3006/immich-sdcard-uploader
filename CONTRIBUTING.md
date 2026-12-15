# Mitarbeit und Entwicklung

Technische Dokumentation für alle, die am Code arbeiten. Einrichtung und Bedienung für Anwender
stehen in der [README](README.md).

## Architektur

Ein Container mit **React-Oberfläche** (Vite) und **Python-Backend** (Starlette/uvicorn, httpx).

```
[SD-Karte] → OTG-Leser → Android-Chrome ──HTTPS──► sd-uploader (Docker) ──► Immich des Benutzers
                                │                         ▲
                                └──── Login ──► authentik (OIDC)
```

- **Browser:** liest die SD-Karte (File System Access API bzw. `<input type=file>`), zeigt die
  Vorschau, steuert Abgleich, Upload, Stapel und Alben (`web/src/lib/controller.js`).
- **Backend:** Anmeldung (OIDC), Benutzereinstellungen, und ein schmaler Proxy zu Immich unter
  `/app/*`. Der API-Key verlässt nie den Server. Uploads werden 1:1 an Immich durchgestreamt,
  ohne Zwischenspeichern.
- **Docker:** mehrstufiger Build (`node:22-alpine` baut das Frontend, `python:3.12-slim` führt aus).

### Backend-Endpunkte

| Endpunkt | Zweck |
|---|---|
| `GET /app/me`, `GET /app/config` | Benutzer, Immich-Version, Album-Präfix |
| `POST /app/known` | Schnellabgleich: Dateiname + Größe gegen die Immich-Metadaten-Suche |
| `POST /app/check` | Abgleich per SHA-1 (`bulk-upload-check`), Rückfall für `/app/known` |
| `POST /app/upload` | Upload, als Stream an `POST /api/assets` |
| `POST /app/stack` | RAW+JPG stapeln (`POST /stacks`, bei 404 Rückfall `PUT /assets` mit `stackParentId`) |
| `POST /app/album` | Album anlegen bzw. Assets hinzufügen |
| `/auth/*` | OIDC-Login, Callback, Logout |

## Technische Details

### Einlesen der SD-Karte

Auf Android liegt die Karte hinter dem Storage Access Framework: Jeder Dateizugriff kostet eine
feste Wartezeit, unabhängig von der Datenmenge. Bei tausenden Dateien bestimmt deshalb die Zahl
der Zugriffe die Dauer, nicht die Bandbreite.

- **Ordnersuche** (`lib/files.js`): `getFile()` je Ordner mit 8 parallelen Zugriffen.
- **Aufnahmedaten** (`lib/scan.js`, `lib/exif.js`): 8 parallele Zugriffe. Gelesen werden nur die
  ersten 72 KB (ein JPEG-APP1-Segment ist höchstens 64 KB, bei Sony-ARW liegen die Header am
  Anfang), bei Bedarf einmal bis 512 KB.
- **RAW+JPG** mit gleichem Namen im gleichen Ordner bilden eine Aufnahme. Nur das JPG wird gelesen,
  das ARW übernimmt Datum und Kamera (ohne das Vorschaubild, dessen Bytes zur anderen Datei
  gehören). Das ARW wird nur gelesen, wenn das JPG kein EXIF-Datum hat.
- Ohne EXIF-Datum gilt das Dateidatum, als „Kamerazeit“ ohne Zeitzone an Immich übergeben.
- Das Protokoll zeigt die Dauer von Suche und Einlesen sowie die Zahl der geöffneten Dateien.

### Vorschaubilder

`lib/thumbs.js` dekodiert keine Bilder:

- Fotos: das von der Kamera eingebettete Vorschau-JPEG (nur dessen Byte-Ausschnitt, wenige KB),
  gedreht per CSS nach EXIF-Ausrichtung.
- Videos: Sonys `PRIVATE/M4ROOT/THMBNL/<Clip>T01.JPG` (angezeigt, nicht hochgeladen).
- Nur ohne beides: Verkleinern per `createImageBitmap`.
- Geladen wird erst, wenn die Kachel sichtbar wird (IntersectionObserver), höchstens 3 gleichzeitig.

### Abgleich mit Immich

1. **Schnellabgleich** (`/app/known`): Das Backend fragt `POST /search/metadata` für die
   Aufnahmetage ±1 Tag ab (benachbarte Tage zusammengefasst, je Seite 1000 Assets, mit
   `withExif` und `withDeleted`) und vergleicht `originalFileName` + `exifInfo.fileSizeInByte`.
   Die Dateien werden dafür nicht gelesen. Nicht gefundene Dateien gelten als neu; hat Immich sie
   doch (z. B. umbenannt), meldet `POST /assets` beim Upload `duplicate`.
2. **Rückfall** (Suche nicht möglich, z. B. API-Key ohne `asset.read`): SHA-1 jeder Datei im Web
   Worker (`crypto.subtle`, ohne sicheren Kontext eine JS-Implementierung), dann
   `bulk-upload-check`. Prüfsummen werden im `localStorage` zwischengespeichert.

### Upload, Stapel und Alben

- 2 parallele Uploads, bis zu 3 Versuche. Das Backend streamt mit Timeouts
  `connect=30 s, write=120 s, read=300 s`; bricht Immich weg, antwortet es mit 502.
- Immich ≤ v2 braucht `deviceAssetId`/`deviceId`, ab v3 sind diese Felder verboten – die App
  erkennt die Version über `/server/version`.
- Nach dem Upload werden RAW+JPG gestapelt (JPG zuerst = Titelbild). Ins Album kommt je Aufnahme
  nur eine Datei, bevorzugt das JPG.

### Oberfläche

Nur React als Laufzeitabhängigkeit. Die Dateiliste liegt außerhalb von React in kleinen Stores
(`lib/store.js`, `useSyncExternalStore`); memoisierte Kacheln, gedrosselte Fortschrittsanzeige
(80 ms) und `content-visibility` halten tausende Kacheln flüssig. Die Regeln aus
`.claude/skills/vercel-react-best-practices` gelten für neuen Code.

## Lokal entwickeln

```bash
cd backend && pip install -r requirements-dev.txt
IMMICH_URL=… IMMICH_API_KEY=… python -m sdu     # Port 3000
cd web && npm install && npm run dev            # Vite leitet /app und /auth an das Backend weiter
```

## Tests

| Skript | Was |
|---|---|
| `backend`: `python -m pytest` | Alle Endpunkte gegen ein nachgebildetes Immich, Verschlüsselung/Sitzungen kompatibel zur Node.js-Version, URL-Prüfung |
| `web`: `npm test` | EXIF-Leser, paralleles Einlesen, Ordnersuche, Zeiträume für den Schnellabgleich |
| `test/run-tests.sh` | Container + Playwright (**Android-/Pixel-7-Emulation**) gegen Mock-Immich (v2 und v3, nach OpenAPI-Spezifikation): Einzelbenutzer, Passwortschutz, Mehrbenutzer mit Mock-OIDC, Rückfall auf Prüfsummen |
| `test/run-immich-test.sh` | **Echtes Immich** (Server, Postgres, Redis) mit simulierter a6000-Karte (3 Tage, RAW+JPG, Bild ohne EXIF, Video): Vorschau, Teilimport, Schnellabgleich, Stapel, Albumnamen. Braucht Python mit Pillow + piexif und ffmpeg |
| `test/run-traefik-test.sh` | **Echtes Traefik v3** mit beiden Beispielen aus `deploy/traefik/`; prüft, dass ein langsamer Upload (> 60 s) nur mit `readTimeout: 0` durchkommt (`SKIP_E2E=1` für einen schnellen Lauf) |
| `test/run-authentik-test.sh` | **Echtes authentik**: Provider, Gruppen, Benutzer per API; kompletter Login/Logout und Benutzereinstellungen |

```bash
cd test && ./run-tests.sh && ./run-immich-test.sh && ./run-authentik-test.sh   # Docker, Node 20+, Playwright
```

Die Skripte bauen das Image einmal über `test/build-image.sh` (`SKIP_BUILD=1` nutzt ein
vorhandenes). Hinter einem TLS-Proxy: `CA_BUNDLE=/pfad/ca.crt ./build-image.sh`.
`SCREENSHOT=1 ./run-immich-test.sh` erneuert das Vorschau-Bild `docs/screen-preview.png` der README.

## Beiträge: nur über Pull Requests

- `main` ist geschützt, direkte Pushes sind gesperrt (auch für Admins).
- Änderungen kommen über einen eigenen Branch und einen Pull Request gegen `main`; zusammengehörige
  Commits dürfen in einem Pull Request gebündelt werden (siehe [Commits](#commits)).
- Zusammenführen geht erst, wenn **alle Tests** grün sind und der Branch auf dem aktuellen `main`
  aufbaut. Die Historie bleibt linear: nur „Rebase and merge“.

### Commits

- **Klein:** Jeder Commit ist eine in sich geschlossene Änderung, nach der Build und Tests grün
  sind. So bleibt `git bisect` möglich. Eine Aufgabe darf aus mehreren Commits bestehen.
- **Revertierbar:** Jeder Commit lässt sich einzeln mit `git revert` zurücknehmen, ohne andere
  Teile zu brechen. Umbauten, die mehrere Stellen berühren, werden in Schritte zerlegt, die je für
  sich funktionieren (z. B. erst Neues einführen, dann umstellen, dann Altes entfernen).
- **Nachricht auf Englisch, in der Vergangenheit**, mit Namensraum aus dem Pfad vorne:
  Ordner, ggf. Unterordner und Datei bzw. Bereich ohne Endung, jeweils mit `: ` getrennt.

```text
web: src: lib: scan: added parallel reading of capture dates
backend: sdu: immich: fixed album lookup for empty names
.github: workflows: docker: added weekly rebuild
README: added setup section for Traefik
```

  Berührt ein Commit mehrere Bereiche, steht der gemeinsame übergeordnete Ordner vorne
  (z. B. `web: src: …`); passt keiner, gehört die Änderung meist in mehrere Commits.

## CI und Docker-Image

`.github/workflows/docker.yml` führt bei jedem Push und Pull Request alle Tests aus (Unit-Tests,
E2E mit Mock-Immich, echtem Immich, echtem authentik, Traefik) und baut danach das Image für
`linux/amd64` und `linux/arm64`. Bei Pushes auf `main` und Tags `v*` wird es nach
`ghcr.io/domi3006/immich-sdcard-uploader` veröffentlicht (`latest`, Versionsnummer, `sha-…`).
Pull Requests werden nur gebaut.

Ein neues GHCR-Paket ist zunächst privat: unter *GitHub → Packages → Package settings* auf
„Public“ stellen.

## Sicherheits-Scan

`.github/workflows/security.yml` läuft bei jedem Pull Request, auf `main` und täglich:

- `pip-audit` für `backend/requirements*.txt`, `npm audit --audit-level=moderate` für `web/`
- Trivy für das gebaute Image: bricht bei **behebbaren** HIGH/CRITICAL-Funden ab; die Zusammenfassung
  des Laufs listet alle HIGH/CRITICAL-Funde, auch die ohne verfügbare Korrektur.

Das Dockerfile spielt beim Bauen die Sicherheitsupdates des Debian-Basis-Images ein
(`ARG SECURITY_UPDATES`, in CI das Tagesdatum, damit der Build-Cache den Schritt täglich erneuert;
schlägt `apt-get update` fehl, bricht der Build ab). `pip` wird danach aus dem Image entfernt.
`docker.yml` baut `latest` zusätzlich wöchentlich neu, `patch-release.yml` die Releases
(siehe [Automatische Sicherheits-Patches](#automatische-sicherheits-patches)). Ohne Zugriff auf `deb.debian.org`:
`SECURITY_UPDATES=none ./build-image.sh`.

## Releases

Versionsnummern folgen [Semantic Versioning](https://semver.org/lang/de/): `vMAJOR.MINOR.PATCH`.
PATCH = Fehlerkorrekturen, MINOR = neue Funktionen ohne nötige Anpassungen, MAJOR = Änderungen,
die eine Anpassung der Einrichtung erfordern (bei `0.x` jederzeit möglich).

1. Per Pull Request `version` in `web/package.json` (und `package-lock.json`) anpassen.
2. GitHub → *Releases → Draft a new release* → neuer Tag `vX.Y.Z` auf `main`.
3. Der Tag startet die Action; nach grünen Tests erscheinen die Images `X.Y.Z`, `X.Y` und `X`
   (`X` erst ab 1.0; bei `0.x` entfällt es).

### Automatische Sicherheits-Patches

`.github/workflows/patch-release.yml` läuft montags:

1. Nimmt das neueste Release `vX.Y.Z` und baut **dessen Code** neu; dabei wird
   `.github/patch-release/security-updates.Dockerfile` an das Dockerfile angehängt (Debian-Updates,
   pip entfernen) – so funktioniert es auch für ältere Releases.
2. Vergleicht den Paketstand (`.github/patch-release/fingerprint.sh`) mit dem veröffentlichten Image
   `X.Y.Z`. Ohne Änderung endet der Lauf.
3. Sonst: Trivy-Prüfung, alle E2E-Tests des Releases mit dem neuen Image, dann Images `X.Y.(Z+1)`,
   `X.Y` und `X`, Git-Tag und GitHub-Release mit der Liste der geänderten Pakete.

Hinweise:
- Der Patch-Tag zeigt auf denselben Commit wie `vX.Y.Z`; `version` in `web/package.json` bleibt
  daher auf `X.Y.Z` stehen (der Code ist ja unverändert).
- Ein manuelles Release danach nimmt die nächste freie Nummer (z. B. `v1.0.2` oder `v1.1.0`).
- Manuell starten: *Actions → Sicherheits-Patch-Release → Run workflow*, mit `dry_run` nur prüfen.
  Pull Requests, die den Workflow ändern, laufen automatisch als Probelauf.
- Tags und Releases legt der Workflow mit dem `GITHUB_TOKEN` an; das löst den normalen Docker-Workflow
  bewusst nicht aus (der würde das Image ohne Sicherheits-Patch überschreiben).

## Sicherheit

- Login per Authorization Code Flow mit PKCE, `state` und `nonce`; ID-Token-Prüfung von `iss`,
  `aud`, `exp`, `nonce`.
- Sitzung als HMAC-signiertes, `HttpOnly`-, `SameSite=Lax`-Cookie (über HTTPS mit `Secure`).
- Zustandsändernde Anfragen von fremden Origins werden abgelehnt.
- API-Keys AES-256-GCM-verschlüsselt (`/data/users.json`, Rechte `600`), nie an den Browser
  ausgeliefert. Speicherformat und Cookies sind kompatibel zur früheren Node.js-Fassung.
- Der Container läuft als unprivilegierter Benutzer.

## Projektstruktur

```
backend/sdu/app.py        Routen, Immich-Proxy (Upload-Streaming, Schnellabgleich), statische Dateien
backend/sdu/auth.py       OIDC-Login und Sitzungen
backend/sdu/store.py      Benutzereinstellungen (AES-256-GCM)
backend/sdu/immich.py     Immich-API-Zugriff, Verbindungstest
backend/tests/            pytest
web/src/components/       React-Komponenten (Einstellungen, Auswahl, Tage/Kacheln, Album, Fortschritt)
web/src/lib/controller.js Ablauf: Einlesen, Abgleich, Upload, Stapel, Alben
web/src/lib/files.js      Dateitypen, Sony-Kartenstruktur, Ordnersuche
web/src/lib/scan.js       Paralleles Einlesen der Aufnahmedaten (RAW+JPG nur einmal)
web/src/lib/exif.js       EXIF-Leser (Datum, Kamera, eingebettetes Vorschaubild)
web/src/lib/ranges.js     Zeiträume für den Schnellabgleich
web/src/lib/thumbs.js     Vorschaubilder von der SD-Karte (lazy, max. 3 parallel)
web/src/workers/          SHA-1 im Web Worker (Rückfall)
deploy/traefik/           Traefik-Beispiele (Labels, dynamic-Datei, statischer Ausschnitt)
test/                     Mock-Immich, Mock-OIDC, authentik-Setup, E2E-Tests
```

## Lizenzen

Das Projekt steht unter der [MIT-Lizenz](LICENSE). Vite schreibt beim Build die Lizenztexte der
gebündelten Bibliotheken nach `THIRD-PARTY-LICENSES.md` (`build.license` in `web/vite.config.js`);
das Backend liefert die Datei als `text/plain` aus.
