# SD-Karte → Immich

[![Tests und Docker-Image](https://github.com/domi3006/immich-sdcard-uploader/actions/workflows/docker.yml/badge.svg)](https://github.com/domi3006/immich-sdcard-uploader/actions/workflows/docker.yml)
[![Sicherheits-Scan](https://github.com/domi3006/immich-sdcard-uploader/actions/workflows/security.yml/badge.svg)](https://github.com/domi3006/immich-sdcard-uploader/actions/workflows/security.yml)

Fotos und Videos von der Kamera-SD-Karte direkt **mit dem Android-Handy** in **Immich** hochladen –
ohne App, ohne Computer. Du steckst die Karte mit einem kleinen Kartenleser ans Handy, öffnest
eine Webseite in Chrome, wählst aus und tippst auf „Hochladen“. Entwickelt für die **Sony α6000**,
funktioniert aber auch mit anderen Kameras.

> 🤝 **Gemeinsam entwickelt** von Dominik Laton ([@domi3006](https://github.com/domi3006)) und
> **Claude** (KI-Assistent von Anthropic) in Claude Code: Dominik hat die Anforderungen und Ideen
> eingebracht und die Richtung vorgegeben, Claude hat den Code geschrieben und getestet.

<table>
  <tr>
    <td align="center" width="33%">
      <h3>📱 Fotos hochladen</h3>
      Für alle, die mit dem Handy Fotos von der SD-Karte in Immich laden.<br><br>
      <a href="#nutzung"><b>→ Nutzung am Handy</b></a>
    </td>
    <td align="center" width="33%">
      <h3>🖥️ Server einrichten</h3>
      Für die Person, die Immich betreibt und den Uploader installiert.<br><br>
      <a href="#einrichtung"><b>→ Einrichtung auf dem Server</b></a>
    </td>
    <td align="center" width="33%">
      <h3>🛠️ Mitentwickeln</h3>
      Aufbau der App, Tests und Mitarbeit am Code.<br><br>
      <a href="CONTRIBUTING.md"><b>→ CONTRIBUTING.md</b></a>
    </td>
  </tr>
</table>

---

<a id="nutzung"></a>

# 📱 Teil 1 – Nutzung am Handy

## Was die App kann

- Zeigt alle Fotos und Videos der Karte, **sortiert nach Aufnahmetag**, mit kleinen Vorschaubildern.
- Erkennt, was **schon in Immich ist**, und lädt nur Neues hoch.
- Du entscheidest, **welche Tage oder Bilder** hochgeladen werden.
- Legt automatisch **ein Album pro Tag** an – den Namen kannst du ändern.
- Fotos, die die Kamera doppelt speichert (**RAW + JPG**), erscheinen in Immich als **ein Bild**.

## Was du brauchst

- Ein Android-Handy mit **Chrome**
- Einen **Kartenleser** für den USB-Anschluss des Handys (USB-C bzw. Micro-USB, „OTG“)
- Ein **Immich-Konto**
- Die **Adresse der App** (z. B. `https://sd.example.com`) und ggf. Zugangsdaten – bekommst du von
  der Person, die euren Immich-Server betreibt

## Einmalig einrichten

1. Die Adresse der App in Chrome öffnen und **anmelden**.
2. Beim ersten Mal öffnen sich die **Einstellungen**. Dort brauchst du:
   - die **Adresse deines Immich-Servers**, z. B. `https://immich.example.com`
   - einen **API-Schlüssel** aus Immich – so bekommst du ihn:
     1. Immich im Browser öffnen → oben rechts auf dein Profilbild → **Kontoeinstellungen**
     2. **API-Schlüssel** → **Neuer API-Schlüssel**, Name z. B. „SD-Karte“
     3. Bei den Rechten **„Alle“** wählen (oder mindestens: `asset.upload`, `asset.read`,
        `asset.update`, `user.read`, `album.read`, `album.create`, `albumAsset.create`, `stack.create`)
     4. Den angezeigten Schlüssel kopieren und in der App einfügen
   - optional einen **Album-Präfix**: der Anfang der automatischen Albumnamen
     (leer lassen = Name der Kamera, z. B. `a6000`)
3. **„Verbindung testen & speichern“** tippen. Fertig.

Die Einstellungen erreichst du später jederzeit über ⚙️.

**Tipp:** Im Chrome-Menü **„Zum Startbildschirm hinzufügen“** – dann startet die App wie jede andere App.

## Fotos hochladen

1. **Karte einstecken**: SD-Karte in den Kartenleser, Kartenleser ans Handy.
2. **„SD-Karte / Ordner wählen“** tippen, im Dialog den USB-Speicher auswählen und den Zugriff erlauben.
   Falls dieser Knopf fehlt: **„Einzelne Dateien wählen“** → USB-Speicher → `DCIM` → `100MSDCF` → ⋮ → „Alle auswählen“.
3. **Auswählen**: Die App zeigt die Bilder nach Tagen. Was schon in Immich ist, wird markiert.
   Ganze Tage über das Häkchen, einzelne Bilder durch Antippen an- oder abwählen.
   Schnellwahl: **Alle**, **Keine**, **Nur neue**.
4. **Alben prüfen**: Jeder Tag bekommt ein eigenes Album (z. B. `a6000-2025.07.14`). Den Namen direkt
   am Tag ändern (z. B. „Hochzeit Anna“) oder das Feld leeren, wenn der Tag kein Album bekommen soll.
   ↺ stellt den ursprünglichen Namen wieder her. Alternativ: ein Album für alles oder gar keins.
5. **„Hochladen“** tippen. Bildschirm anlassen und Chrome im Vordergrund lassen, bis „Fertig“ erscheint.

![Vorschau nach Aufnahmetagen](docs/screen-preview.png)

## Gut zu wissen

- **Abbrechen ist kein Problem**: Beim nächsten Mal erkennt die App, was schon oben ist, und lädt nur den Rest.
- **Fehlgeschlagene Dateien** lassen sich mit „Fehlgeschlagene erneut versuchen“ nachladen.
- **RAW + JPG**: In Immich siehst du das JPG; das RAW liegt dahinter im selben Stapel. Ins Album kommt nur das JPG.
- **Ohne Aufnahmedatum** (z. B. bearbeitete Bilder) wird das Datum der Datei verwendet.
- **Videos** werden mit hochgeladen, die kleinen Vorschaubilder der Kamera nicht.
- Die Karte wird **nur gelesen** – es wird nichts darauf gelöscht oder verändert.

---

<a id="einrichtung"></a>

# 🖥️ Teil 2 – Einrichtung auf dem Server

Der Uploader läuft als **Docker-Container** neben Immich. Jeder Benutzer trägt in der App seinen
eigenen Immich-Server und API-Schlüssel ein; die Schlüssel werden verschlüsselt auf dem Server
gespeichert und nie an den Browser zurückgegeben.

```
[SD-Karte] → Kartenleser → Android-Chrome ──HTTPS──► sd-uploader (Docker) ──► Immich
                                  │                          ▲
                                  └──── Anmeldung ──► authentik
```

Zwei Betriebsarten:

| | Mehrbenutzer (empfohlen) | Einzelbenutzer |
|---|---|---|
| Anmeldung | über **authentik** | keine oder ein gemeinsames Passwort |
| Immich-Konto | jeder sein eigenes | ein festes für alle |
| HTTPS | nötig | empfohlen (ohne HTTPS nur „Einzelne Dateien wählen“) |

## Mehrbenutzer mit authentik

### 1. Anwendung in authentik anlegen

1. **Anwendungen → Anwendungen → „Mit Provider erstellen“**:
   - Provider-Typ: **OAuth2/OpenID Connect**
   - Name: `SD Uploader`, Slug: `sd-uploader`
   - Autorisierungs-Flow: `default-provider-authorization-implicit-consent`
   - Client-Typ: **Vertraulich (Confidential)**
   - **Redirect-URI** (strict): `https://sd.example.com/auth/callback`
2. **Client-ID**, **Client-Secret** und den **Issuer** notieren (beim Provider unter „OpenID
   Configuration Issuer“, z. B. `https://auth.example.com/application/o/sd-uploader/`).
3. Optional nur bestimmte Gruppen zulassen: Gruppen-Bindung an die Anwendung in authentik oder
   `OIDC_ALLOWED_GROUPS` in der `.env`.

### 2. Uploader starten

```bash
cp .env.example .env
nano .env        # PUBLIC_URL, OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET
docker compose up -d
```

### 3. Über HTTPS erreichbar machen

Die App muss über **genau die `PUBLIC_URL`** erreichbar sein – über deinen Reverse-Proxy mit HTTPS:
`https://sd.example.com` → `http://<docker-host>:3000`.

Wichtig für große Videos: **Upload-Größe und Zeitlimit nicht begrenzen.**

- **Nginx / Nginx Proxy Manager:** `client_max_body_size 0;` und `proxy_request_buffering off;`
- **Traefik:** Fertige Beispiele (Docker-Labels oder Datei für die dynamische Konfiguration) liegen in
  [`deploy/traefik/`](deploy/traefik/). Hostname, Entrypoint, Zertifikats-Resolver und Netzwerk anpassen.

> ⚠️ **Traefik v3 bricht Anfragen nach 60 Sekunden ab** – Video-Uploads dauern oft länger.
> In der **statischen** Konfiguration für den Entrypoint setzen:
>
> ```yaml
> entryPoints:
>   websecure:
>     transport:
>       respondingTimeouts:
>         readTimeout: 0
> ```
>
> Siehe [`deploy/traefik/traefik.example.yml`](deploy/traefik/traefik.example.yml). Keine
> `buffering`-Middleware für den Uploader verwenden.

Der Container muss authentik unter der Issuer-URL erreichen. Bei einer eigenen Zertifizierungsstelle:
Zertifikat einhängen und `SSL_CERT_FILE=/certs/ca.pem` setzen (gilt auch für Immich).

Danach den Benutzern die Adresse geben – den Rest richten sie selbst ein ([Teil 1](#einmalig-einrichten)).

## Einzelbenutzer ohne Anmeldung

In der `.env` `OIDC_ISSUER` leer lassen und stattdessen `IMMICH_URL` und `IMMICH_API_KEY` setzen,
optional `APP_PASSWORD` (siehe „Variante B“ in [`.env.example`](.env.example)).

## Konfiguration (`.env`)

| Variable | Betriebsart | Beschreibung |
|---|---|---|
| `PUBLIC_URL` | Mehrbenutzer, Pflicht | Adresse der App, z. B. `https://sd.example.com` |
| `OIDC_ISSUER` | Mehrbenutzer, Pflicht | Issuer-URL des authentik-Providers |
| `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` | Mehrbenutzer, Pflicht | Aus dem authentik-Provider |
| `OIDC_PROVIDER_NAME` | Mehrbenutzer | Text auf dem Anmelde-Knopf (Standard `authentik`) |
| `OIDC_ALLOWED_GROUPS` | Mehrbenutzer | Nur Mitglieder dieser Gruppen (kommagetrennt) |
| `OIDC_SCOPES` | Mehrbenutzer | Standard `openid profile email` |
| `ALLOWED_IMMICH_HOSTS` | Mehrbenutzer | Nur diese Immich-Server dürfen eingetragen werden |
| `ALLOW_INSECURE_TLS_SETTING` | Mehrbenutzer | Benutzer dürfen selbstsignierte Immich-Zertifikate akzeptieren |
| `SESSION_DAYS` | Mehrbenutzer | Wie lange eine Anmeldung gilt (Standard 30 Tage) |
| `SECRET_KEY` | Mehrbenutzer | ≥ 32 Zeichen; leer = wird automatisch erzeugt und gespeichert |
| `IMMICH_URL` | beide | Einzelbenutzer: Immich-Server; Mehrbenutzer: Vorschlag in den Einstellungen |
| `IMMICH_API_KEY` | Einzelbenutzer, Pflicht | API-Schlüssel |
| `APP_PASSWORD` | Einzelbenutzer | Passwort für den Zugang |
| `ALBUM_PREFIX` | Einzelbenutzer | Anfang der automatischen Albumnamen (leer = Kameramodell) |
| `IMMICH_INSECURE_TLS` | Einzelbenutzer | Selbstsigniertes Immich-Zertifikat akzeptieren |
| `HOST_PORT` | beide | Port auf dem Server (Standard 3000) |
| `TLS_CERT_FILE` / `TLS_KEY_FILE` | beide | HTTPS direkt im Container statt über einen Reverse-Proxy |

## Updates und Versionen

```bash
docker compose pull && docker compose up -d
```

Welche Version läuft, legt die Image-Zeile in `docker-compose.yml` fest:

| Eintrag | Bedeutung |
|---|---|
| `ghcr.io/domi3006/immich-sdcard-uploader:latest` | immer der neueste Stand |
| `…:1` | **empfohlen**: neueste Version 1.x – neue Funktionen, Fehlerkorrekturen und Sicherheitsupdates, ohne dass du an der Einrichtung etwas ändern musst |
| `…:1.0` | nur Fehlerkorrekturen und Sicherheitsupdates der Reihe 1.0, keine neuen Funktionen |
| `…:1.0.0` | genau diese Version, ändert sich nie |

Was sich geändert hat, steht unter [Releases](https://github.com/domi3006/immich-sdcard-uploader/releases).
Das Image läuft auf normalen Servern (amd64) und auf dem Raspberry Pi (arm64).

## Datensicherung

Die Einstellungen der Benutzer und der Schlüssel zum Verschlüsseln liegen im Docker-Volume `sdu-data`
– bitte mitsichern. Geht der Schlüssel verloren oder ändert sich `SECRET_KEY`, müssen alle Benutzer
ihren API-Schlüssel neu eingeben. Bei Updates bleiben die Daten erhalten.

## Sicherheit

- Anmeldung über authentik, optional nur für bestimmte Gruppen.
- API-Schlüssel verschlüsselt gespeichert, nie an den Browser zurückgegeben.
- Mit `ALLOWED_IMMICH_HOSTS` legst du fest, welche Immich-Server eingetragen werden dürfen.
- Der Container läuft ohne Administratorrechte.
- **Täglicher Sicherheits-Scan** auf bekannte Schwachstellen (CVEs) in allen Abhängigkeiten und im
  Docker-Image – das Ergebnis zeigt das Abzeichen „Sicherheits-Scan“ oben.
- **Wöchentliche Sicherheits-Patches**: Gibt es neue Sicherheitsupdates, wird die aktuelle Version
  automatisch neu gebaut, getestet und als nächste Patch-Version veröffentlicht (z. B. `1.0.0` →
  `1.0.1`). Mit `:1` oder `:1.0` im Image-Eintrag kommen sie per `docker compose pull` an. Auch `latest`
  wird wöchentlich neu gebaut.

Details: [CONTRIBUTING.md → Sicherheit](CONTRIBUTING.md#sicherheit).

---

## 🛠️ Mitmachen

Aufbau der App, lokales Starten, Tests und wie Änderungen ins Projekt kommen:
**[CONTRIBUTING.md](CONTRIBUTING.md)**.

## Lizenz

[MIT](LICENSE) © 2026 Dominik Laton. Die Lizenztexte der mitgelieferten Bibliotheken zeigt die
laufende App unter `/THIRD-PARTY-LICENSES.md`.
