# SD-Karte → Immich (Web-App)

Lädt Fotos, RAWs und Videos von einer SD-Karte (z. B. aus der **Sony α6000**) über den
**Chrome-Browser eines Android-Handys** in **Immich** hoch. Auf dem Handy wird nichts installiert.
Du brauchst nur einen USB-C-/Micro-USB-OTG-Kartenleser.

> 🤝 **Gemeinsam entwickelt** von Dominik Laton ([@domi3006](https://github.com/domi3006)) und
> **Claude** (KI-Assistent von Anthropic) in Claude Code: Dominik hat die Anforderungen und Ideen
> eingebracht und die Richtung vorgegeben, Claude hat den Code geschrieben und getestet.

[![Docker-Image](https://github.com/domi3006/immich-sdcard-uploader/actions/workflows/docker.yml/badge.svg)](https://github.com/domi3006/immich-sdcard-uploader/actions/workflows/docker.yml)

```
[SD-Karte] → OTG-Leser → Android-Chrome ──HTTPS──► sd-uploader (Docker) ──► Immich des Benutzers
                                │                         ▲
                                └──── Login ──► authentik (OIDC)
```

Diese Anleitung richtet sich an alle, die den Uploader **einrichten und benutzen**. Technische
Hintergründe, Tests und die Mitarbeit am Code stehen in **[CONTRIBUTING.md](CONTRIBUTING.md)**.

## Funktionen

- **Mehrere Benutzer mit authentik-Login (OpenID Connect)**: Jeder meldet sich mit seinem
  authentik-Konto an und trägt in den Einstellungen seinen **eigenen Immich-Server und API-Key** ein.
  Der Key wird beim Speichern geprüft und verschlüsselt auf dem Server abgelegt.
  Optional nur für bestimmte authentik-Gruppen bzw. nur bestimmte Immich-Server.
- Alternativ **Einzelbenutzer-Modus** ohne Anmeldung (ein fester Immich-Server).
- **Ganze SD-Karte als Ordner wählen** (über HTTPS) oder einzelne Dateien (funktioniert immer).
  Die Sony-Ordnerstruktur wird erkannt; Vorschau- und Verwaltungsdateien der Kamera werden übersprungen.
- Filter: Fotos / RAW / Videos
- **Vorschau nach Aufnahmetagen** mit Vorschaubildern direkt von der Karte: ganze Tage oder einzelne
  Bilder ab- und anwählen, um nur einen Teil der Karte zu importieren. Schnellwahl „Alle / Keine / Nur neue“.
- **Bereits hochgeladene Fotos werden erkannt** und als „in Immich“ markiert – sie werden nicht
  noch einmal hochgeladen.
- **RAW+JPG als Stapel**: JPG und ARW einer Aufnahme werden in Immich gestapelt (in der Zeitleiste
  ein Bild, das JPG vorne). Ins Album kommt nur das JPG. Reine ARW-Aufnahmen werden ganz normal hochgeladen.
- **Aufnahmedatum** aus den Bilddaten; fehlt es, wird das Datum der Datei verwendet.
- **Alben** – Standard: **ein Album pro Aufnahmetag**, automatisch benannt **`<Präfix>-JJJJ.MM.TT`**.
  - Jeder Tag hat in der Vorschau sein eigenes Albumfeld: Namen anpassen (z. B. „Hochzeit Anna“),
    mit ↺ zurücksetzen oder leeren, damit dieser Tag kein Album bekommt.
  - Alternativ: ein Album für die ganze Auswahl (automatisch `<Präfix>-JJJJ.MM.TT-JJJJ.MM.TT`,
    frei änderbar) oder kein Album.
  - Präfix pro Benutzer einstellbar; ohne Präfix wird das Kameramodell verwendet
    (`ILCE-6000` → `a6000`), sonst `kamera`.
- Upload mit Fortschrittsanzeige und automatischen Wiederholungen, auch für große Videos.
- Unterstützt Immich v1.1xx, v2.x und v3+ (automatisch erkannt).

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
(amd64 und arm64, z. B. Raspberry Pi). Welche Image-Version du eintragen kannst, steht unter
[Versionen und Updates](#versionen-und-updates).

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

**Daten:** Benutzereinstellungen und der automatisch erzeugte Schlüssel liegen im Docker-Volume
`sdu-data` (`/data/users.json`, `/data/secret.key`). Bitte mitsichern. Geht `secret.key` verloren
oder ändert sich `SECRET_KEY`, müssen alle Benutzer ihren API-Key neu eingeben.

## Versionen und Updates

| Image-Tag | Wofür |
|---|---|
| `latest` | immer der neueste Stand (jede übernommene Änderung) |
| `0.1` | neuestes Release der Reihe 0.1.x – bekommt nur Fehlerkorrekturen |
| `0.1.0` | genau dieses Release, ändert sich nie |

Die verfügbaren Versionen und ihre Änderungen stehen unter
[Releases](https://github.com/domi3006/immich-sdcard-uploader/releases). Aktualisieren:

```bash
docker compose pull && docker compose up -d
```

Das Daten-Volume bleibt dabei erhalten; gespeicherte Einstellungen und Anmeldungen bleiben gültig
(auch beim Wechsel von der früheren Node.js-Fassung).

## Sicherheit

- Anmeldung über authentik (OpenID Connect); die Sitzung liegt in einem geschützten Cookie.
- API-Keys werden verschlüsselt gespeichert und nie an den Browser zurückgegeben.
- Mit `ALLOWED_IMMICH_HOSTS` lässt sich festlegen, welche Immich-Server eingetragen werden dürfen.
- Der Container läuft als unprivilegierter Benutzer.

Details zur Umsetzung: [CONTRIBUTING.md → Sicherheit](CONTRIBUTING.md#sicherheit).

## Mitmachen

Wie die App aufgebaut ist, wie man sie lokal startet und testet und wie Änderungen per Pull Request
in das Projekt kommen, beschreibt **[CONTRIBUTING.md](CONTRIBUTING.md)**.

## Lizenz

[MIT](LICENSE) © 2026 Dominik Laton

Die Lizenztexte der mitgelieferten Bibliotheken (React u. a.) liefert der laufende Container unter
`/THIRD-PARTY-LICENSES.md` aus.
