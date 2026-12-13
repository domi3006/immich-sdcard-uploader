# SD-Karte → Immich (Web-App)

Lädt Fotos, RAWs und Videos von einer SD-Karte (z. B. aus der **Sony α6000**) über den
**Chrome-Browser eines Android-Handys** in **Immich** hoch. Auf dem Handy wird nichts installiert.
Du brauchst nur einen USB-C-/Micro-USB-OTG-Kartenleser.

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
- **Duplikaterkennung vor dem Upload** (SHA-1 im Browser + Immich `bulk-upload-check`)
- Upload mit Fortschritt, 2 parallelen Uploads und automatischen Wiederholungen;
  große Videos werden ohne Zwischenspeicherung an Immich durchgestreamt
- Optional: alle Bilder einem **Album** hinzufügen (Standard-Album pro Benutzer einstellbar)
- Unterstützt Immich v1.1xx/v2.x und v3+/v4 – automatisch erkannt
- Keine externen npm-Abhängigkeiten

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
docker compose up -d --build
```

Die App muss über **genau die `PUBLIC_URL`** aufgerufen werden (Redirect-URI!). Empfohlen ist dein
vorhandener Reverse-Proxy (Nginx Proxy Manager, Traefik, Caddy …) mit HTTPS:
`https://sd.example.com` → `http://<docker-host>:3000`. Dabei das Upload-Limit aufheben
(Nginx: `client_max_body_size 0;` und `proxy_request_buffering off;`).

Der Uploader-Container muss authentik unter der Issuer-URL erreichen können. Bei einer eigenen
CA: Zertifikat einhängen und `NODE_EXTRA_CA_CERTS=/certs/ca.pem` setzen.

### 3. Jeder Benutzer am Handy

1. `https://sd.example.com` in Chrome öffnen → **„Anmelden mit authentik“**
2. Beim ersten Mal öffnen sich die **Einstellungen**:
   - **Immich-Server-URL**, z. B. `https://immich.example.com`
   - **API-Key**: in Immich unter *Kontoeinstellungen → API-Schlüssel → Neuer API-Schlüssel*.
     Rechte: `asset.upload`, `asset.read`, `user.read`, `album.read`, `album.create`, `albumAsset.create`
     (oder „Alle“)
   - optional **Standard-Album**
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
3. Die App prüft, was schon in Immich liegt: *gefunden / neu / schon in Immich*.
4. Optional Album eintragen → **Hochladen**. Bildschirm an und Chrome im Vordergrund lassen.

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
| `DEFAULT_ALBUM` | Einzel | vorausgefülltes Album |
| `IMMICH_INSECURE_TLS` | Einzel | selbstsigniertes Immich-Zertifikat akzeptieren |
| `HOST_PORT` | beide | Port auf dem Host (Standard 3000) |
| `TLS_CERT_FILE` / `TLS_KEY_FILE` | beide | HTTPS direkt im Container |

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
| `test/run-tests.sh` | Baut den Container und testet mit Playwright (**Android-/Pixel-7-Emulation**) gegen Mock-Immich (v2 und v3, nach offizieller OpenAPI-Spezifikation): Einzelbenutzer, Passwortschutz, Mehrbenutzer mit Mock-OIDC |
| `test/run-authentik-test.sh` | Startet ein **echtes authentik** (postgres, redis, server, worker), richtet Provider, Gruppen und Benutzer per API ein und testet den kompletten Login/Logout und die Benutzereinstellungen |

Geprüft wird u. a.: Login, Gruppen-Beschränkung, erstes Einrichten, falscher API-Key, unerlaubter Host,
getrennte Immich-Server je Benutzer, verschlüsselte Ablage, Sitzung über Container-Neustart, Abmelden,
abgelehnte gefälschte Cookies und Cross-Site-Anfragen, Ordner-Scan einer a6000-Karte, 300-MB-Video,
Duplikate, Alben, Zugriff ohne HTTPS.

```bash
cd test && ./run-tests.sh && ./run-authentik-test.sh   # benötigt Docker, Node 20+ und Playwright
```

## Projektstruktur

```
server/server.js   Routen, Immich-Proxy, Einstellungen
server/auth.js     OIDC-Login und Sitzungen
server/store.js    Benutzereinstellungen (verschlüsselt)
server/http.js     HTTP-Client-Helfer
public/            Web-App (HTML/CSS/JS, Web Worker für Prüfsummen)
test/              Mock-Immich, Mock-OIDC, authentik-Setup, E2E-Tests
```
