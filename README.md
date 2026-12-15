# SD card → Immich

[![Tests and Docker image](https://github.com/domi3006/immich-sdcard-uploader/actions/workflows/docker.yml/badge.svg)](https://github.com/domi3006/immich-sdcard-uploader/actions/workflows/docker.yml)
[![Security scan](https://github.com/domi3006/immich-sdcard-uploader/actions/workflows/security.yml/badge.svg)](https://github.com/domi3006/immich-sdcard-uploader/actions/workflows/security.yml)

Upload photos and videos from your camera's SD card straight to **Immich** **with your Android
phone** – no app, no computer. Plug the card into the phone with a small card reader, open a web
page in Chrome, pick what you want and tap "Upload". Built for the **Sony α6000**, but works with
other cameras as well.

> 🤝 **Developed together** by Dominik Laton ([@domi3006](https://github.com/domi3006)) and
> **Claude** (AI assistant by Anthropic) in Claude Code: Dominik contributed the requirements and
> ideas and set the direction, Claude wrote and tested the code.

<table>
  <tr>
    <td align="center" width="33%">
      <h3>📱 Upload photos</h3>
      For everyone who uploads photos from an SD card to Immich with their phone.<br><br>
      <a href="#usage"><b>→ Using it on the phone</b></a>
    </td>
    <td align="center" width="33%">
      <h3>🖥️ Set up the server</h3>
      For the person who runs Immich and installs the uploader.<br><br>
      <a href="#setup"><b>→ Server setup</b></a>
    </td>
    <td align="center" width="33%">
      <h3>🛠️ Contribute</h3>
      How the app is built, tests and working on the code.<br><br>
      <a href="CONTRIBUTING.md"><b>→ CONTRIBUTING.md</b></a>
    </td>
  </tr>
</table>

> ℹ️ The app's user interface is currently in German. Button labels below are quoted as they
> appear in the app, with a translation in parentheses.

---

<a id="usage"></a>

# 📱 Part 1 – Using it on the phone

## What the app does

- Shows all photos and videos on the card, **grouped by capture day**, with small thumbnails.
- Detects what is **already in Immich** and uploads only new files.
- You decide **which days or pictures** are uploaded.
- Automatically creates **one album per day** – you can change the name.
- Photos the camera stores twice (**RAW + JPG**) show up in Immich as **one picture**.

## What you need

- An Android phone with **Chrome**
- A **card reader** for the phone's USB port (USB-C or micro-USB, "OTG")
- An **Immich account**
- The **address of the app** (e.g. `https://sd.example.com`) and, if needed, login details – you
  get them from the person who runs your Immich server

<a id="one-time-setup"></a>

## One-time setup

1. Open the app's address in Chrome and **sign in**.
2. The first time, the **settings** open. You need:
   - the **address of your Immich server**, e.g. `https://immich.example.com`
   - an **API key** from Immich – this is how you get it:
     1. Open Immich in the browser → your profile picture at the top right → **Account Settings**
     2. **API Keys** → **New API Key**, name e.g. "SD card"
     3. Choose **"All"** permissions (or at least: `asset.upload`, `asset.read`,
        `asset.update`, `user.read`, `album.read`, `album.create`, `albumAsset.create`, `stack.create`)
     4. Copy the key shown and paste it into the app
   - optionally an **album prefix**: the beginning of the automatic album names
     (leave empty = camera name, e.g. `a6000`)
3. Tap **"Verbindung testen & speichern"** (test connection & save). Done.

You can open the settings again at any time via ⚙️.

**Tip:** In the Chrome menu choose **"Add to Home screen"** – the app then starts like any other app.

## Uploading photos

1. **Insert the card**: SD card into the card reader, card reader into the phone.
2. Tap **"SD-Karte / Ordner wählen"** (choose SD card / folder), select the USB storage in the
   dialog and allow access. If this button is missing: **"Einzelne Dateien wählen"** (choose
   individual files) → USB storage → `DCIM` → `100MSDCF` → ⋮ → "Select all".
3. **Select**: The app shows the pictures by day. What is already in Immich is marked.
   Select or deselect whole days with the checkbox, single pictures by tapping them.
   Quick selection: **Alle** (all), **Keine** (none), **Nur neue** (only new).
4. **Check the albums**: Every day gets its own album (e.g. `a6000-2025.07.14`). Change the name
   right at the day (e.g. "Anna's wedding") or clear the field if the day should not get an album.
   ↺ restores the original name. Alternatively: one album for everything or none at all.
5. Tap **"Hochladen"** (upload). Keep the screen on and Chrome in the foreground until
   "Fertig" (done) appears.

![Preview grouped by capture day](docs/screen-preview.png)

## Good to know

- **Cancelling is no problem**: Next time the app detects what is already uploaded and only uploads the rest.
- **Failed files** can be uploaded again with "Fehlgeschlagene erneut versuchen" (retry failed).
- **RAW + JPG**: In Immich you see the JPG; the RAW sits behind it in the same stack. Only the JPG goes into the album.
- **Without a capture date** (e.g. edited pictures) the file date is used.
- **Videos** are uploaded too, the camera's small preview files are not.
- The card is **only read** – nothing on it is deleted or changed.

---

<a id="setup"></a>

# 🖥️ Part 2 – Server setup

The uploader runs as a **Docker container** next to Immich. Every user enters their own Immich
server and API key in the app; the keys are stored encrypted on the server and never sent back to
the browser.

```
[SD card] → card reader → Android Chrome ──HTTPS──► sd-uploader (Docker) ──► Immich
                                 │                          ▲
                                 └────── sign-in ──► authentik
```

Two modes:

| | Multi-user (recommended) | Single user |
|---|---|---|
| Sign-in | via **authentik** | none or a shared password |
| Immich account | everyone their own | one fixed account for all |
| HTTPS | required | recommended (without HTTPS only "choose individual files") |

## Multi-user with authentik

### 1. Create an application in authentik

1. **Applications → Applications → "Create with Provider"**:
   - Provider type: **OAuth2/OpenID Connect**
   - Name: `SD Uploader`, slug: `sd-uploader`
   - Authorization flow: `default-provider-authorization-implicit-consent`
   - Client type: **Confidential**
   - **Redirect URI** (strict): `https://sd.example.com/auth/callback`
2. Note the **client ID**, **client secret** and the **issuer** (at the provider under "OpenID
   Configuration Issuer", e.g. `https://auth.example.com/application/o/sd-uploader/`).
3. Optionally allow only certain groups: a group binding on the application in authentik, or
   `OIDC_ALLOWED_GROUPS` in the `.env`.

### 2. Start the uploader

```bash
cp .env.example .env
nano .env        # PUBLIC_URL, OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET
docker compose up -d
```

### 3. Make it reachable via HTTPS

The app must be reachable at **exactly the `PUBLIC_URL`** – through your reverse proxy with HTTPS:
`https://sd.example.com` → `http://<docker-host>:3000`.

Important for large videos: **do not limit upload size or timeouts.**

- **Nginx / Nginx Proxy Manager:** `client_max_body_size 0;` and `proxy_request_buffering off;`
- **Traefik:** Ready-made examples (Docker labels or a file for the dynamic configuration) are in
  [`deploy/traefik/`](deploy/traefik/). Adjust host name, entrypoint, certificate resolver and network.

> ⚠️ **Traefik v3 aborts requests after 60 seconds** – video uploads often take longer.
> Set this in the **static** configuration for the entrypoint:
>
> ```yaml
> entryPoints:
>   websecure:
>     transport:
>       respondingTimeouts:
>         readTimeout: 0
> ```
>
> See [`deploy/traefik/traefik.example.yml`](deploy/traefik/traefik.example.yml). Do not use a
> `buffering` middleware for the uploader.

The container must be able to reach authentik at the issuer URL. With your own certificate
authority: mount the certificate and set `SSL_CERT_FILE=/certs/ca.pem` (applies to Immich as well).

Then give the users the address – they set up the rest themselves ([Part 1](#one-time-setup)).

## Single user without sign-in

In the `.env`, leave `OIDC_ISSUER` empty and set `IMMICH_URL` and `IMMICH_API_KEY` instead,
optionally `APP_PASSWORD` (see "Option B" in [`.env.example`](.env.example)).

## Configuration (`.env`)

| Variable | Mode | Description |
|---|---|---|
| `PUBLIC_URL` | multi-user, required | Address of the app, e.g. `https://sd.example.com` |
| `OIDC_ISSUER` | multi-user, required | Issuer URL of the authentik provider |
| `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` | multi-user, required | From the authentik provider |
| `OIDC_PROVIDER_NAME` | multi-user | Text on the sign-in button (default `authentik`) |
| `OIDC_ALLOWED_GROUPS` | multi-user | Only members of these groups (comma-separated) |
| `OIDC_SCOPES` | multi-user | Default `openid profile email` |
| `ALLOWED_IMMICH_HOSTS` | multi-user | Only these Immich servers may be entered |
| `ALLOW_INSECURE_TLS_SETTING` | multi-user | Users may accept self-signed Immich certificates |
| `SESSION_DAYS` | multi-user | How long a sign-in stays valid (default 30 days) |
| `SECRET_KEY` | multi-user | ≥ 32 characters; empty = generated automatically and stored |
| `IMMICH_URL` | both | Single user: Immich server; multi-user: suggestion in the settings |
| `IMMICH_API_KEY` | single user, required | API key |
| `APP_PASSWORD` | single user | Password for access |
| `ALBUM_PREFIX` | single user | Beginning of the automatic album names (empty = camera model) |
| `IMMICH_INSECURE_TLS` | single user | Accept a self-signed Immich certificate |
| `HOST_PORT` | both | Port on the server (default 3000) |
| `TLS_CERT_FILE` / `TLS_KEY_FILE` | both | HTTPS directly in the container instead of a reverse proxy |

## Updates and versions

```bash
docker compose pull && docker compose up -d
```

The image line in `docker-compose.yml` decides which version runs:

| Entry | Meaning |
|---|---|
| `ghcr.io/domi3006/immich-sdcard-uploader:latest` | always the newest state |
| `…:1` | **recommended**: newest version 1.x – new features, bug fixes and security updates without having to change your setup |
| `…:1.0` | only bug fixes and security updates of the 1.0 series, no new features |
| `…:1.0.0` | exactly this version, never changes |

What changed is listed under [Releases](https://github.com/domi3006/immich-sdcard-uploader/releases).
The image runs on regular servers (amd64) and on the Raspberry Pi (arm64).

## Backup

The users' settings and the encryption key are stored in the Docker volume `sdu-data` – please
include it in your backups. If the key is lost or `SECRET_KEY` changes, all users have to enter
their API key again. Data is kept across updates.

## Security

- Sign-in via authentik, optionally only for certain groups.
- API keys are stored encrypted and never sent back to the browser.
- `ALLOWED_IMMICH_HOSTS` defines which Immich servers may be entered.
- The container runs without administrator privileges.
- **Daily security scan** for known vulnerabilities (CVEs) in all dependencies and in the Docker
  image – the "Security scan" badge at the top shows the result.
- **Weekly security patches**: If there are new security updates, the current version is
  automatically rebuilt, tested and published as the next patch version (e.g. `1.0.0` →
  `1.0.1`). With `:1` or `:1.0` in the image entry they arrive via `docker compose pull`. `latest`
  is rebuilt weekly as well.

Details: [CONTRIBUTING.md → Security](CONTRIBUTING.md#security).

---

## 🛠️ Contributing

How the app is built, running it locally, tests and how changes get into the project:
**[CONTRIBUTING.md](CONTRIBUTING.md)**.

## License

[MIT](LICENSE) © 2026 Dominik Laton. The license texts of the bundled libraries are shown by the
running app at `/THIRD-PARTY-LICENSES.md`.
