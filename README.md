# SD-Karte → Immich (Web-App)

Lädt Fotos, RAWs und Videos von einer SD-Karte (z. B. aus der **Sony α6000**) über den
**Chrome-Browser eines Android-Handys** in **Immich** hoch. Auf dem Handy wird nichts installiert.
Du brauchst nur einen USB-C-/Micro-USB-OTG-Kartenleser.

> 🤝 **Gemeinsam entwickelt** von Dominik Laton ([@domi3006](https://github.com/domi3006)) und
> **Claude** (KI-Assistent von Anthropic) in Claude Code: Dominik hat die Anforderungen und Ideen
> eingebracht und die Richtung vorgegeben, Claude hat den Code geschrieben und getestet.

[![Docker-Image](https://github.com/domi3006/immich-sdcard-uploader/actions/workflows/docker.yml/badge.svg)](https://github.com/domi3006/immich-sdcard-uploader/actions/workflows/docker.yml)

Technik: **React-Oberfläche** (Vite) und **Python-Backend** (Starlette/uvicorn, httpx) in einem Container.

```
[SD-Karte] → OTG-Leser → Android-Chrome ──HTTPS──► sd-uploader (Docker) ──► Immich des Benutzers
                                │                         ▲
                                └──── Login ──► authentik (OIDC)
```

## Funktionen

- **Mehrbenutzer mit authentik-Login (OpenID Connect)**: Jeder Benutzer meldet sich mit seinem
  authentik-Konto an und trägt in den **Einstellungen seinen eigenen Immich-Server und API-Key** ein.
  - Der API-Key wird beim Speichern gegen Immich geprüft (gültig? Upload-Recht?)
  - Der Key wird **AES-256-GCM-verschlüsselt** gespeichert und nie an den Browser zurückgegeben
  - Optional: Zugriff nur für bestimmte authentik-Gruppen, nur bestimmte Immich-Server erlaubt
  - Abmelden meldet auch bei authentik ab
- Alternativ **Einzelbenutzer-Modus** ohne Anmeldung (ein fester Immich-Server aus `.env`)
- Auswahl der **ganzen SD-Karte als Ordner** (über HTTPS, neuere Chrome-Versionen) oder einzelner Dateien (funktioniert immer)
- Sony-Struktur wird verstanden: `DCIM/*MSDCF` (JPG + ARW), `PRIVATE/M4ROOT/CLIP` (XAVC-S-MP4),
  `PRIVATE/AVCHD/…/STREAM` (MTS). Vorschaubilder (`THMBNL`) und Verwaltungsdateien werden übersprungen.
- Filter: Fotos / RAW / Videos
- **Vorschau nach Aufnahmetagen**: Die Karte wird nach Tagen gruppiert (RAW+JPG als ein Bild). Ganze Tage oder einzelne Bilder lassen sich abwählen, um nur einen
  Teil der Karte zu importieren. Standard: alles ausgewählt. Schnellwahl „Alle / Keine / Nur neue“.
- **Vorschaubilder direkt von der SD-Karte** – es wird kein Bild dekodiert oder verkleinert:
  - Fotos: das von der Kamera in jede JPG-/ARW-Datei eingebettete Vorschau-JPEG; gelesen werden nur
    dessen wenige KB.
  - Videos: Sonys eigene Vorschaubilder aus `PRIVATE/M4ROOT/THMBNL/<Clip>T01.JPG`
    (werden angezeigt, aber nicht hochgeladen).
  - Nur Dateien ganz ohne Vorschau (z. B. fremde JPGs) werden im Browser verkleinert.
  - Vorschaubilder laden erst, wenn die Kachel sichtbar wird.
- **Schnelles Einlesen**: Für Aufnahmedatum, Kamera und Vorschau werden pro Datei nur die ersten
  72 KB gelesen statt wie bisher 512 KB (bei Bedarf wird einmal nachgelesen), also etwa 7-mal weniger
  Daten von der Karte.
- **Aufnahmedatum**: Hat ein Bild kein EXIF-Aufnahmedatum, wird das Datum der Datei auf der Karte
  verwendet (als Kamera-Uhrzeit, sodass es in Immich richtig zwischen den übrigen Bildern einsortiert wird).
- **RAW+JPG als Stapel in Immich**: JPG und ARW einer Aufnahme werden nach dem Upload über die
  Stack-Funktion von Immich verbunden. Das JPG ist das Titelbild, das ARW liegt im Stapel dahinter
  (in der Zeitleiste ein Bild). Ins Album kommt nur das JPG, das ARW bleibt über den Stapel erreichbar.
  Wurde nur ein ARW aufgenommen (Kamera auf „RAW“), wird es ganz normal
  als einzelnes Bild hochgeladen, mit Aufnahmedatum und Vorschaubild aus der RAW-Datei.
- **Duplikaterkennung vor dem Upload** ohne die Karte komplett zu lesen: Das Backend sucht in Immich
  (Metadaten-Suche, Zeitraum der Aufnahmen ±1 Tag) nach Dateien mit gleichem **Namen und gleicher Größe**.
  Was dort nicht gefunden wird, gilt als neu; hat Immich es doch schon (z. B. umbenannt), meldet der Upload
  es als Duplikat. Nur wenn die Suche nicht möglich ist (API-Key ohne `asset.read`), wird wie früher die
  SHA-1-Prüfsumme im Browser berechnet und per `bulk-upload-check` abgeglichen.
- Upload mit Fortschritt, 2 parallelen Uploads und automatischen Wiederholungen;
  große Videos werden ohne Zwischenspeicherung an Immich durchgestreamt
- **Alben** – Standard: **ein Album pro Aufnahmetag**, automatisch benannt **`<Präfix>-JJJJ.MM.TT`**.
  - Jeder Tag hat in der Vorschau sein eigenes Albumfeld: Namen anpassen (z. B. „Hochzeit Anna“),
    mit ↺ zurücksetzen oder leeren, damit dieser Tag kein Album bekommt.
  - Alternativ: ein Album für die ganze Auswahl (automatisch `<Präfix>-JJJJ.MM.TT-JJJJ.MM.TT`,
    frei änderbar) oder kein Album.
  - Präfix pro Benutzer einstellbar; ohne Präfix wird das Kameramodell verwendet
    (`ILCE-6000` → `a6000`), sonst `kamera`.
- Unterstützt Immich v1.1xx/v2.x und v3+/v4 – automatisch erkannt
- Schlanke Oberfläche: nur React als Laufzeitabhängigkeit. Tausende Kacheln bleiben flüssig (memoisierte
  Kacheln, gedrosselte Fortschrittsanzeige, `content-visibility`, Prüfsummen im Web Worker)

## Installation mit authentik (Mehrbenutzer)

### 1. In authentik

1. **Anwendungen → Anwendungen → „Mit Provider erstellen“** (oder erst Provider, dann Anwendung):
   - Provider-Typ: **OAuth2/OpenID Connect**
   - Name: `SD Uploader`, Slug der Anwendung: `sd-uploader`
   - Autorisierungs-Flow: `default-provider-authorization-implicit-consent`
     (oder `…-explicit-consent`, dann fragt authentik einmalig nach Zustimmung)
   - Client-Typ: **Vertraulich (Confidential)**
   - **Redirect-URI** (strict): `https://sd.example.com/auth/callback`
   - Scopes: `openid`, `email`, `profile` (Standard)
2. **Client-ID** und **Client-Secret** notieren. Den **Issuer** findest du beim Provider unter
   „OpenID Configuration Issuer“, z. B. `https://auth.example.com/application/o/sd-uploader/`.
3. Optional: Nur bestimmte Gruppen zulassen – entweder in authentik eine Gruppen-Bindung an die
   Anwendung hängen, oder in der `.env` `OIDC_ALLOWED_GROUPS=uploader` setzen.

### 2. Uploader konfigurieren und starten

```bash
cp .env.example .env
nano .env       # Variante A: PUBLIC_URL, OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET
docker compose up -d
```

`docker compose` verwendet das fertige Image `ghcr.io/domi3006/immich-sdcard-uploader:latest`
(amd64 und arm64, z. B. Raspberry Pi), das die GitHub Action bei jedem Push auf `main` baut.
Wer nur geprüfte Versionen möchte, trägt stattdessen eine Versionsnummer ein, z. B.
`ghcr.io/domi3006/immich-sdcard-uploader:0.1` (siehe [Versionen](#versionen)).
Selbst bauen: `docker compose up -d --build`.

Die App muss über **genau die `PUBLIC_URL`** aufgerufen werden (Redirect-URI!). Empfohlen ist dein
vorhandener Reverse-Proxy (Nginx Proxy Manager, Traefik, Caddy …) mit HTTPS:
`https://sd.example.com` → `http://<docker-host>:3000`. Dabei das Upload-Limit aufheben
(Nginx: `client_max_body_size 0;` und `proxy_request_buffering off;`; Traefik: siehe unten).

Der Uploader-Container muss authentik unter der Issuer-URL erreichen können. Bei einer eigenen
CA: Zertifikat einhängen und `SSL_CERT_FILE=/certs/ca.pem` setzen (gilt dann für authentik und Immich).

### Traefik als Reverse-Proxy

Fertige Beispiele liegen in [`deploy/traefik/`](deploy/traefik/). Hostname (`sd.example.com`),
Entrypoint (`websecure`), Zertifikats-Resolver (`letsencrypt`) und Netzwerk (`proxy`) an deine
Traefik-Installation anpassen. `PUBLIC_URL` in der `.env` muss zum Hostnamen passen, also z. B.
`https://sd.example.com`.

> ⚠️ **Wichtig:** Traefik v3 bricht jede Anfrage standardmäßig nach **60 Sekunden** ab
> (`readTimeout`). Ein Video über das Handy hochzuladen dauert oft länger. Deshalb in der
> **statischen** Konfiguration für den Entrypoint setzen:
>
> ```yaml
> entryPoints:
>   websecure:
>     address: ":443"
>     transport:
>       respondingTimeouts:
>         readTimeout: 0      # oder großzügig, z. B. 2h
> ```
>
> Als CLI-Argument: `--entrypoints.websecure.transport.respondingtimeouts.readtimeout=0`.
> Außerdem **keine `buffering`-Middleware** für den Uploader verwenden.

**Variante A – Docker-Labels** ([`deploy/traefik/docker-compose.labels.yml`](deploy/traefik/docker-compose.labels.yml)):

```yaml
services:
  sd-uploader:
    image: ghcr.io/domi3006/immich-sdcard-uploader:latest
    container_name: immich_sd_uploader
    restart: unless-stopped
    env_file: .env
    volumes:
      - sdu-data:/data
    networks:
      - proxy
    labels:
      - traefik.enable=true
      - traefik.docker.network=proxy
      - traefik.http.routers.sd-uploader.rule=Host(`sd.example.com`)
      - traefik.http.routers.sd-uploader.entrypoints=websecure
      - traefik.http.routers.sd-uploader.tls=true
      - traefik.http.routers.sd-uploader.tls.certresolver=letsencrypt
      - traefik.http.routers.sd-uploader.middlewares=sd-uploader-headers
      - traefik.http.services.sd-uploader.loadbalancer.server.port=3000
      - traefik.http.middlewares.sd-uploader-headers.headers.stsSeconds=31536000
      - traefik.http.middlewares.sd-uploader-headers.headers.contentTypeNosniff=true
      - traefik.http.middlewares.sd-uploader-headers.headers.referrerPolicy=same-origin

volumes:
  sdu-data:

networks:
  proxy:
    external: true
```

```bash
cd deploy/traefik
cp ../../.env.example .env && nano .env
docker compose -f docker-compose.labels.yml up -d
```

**Variante B – Datei in der dynamischen Konfiguration**
([`deploy/traefik/dynamic/sd-uploader.yml`](deploy/traefik/dynamic/sd-uploader.yml)): Die Datei
in das Verzeichnis des File-Providers (`providers.file.directory`) kopieren. Den Uploader
startest du ganz normal mit dem `docker-compose.yml` im Hauptverzeichnis.

```yaml
http:
  routers:
    sd-uploader:
      rule: Host(`sd.example.com`)
      entryPoints:
        - websecure
      service: sd-uploader
      middlewares:
        - sd-uploader-headers
      tls:
        certResolver: letsencrypt

  services:
    sd-uploader:
      loadBalancer:
        servers:
          - url: http://immich_sd_uploader:3000   # gleiches Docker-Netz wie Traefik
          # - url: http://192.168.1.10:3000        # sonst: Docker-Host + HOST_PORT

  middlewares:
    sd-uploader-headers:
      headers:
        stsSeconds: 31536000
        contentTypeNosniff: true
        referrerPolicy: same-origin
```

Den passenden Ausschnitt der statischen Konfiguration (Entrypoints, Provider, Let's Encrypt)
zeigt [`deploy/traefik/traefik.example.yml`](deploy/traefik/traefik.example.yml).

### 3. Jeder Benutzer am Handy

1. `https://sd.example.com` in Chrome öffnen → **„Anmelden mit authentik“**
2. Beim ersten Mal öffnen sich die **Einstellungen**:
   - **Immich-Server-URL**, z. B. `https://immich.example.com`
   - **API-Key**: in Immich unter *Kontoeinstellungen → API-Schlüssel → Neuer API-Schlüssel*.
     Rechte: `asset.upload`, `asset.read`, `asset.update`, `user.read`, `album.read`, `album.create`, `albumAsset.create`, `stack.create`
     (oder „Alle“)
   - optional **Album-Präfix** für automatische Albumnamen (leer = Kameramodell, z. B. `a6000`)
   - **„Verbindung testen & speichern“**
3. Später jederzeit über ⚙️ änderbar. Den Key leer lassen, um den gespeicherten zu behalten.
   „Meine gespeicherten Daten löschen“ entfernt URL, Key und Album des Benutzers.

Tipp: Chrome-Menü → „Zum Startbildschirm hinzufügen“, dann wirkt es wie eine App.

## Einzelbenutzer ohne Anmeldung

`OIDC_ISSUER` leer lassen und stattdessen `IMMICH_URL` + `IMMICH_API_KEY` (optional `APP_PASSWORD`)
setzen – siehe Variante B in `.env.example`. Läuft auch über reines HTTP im Heimnetz.

## Bedienung

1. SD-Karte mit OTG-Leser einstecken (Android meldet „USB-Speicher“).
2. Dateitypen wählen → **„SD-Karte / Ordner wählen“** (HTTPS) bzw. **„Einzelne Dateien wählen“**
   (USB-Speicher → `DCIM/100MSDCF` → ⋮ → „Alle auswählen“).
3. Die Vorschau zeigt die Bilder **nach Aufnahmetagen**. Im Hintergrund prüft die App, was schon in
   Immich liegt („in Immich“). Tage über das Häkchen oder einzelne Bilder per Antippen ab- bzw. anwählen.
4. Alben: standardmäßig eines pro Tag (z. B. `a6000-2025.07.14`). Den Namen direkt am Tag ändern oder leeren
   (= kein Album). Alternativ ein gemeinsames Album oder keins.
5. **Hochladen**. Bildschirm an und Chrome im Vordergrund lassen.

![Vorschau nach Aufnahmetagen](docs/screen-preview.png)

## Konfiguration (`.env`)

| Variable | Modus | Beschreibung |
|---|---|---|
| `PUBLIC_URL` | OIDC, Pflicht | Öffentliche Adresse der App, z. B. `https://sd.example.com` |
| `OIDC_ISSUER` | OIDC, Pflicht | Issuer-URL des authentik-Providers |
| `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` | OIDC, Pflicht | Aus dem authentik-Provider |
| `OIDC_PROVIDER_NAME` | OIDC | Text auf dem Login-Button (Standard `authentik`) |
| `OIDC_ALLOWED_GROUPS` | OIDC | Nur Mitglieder dieser Gruppen (kommagetrennt) |
| `OIDC_SCOPES` | OIDC | Standard `openid profile email` |
| `ALLOWED_IMMICH_HOSTS` | OIDC | Nur diese Immich-Hosts dürfen eingetragen werden (Schutz vor Missbrauch des Servers als Proxy) |
| `ALLOW_INSECURE_TLS_SETTING` | OIDC | Benutzer dürfen selbstsignierte Immich-Zertifikate akzeptieren |
| `SESSION_DAYS` | OIDC | Gültigkeit der Anmeldung (Standard 30) |
| `SECRET_KEY` | OIDC | ≥ 32 Zeichen; leer = wird automatisch erzeugt und im Volume gespeichert |
| `IMMICH_URL` | beide | Einzelbenutzer: Immich-Server; OIDC: Vorschlag in den Einstellungen |
| `IMMICH_API_KEY` | Einzel, Pflicht | API-Key |
| `APP_PASSWORD` | Einzel | Passwort (HTTP Basic Auth) |
| `ALBUM_PREFIX` | Einzel | Präfix für automatische Albumnamen (leer = Kameramodell) |
| `IMMICH_INSECURE_TLS` | Einzel | selbstsigniertes Immich-Zertifikat akzeptieren |
| `HOST_PORT` | beide | Port auf dem Host (Standard 3000) |
| `TLS_CERT_FILE` / `TLS_KEY_FILE` | beide | HTTPS direkt im Container |

**Update von der früheren Node.js-Fassung:** Das Daten-Volume wird unverändert weiterverwendet. Gespeicherte
Einstellungen, verschlüsselte API-Keys und Anmeldungen bleiben gültig.

**Daten:** Benutzereinstellungen und der automatisch erzeugte Schlüssel liegen im Docker-Volume
`sdu-data` (`/data/users.json`, `/data/secret.key`). Bitte mitsichern. Geht `secret.key` verloren
oder ändert sich `SECRET_KEY`, müssen alle Benutzer ihren API-Key neu eingeben.

## Sicherheit

- Login per Authorization Code Flow mit PKCE, `state` und `nonce`; ID-Token-Prüfung von `iss`, `aud`, `exp`, `nonce`
- Sitzung als HMAC-signiertes, `HttpOnly`-, `SameSite=Lax`-Cookie (über HTTPS mit `Secure`)
- Zustandsändernde Anfragen von fremden Origins werden abgelehnt
- API-Keys verschlüsselt gespeichert, nie an den Browser ausgeliefert, Datei mit Rechten `600`
- Der Container läuft als unprivilegierter Benutzer

## Tests

| Skript | Was |
|---|---|
| `backend`: `python -m pytest` | Backend-Unit-Tests: alle Endpunkte gegen ein nachgebildetes Immich, Verschlüsselung/Sitzungen kompatibel zur Node.js-Version, URL-Prüfung |
| `web`: `npm test` | EXIF-Leser (liest nur den Dateianfang, liest bei Bedarf nach) |
| `test/run-tests.sh` | Baut den Container und testet mit Playwright (**Android-/Pixel-7-Emulation**) gegen Mock-Immich (v2 und v3, nach offizieller OpenAPI-Spezifikation): Einzelbenutzer, Passwortschutz, Mehrbenutzer mit Mock-OIDC |
| `test/run-immich-test.sh` | Startet ein **echtes Immich** (Server, Postgres, Redis) und eine simulierte a6000-Karte (3 Aufnahmetage, RAW+JPG, Bild ohne EXIF-Datum, Video) und prüft Vorschau, Teilimport, Datum ohne EXIF, automatische/eigene Albumnamen, Album pro Tag. Benötigt zusätzlich Python mit Pillow + piexif und ffmpeg |
| `test/run-traefik-test.sh` | Startet ein **echtes Traefik v3** mit beiden Beispielen aus `deploy/traefik/` (Labels und dynamic-Datei) und führt die E2E-Tests durch den Proxy aus. Prüft außerdem, dass ein langsamer Upload (> 60 s) nur mit `readTimeout: 0` durchkommt |
| `test/run-authentik-test.sh` | Startet ein **echtes authentik** (postgres, redis, server, worker), richtet Provider, Gruppen und Benutzer per API ein und testet den kompletten Login/Logout und die Benutzereinstellungen |

Geprüft wird u. a.: Login, Gruppen-Beschränkung, erstes Einrichten, falscher API-Key, unerlaubter Host,
getrennte Immich-Server je Benutzer, verschlüsselte Ablage, Sitzung über Container-Neustart, Abmelden,
abgelehnte gefälschte Cookies und Cross-Site-Anfragen, Ordner-Scan einer a6000-Karte, 300-MB-Video,
Duplikate, Alben, Zugriff ohne HTTPS.

```bash
cd test && ./run-tests.sh && ./run-immich-test.sh && ./run-authentik-test.sh   # benötigt Docker, Node 20+ und Playwright
```

Die Skripte bauen das Image einmal über `test/build-image.sh` (`SKIP_BUILD=1` nutzt ein vorhandenes).
Hinter einem TLS-Proxy: `CA_BUNDLE=/pfad/ca.crt ./run-tests.sh`.

**Entwickeln:** `cd backend && IMMICH_URL=… IMMICH_API_KEY=… python -m sdu` (Port 3000) und
`cd web && npm run dev`. Vite leitet `/app` und `/auth` an das Backend weiter.

## Docker-Image (GitHub Action)

**Entwicklung nur über Pull Requests:** `main` ist geschützt, direkte Pushes sind gesperrt (auch für
Admins). Jede Änderung kommt über einen eigenen Branch und einen Pull Request gegen `main`. Er lässt sich
erst zusammenführen, wenn **alle Tests** grün sind und der Branch auf dem aktuellen `main` aufbaut.
Die Historie bleibt linear: nur „Rebase and merge“, keine Merge-Commits.

`.github/workflows/docker.yml` führt bei jedem Push und Pull Request alle Tests aus: Unit-Tests,
E2E mit Mock-Immich, echtem Immich, echtem authentik und Traefik. Danach baut sie das
Image für `linux/amd64` und `linux/arm64`. Bei Pushes auf `main` bzw. Tags `v*` wird es nach
`ghcr.io/domi3006/immich-sdcard-uploader` veröffentlicht (`latest`, Versionsnummer, Commit-SHA).
Pull Requests werden nur gebaut, nicht veröffentlicht.

Hinweis: Ein neues GHCR-Paket ist zunächst **privat**. Entweder unter *GitHub → Packages →
immich-sdcard-uploader → Package settings* auf „Public“ stellen oder auf dem Server einmal
`docker login ghcr.io` ausführen.

## Versionen

Versionsnummern folgen [Semantic Versioning](https://semver.org/lang/de/): `vMAJOR.MINOR.PATCH`,
z. B. `v0.1.0`. PATCH = nur Fehlerkorrekturen, MINOR = neue Funktionen ohne nötige Anpassungen,
MAJOR = Änderungen, die eine Anpassung der Einrichtung erfordern (bei `0.x` noch jederzeit möglich).

Ein Release entsteht auf GitHub unter *Releases → Draft a new release* mit einem neuen Tag `vX.Y.Z`
auf `main`. Der Tag startet die Action; nach erfolgreichen Tests erscheinen die Images:

| Image-Tag | Bedeutung |
|---|---|
| `0.1.0` | genau dieses Release |
| `0.1` | neuestes Release der Reihe 0.1.x (Fehlerkorrekturen kommen automatisch) |
| `latest` | aktueller Stand von `main` |
| `sha-…` | ein bestimmter Commit |

Bei jedem Release bitte auch `version` in `web/package.json` anpassen (per Pull Request).

## Projektstruktur

```
backend/sdu/app.py        Routen, Immich-Proxy (Upload-Streaming), Einstellungen, statische Dateien
backend/sdu/auth.py       OIDC-Login und Sitzungen
backend/sdu/store.py      Benutzereinstellungen (AES-256-GCM)
backend/sdu/immich.py     Immich-API-Zugriff, Verbindungstest
backend/tests/            pytest
web/src/components/       React-Komponenten (Einstellungen, Auswahl, Tage/Kacheln, Album, Fortschritt)
web/src/lib/controller.js Ablauf: Einlesen, Abgleich, Upload, Alben
web/src/lib/exif.js       EXIF-Leser (Datum, Kamera, eingebettetes Vorschaubild)
web/src/lib/thumbs.js     Vorschaubilder von der SD-Karte (lazy, max. 3 parallel)
web/src/workers/          SHA-1 im Web Worker
deploy/traefik/           Traefik-Beispiele (Labels, dynamic-Datei, statischer Ausschnitt)
test/                     Mock-Immich, Mock-OIDC, authentik-Setup, E2E-Tests
```

## Lizenz

[MIT](LICENSE) © 2026 Dominik Laton

Die Lizenztexte der im Frontend gebündelten Bibliotheken (React u. a.) erzeugt der Build
automatisch; der laufende Container liefert sie unter `/THIRD-PARTY-LICENSES.md` aus.
