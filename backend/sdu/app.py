# SPDX-FileCopyrightText: 2026 Dominik Laton
# SPDX-License-Identifier: MIT
"""Immich SD card uploader – web/proxy server (Starlette).

Modes:
 - OIDC (multi-user, e.g. authentik): OIDC_ISSUER/OIDC_CLIENT_ID/OIDC_CLIENT_SECRET/PUBLIC_URL set.
   Every user enters their own Immich server and API key in the settings.
 - Single user: IMMICH_URL + IMMICH_API_KEY from the environment (optionally APP_PASSWORD).

The Immich API key never leaves the server; uploads are streamed to Immich 1:1.
"""
from __future__ import annotations

import base64
import contextlib
import hashlib
import hmac
import html
import json
import mimetypes
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote, urlsplit

import httpx
from starlette.applications import Starlette
from starlette.requests import ClientDisconnect, Request
from starlette.responses import FileResponse, JSONResponse, PlainTextResponse, RedirectResponse, Response
from starlette.routing import Route

from . import config as config_mod
from .auth import OidcClient, OidcError, Sessions, parse_cookies
from .immich import Conn, Immich, ImmichError, user_name, validate_url
from .store import Store, load_secret

API_KEY_BAD = re.compile(r"\s")
UPLOAD_TIMEOUT = httpx.Timeout(None, connect=30, write=120, read=300)


def log(*a) -> None:
    ts = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    print(ts, *a, file=sys.stdout, flush=True)


def send(status: int, obj, headers: dict | None = None) -> Response:
    body = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode()
    h = {"cache-control": "no-store", **(headers or {})}
    return Response(body, status, headers=h, media_type="application/json; charset=utf-8")


def redirect(location: str, cookies: list[str] = ()) -> Response:
    r = RedirectResponse(location, 302, headers={"cache-control": "no-store"})
    for c in cookies:
        r.headers.append("set-cookie", c)
    return r


def html_error(status: int, msg: str, cookies: list[str] = ()) -> Response:
    page = f"""<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign-in</title><body style="font-family:system-ui;background:#12151b;color:#e8eaef;padding:24px">
<h1 style="font-size:1.3rem">Sign-in failed</h1><p>{html.escape(str(msg))}</p><p><a style="color:#4f8cff" href="/auth/login">Try again</a></p></body>"""
    r = Response(page, status, media_type="text/html; charset=utf-8", headers={"cache-control": "no-store"})
    for c in cookies:
        r.headers.append("set-cookie", c)
    return r


class BadBody(Exception):
    pass


async def read_json(request: Request, limit: int = 5 * 1024 * 1024) -> dict:
    size, chunks = 0, []
    async for c in request.stream():
        size += len(c)
        if size > limit:
            raise BadBody("Request too large")
        chunks.append(c)
    try:
        data = json.loads(b"".join(chunks).decode("utf-8") or "{}")
    except ValueError as e:
        raise BadBody("Invalid JSON") from e
    if not isinstance(data, dict):
        raise BadBody("Invalid JSON")
    return data


MIME = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
    ".woff2": "font/woff2", ".md": "text/plain; charset=utf-8",
}


# Quick check: at most this many time ranges or result pages (1000 assets each) per request
MAX_KNOWN_RANGES = 400
MAX_KNOWN_PAGES = 200


def create_app(cfg: config_mod.Config | None = None) -> Starlette:
    cfg = cfg or config_mod.load()
    config_mod.validate(cfg)
    mode = cfg.mode
    static_root = cfg.static_dir.resolve()

    store: Store | None = None
    sessions: Sessions | None = None
    oidc: OidcClient | None = None
    oidc_http = httpx.AsyncClient(timeout=20)
    immich = Immich()

    if mode == "oidc":
        secret = load_secret(cfg.data_dir)
        store = Store(cfg.data_dir, secret)
        sessions = Sessions(secret, secure=cfg.public_url.startswith("https:"), days=cfg.session_days)
        oidc = OidcClient(
            oidc_http, issuer=cfg.oidc_issuer, client_id=cfg.oidc_client_id, client_secret=cfg.oidc_client_secret,
            redirect_uri=cfg.public_url + "/auth/callback", post_logout_uri=cfg.public_url + "/",
            scopes=cfg.oidc_scopes, allowed_groups=cfg.oidc_groups,
        )

    single_conn = Conn(cfg.immich_url, cfg.api_key, cfg.insecure_tls, cfg.album_prefix)
    pw_hash = hashlib.sha256(cfg.app_password.encode()).digest()

    # ------------------------------------------------------------ Helpers
    def session_user(request: Request) -> dict | None:
        return sessions.verify(parse_cookies(request.headers.get("cookie")).get("sdu_session"))

    def require_user(request: Request, need_conn: bool = True):
        """Returns (user, conn) or a ready error response."""
        if mode == "single":
            return {"sub": "local", "name": None, "email": ""}, single_conn
        user = session_user(request)
        if not user:
            return send(401, {"error": "Not signed in", "login": "auth/login"})
        c = store.get_connection(user["sub"])
        conn = Conn(c["immichUrl"], c["apiKey"], c["insecureTls"], c["albumPrefix"]) if c else None
        if need_conn and not conn:
            return send(409, {"error": "Please enter the Immich server and API key in the settings first", "needsSettings": True})
        return user, conn

    def same_origin(request: Request) -> bool:
        origin = request.headers.get("origin")
        if not origin:
            return True  # older browsers / same page without Origin; SameSite=Lax protects as well
        try:
            o = urlsplit(origin)
            if cfg.public_url:
                p = urlsplit(cfg.public_url)
                if (o.scheme, o.netloc.lower()) == (p.scheme, p.netloc.lower()):
                    return True
            host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or "").split(",")[0].strip()
            return bool(o.netloc) and o.netloc.lower() == host.lower()
        except ValueError:
            return False

    def basic_auth_ok(request: Request) -> bool:
        if not cfg.app_password:
            return True
        h = request.headers.get("authorization", "")
        if not h.startswith("Basic "):
            return False
        try:
            decoded = base64.b64decode(h[6:]).decode("utf-8", "replace")
        except ValueError:
            return False
        pw = decoded.split(":", 1)[1] if ":" in decoded else decoded
        return hmac.compare_digest(hashlib.sha256(pw.encode()).digest(), pw_hash)

    # ------------------------------------------------------------ Auth routes
    async def login(request: Request) -> Response:
        try:
            url, flow = await oidc.begin()
        except Exception as e:  # noqa: BLE001
            log("login error", e)
            return html_error(502, f"Identity provider not reachable: {e}")
        return redirect(url, [sessions.cookie("sdu_oidc", sessions.sign(flow), 600)])

    async def callback(request: Request) -> Response:
        flow = sessions.verify(parse_cookies(request.headers.get("cookie")).get("sdu_oidc"))
        try:
            u = await oidc.finish(request.query_params, flow)
        except (OidcError, httpx.HTTPError, ValueError) as e:
            log("callback error", e)
            return html_error(403, str(e), [sessions.clear("sdu_oidc")])
        store.touch(u["sub"], u)
        log("login", u["sub"], u["email"] or u["name"])
        return redirect(cfg.public_url + "/", [sessions.create(u), sessions.clear("sdu_oidc")])

    async def logout(request: Request) -> Response:
        target = await oidc.logout_url() or cfg.public_url + "/"
        return redirect(target, [sessions.clear("sdu_session")])

    # ------------------------------------------------------------ App API
    async def me(request: Request) -> Response:
        if mode == "single":
            return send(200, {"mode": "single", "user": None, "settingsEditable": False, "configured": True})
        user = session_user(request)
        if not user:
            return send(200, {"mode": "oidc", "user": None, "providerName": cfg.oidc_name, "login": "auth/login"})
        return send(200, {
            "mode": "oidc",
            "providerName": cfg.oidc_name,
            "user": {"name": user.get("name"), "email": user.get("email")},
            "settingsEditable": True,
            "configured": store.get_connection(user["sub"]) is not None,
            "settings": store.get_public(user["sub"]) or {"immichUrl": "", "hasApiKey": False, "albumPrefix": "", "insecureTls": False},
            "defaultImmichUrl": cfg.immich_url,
            "allowInsecureTls": cfg.allow_insecure_tls_setting,
            "allowedHosts": cfg.allowed_hosts,
        })

    async def save_settings(request: Request) -> Response:
        ctx = require_user(request, need_conn=False)
        if isinstance(ctx, Response):
            return ctx
        user, _ = ctx
        try:
            body = await read_json(request, 64 * 1024)
        except BadBody as e:
            return send(400, {"error": str(e)})
        try:
            immich_url = validate_url(body.get("immichUrl"), cfg.allowed_hosts)
            new_key = str(body.get("apiKey") or "").strip()
            api_key = new_key or store.get_raw_api_key(user["sub"])
            if not api_key:
                raise ValueError("API key missing")
            if len(api_key) > 256 or API_KEY_BAD.search(api_key):
                raise ValueError("API key has an invalid format")
        except ValueError as e:
            return send(400, {"error": str(e)})
        insecure = cfg.allow_insecure_tls_setting and bool(body.get("insecureTls"))
        prefix = str(body.get("albumPrefix") or "").strip()[:100]
        try:
            result = await immich.test_connection(Conn(immich_url, api_key, insecure))
        except ImmichError as e:
            return send(422, {"error": f"Connection test failed: {e}"})
        store.save(user["sub"], user, {"immichUrl": immich_url, "apiKey": new_key, "albumPrefix": prefix, "insecureTls": insecure})
        log("settings saved", user["sub"], immich_url)
        return send(200, {"ok": True, **result, "settings": store.get_public(user["sub"])})

    async def delete_settings(request: Request) -> Response:
        ctx = require_user(request, need_conn=False)
        if isinstance(ctx, Response):
            return ctx
        store.delete(ctx[0]["sub"])
        log("settings deleted", ctx[0]["sub"])
        return send(200, {"ok": True})

    async def get_config(request: Request) -> Response:
        ctx = require_user(request)
        if isinstance(ctx, Response):
            return ctx
        _, conn = ctx
        try:
            v = await immich.version(conn)
            status, info = await immich.json(conn, "GET", "/users/me")
        except ImmichError as e:
            log("config error", e)
            return send(502, {"ok": False, "error": f"Immich not reachable: {e}"})
        return send(200, {
            "ok": True,
            "immichVersion": f"{v['major']}.{v['minor']}.{v['patch']}",
            # Up to Immich v2.x deviceAssetId/deviceId are required fields, removed in v3.
            "legacyFields": v["major"] < 3,
            "deviceId": cfg.device_id,
            "user": user_name(info) if status == 200 else None,
            "userWarning": None if status == 200
            else "Immich rejects the API key – please check the settings" if status == 401
            else f"User info not readable (HTTP {status}) – check the API key permissions",
            "albumPrefix": conn.album_prefix,
        })

    async def check(request: Request) -> Response:
        ctx = require_user(request)
        if isinstance(ctx, Response):
            return ctx
        try:
            body = await read_json(request)
        except BadBody as e:
            return send(400, {"error": str(e)})
        if not isinstance(body.get("assets"), list):
            return send(400, {"error": "assets missing"})
        assets = [{"id": a["id"], "checksum": a["checksum"]} for a in body["assets"]
                  if isinstance(a, dict) and isinstance(a.get("id"), str) and isinstance(a.get("checksum"), str)]
        try:
            status, j = await immich.json(ctx[1], "POST", "/assets/bulk-upload-check", {"assets": assets})
        except ImmichError as e:
            return send(502, {"error": str(e)})
        if status != 200:
            return send(status, {"error": (j.get("message") if isinstance(j, dict) else j) or "Error"})
        return send(200, j)

    async def known(request: Request) -> Response:
        """Quick check without checksums: searches Immich (metadata search) within the time range of the
        shots for assets with the same file name AND the same file size. The card does not have to be
        read completely for this. What is not found here, Immich detects as a duplicate on upload."""
        ctx = require_user(request)
        if isinstance(ctx, Response):
            return ctx
        try:
            body = await read_json(request)
        except BadBody as e:
            return send(400, {"error": str(e)})
        ranges = [r for r in body.get("ranges") or [] if isinstance(r, dict)
                  and isinstance(r.get("after"), str) and isinstance(r.get("before"), str)][:MAX_KNOWN_RANGES]
        files = [f for f in body.get("files") or [] if isinstance(f, dict) and isinstance(f.get("id"), str)
                 and isinstance(f.get("name"), str) and isinstance(f.get("size"), int)]
        if not ranges or not files:
            return send(400, {"error": "ranges and files required"})
        wanted = {(f["name"], f["size"]) for f in files}
        found: dict[tuple[str, int], dict] = {}
        pages = 0
        for r in ranges:
            page = 1
            while page and pages < MAX_KNOWN_PAGES:
                pages += 1
                try:
                    status, j = await immich.json(ctx[1], "POST", "/search/metadata", {
                        "takenAfter": r["after"], "takenBefore": r["before"], "size": 1000, "page": page,
                        "withExif": True, "withDeleted": True,
                    })
                except ImmichError as e:
                    return send(502, {"error": str(e)})
                if status != 200 or not isinstance(j, dict):
                    return send(status if status >= 400 else 502,
                                {"error": (j.get("message") if isinstance(j, dict) else j) or "Error"})
                res = j.get("assets") or {}
                for a in res.get("items") or []:
                    key = (a.get("originalFileName"), (a.get("exifInfo") or {}).get("fileSizeInByte"))
                    if key in wanted and key not in found:
                        found[key] = {"assetId": a.get("id"), "isTrashed": bool(a.get("isTrashed"))}
                nxt = res.get("nextPage")
                page = int(nxt) if nxt else 0
        results = [{"id": f["id"], **found[(f["name"], f["size"])]} for f in files if (f["name"], f["size"]) in found]
        return send(200, {"results": results, "complete": pages < MAX_KNOWN_PAGES})

    async def upload(request: Request) -> Response:
        """The upload is streamed to Immich 1:1 (no buffering)."""
        ctx = require_user(request)
        if isinstance(ctx, Response):
            return ctx
        user, conn = ctx
        ct = request.headers.get("content-type", "")
        if not ct.startswith("multipart/form-data"):
            return send(400, {"error": "multipart/form-data expected"})
        headers = {"x-api-key": conn.api_key, "content-type": ct, "accept": "application/json"}
        if request.headers.get("content-length"):
            headers["content-length"] = request.headers["content-length"]

        async def body():
            async for chunk in request.stream():
                if chunk:
                    yield chunk

        try:
            r = await immich.client(conn).post(
                conn.immich_url + "/api/assets", content=body(), headers=headers,
                # Unlimited total duration (large videos), but do not hang forever if Immich
                # disappears on the way: 2 min without progress while sending, 5 min for the response.
                timeout=UPLOAD_TIMEOUT,
            )
        except ClientDisconnect:
            log("upload aborted by client", user["sub"])
            return send(499, {"error": "Client aborted"})
        except httpx.HTTPError as e:
            msg = "Timeout" if isinstance(e, httpx.TimeoutException) else str(e) or type(e).__name__
            log("upload upstream error", type(e).__name__, msg)
            return send(502, {"error": f"Connection to Immich interrupted ({msg})"})
        try:
            j = r.json()
        except ValueError:
            j = None
        if r.status_code >= 400:
            log("upload rejected", user["sub"], r.status_code, r.text[:300])
        return send(r.status_code, j if j is not None else {"error": r.text[:500] or f"HTTP {r.status_code}"})

    async def album(request: Request) -> Response:
        ctx = require_user(request)
        if isinstance(ctx, Response):
            return ctx
        user, conn = ctx
        try:
            body = await read_json(request)
        except BadBody as e:
            return send(400, {"error": str(e)})
        name = str(body.get("name") or "").strip()
        ids = [x for x in body.get("assetIds") or [] if isinstance(x, str)] if isinstance(body.get("assetIds"), list) else []
        if not name:
            return send(400, {"error": "Album name missing"})
        if not ids:
            return send(200, {"added": 0})
        try:
            status, albums = await immich.json(conn, "GET", "/albums")
            if status != 200:
                return send(502, {"error": f"Albums not readable (HTTP {status})"})
            found = next((a for a in albums or [] if isinstance(a, dict) and a.get("albumName") == name), None)
            if not found:
                status, found = await immich.json(conn, "POST", "/albums", {"albumName": name})
                if status not in (200, 201) or not isinstance(found, dict):
                    return send(502, {"error": f"Album could not be created (HTTP {status})"})
                log("album created", user["sub"], name, found.get("id"))
            added = 0
            for i in range(0, len(ids), 500):
                status, res = await immich.json(conn, "PUT", f"/albums/{quote(str(found['id']), safe='')}/assets", {"ids": ids[i:i + 500]})
                if status != 200:
                    return send(502, {"error": f"Adding failed (HTTP {status})"})
                added += sum(1 for x in res or [] if isinstance(x, dict) and x.get("success"))
        except ImmichError as e:
            return send(502, {"error": str(e)})
        return send(200, {"albumId": found["id"], "added": added})

    async def stack(request: Request) -> Response:
        """Combines related files (e.g. JPG + ARW) into one stack in Immich.
        The first ID becomes the cover of the stack."""
        ctx = require_user(request)
        if isinstance(ctx, Response):
            return ctx
        user, conn = ctx
        try:
            body = await read_json(request, 64 * 1024)
        except BadBody as e:
            return send(400, {"error": str(e)})
        ids = body.get("assetIds")
        if not isinstance(ids, list) or not all(isinstance(x, str) and x for x in ids) or not 2 <= len(set(ids)) <= 50:
            return send(400, {"error": "assetIds: 2 to 50 IDs expected"})
        ids = list(dict.fromkeys(ids))
        try:
            status, res = await immich.json(conn, "POST", "/stacks", {"assetIds": ids})
            if status == 404:  # Immich before v1.112: stacks via stackParentId
                status, res = await immich.json(conn, "PUT", "/assets", {"ids": ids[1:], "stackParentId": ids[0]})
                if status in (200, 204):
                    return send(200, {"stackId": None, "primaryAssetId": ids[0]})
        except ImmichError as e:
            return send(502, {"error": str(e)})
        if status in (401, 403):
            return send(502, {"error": "API key has no permission to stack (\"stack.create\", \"asset.update\")"})
        if status not in (200, 201) or not isinstance(res, dict):
            msg = res.get("message") if isinstance(res, dict) else None
            return send(502, {"error": f"Stack could not be created (HTTP {status}){': ' + str(msg) if msg else ''}"})
        return send(200, {"stackId": res.get("id"), "primaryAssetId": res.get("primaryAssetId", ids[0])})

    # ------------------------------------------------------------ Static files (React build)
    def static(request: Request) -> Response:
        rel = request.url.path
        if rel in ("", "/"):
            rel = "/index.html"
        try:
            file = (static_root / rel.lstrip("/")).resolve()
        except (OSError, ValueError):
            return PlainTextResponse("Invalid path", 400)
        if static_root not in file.parents or not file.is_file():
            return PlainTextResponse("Not found", 404)
        ext = file.suffix.lower()
        # Vite assets carry a content hash in their name → may be cached permanently.
        hashed = "assets" in file.relative_to(static_root).parts[:1]
        headers = {
            "cache-control": "public, max-age=31536000, immutable" if hashed else "no-cache",
            "x-content-type-options": "nosniff",
            "referrer-policy": "same-origin",
        }
        if ext == ".html":
            headers["x-frame-options"] = "DENY"
        media = MIME.get(ext) or mimetypes.guess_type(file.name)[0] or "application/octet-stream"
        return FileResponse(file, headers=headers, media_type=media)

    # ------------------------------------------------------------ Router
    app_routes = {
        ("/app/me", "GET"): me,
        ("/app/config", "GET"): get_config,
        ("/app/check", "POST"): check,
        ("/app/known", "POST"): known,
        ("/app/upload", "POST"): upload,
        ("/app/album", "POST"): album,
        ("/app/stack", "POST"): stack,
    }
    if mode == "oidc":
        app_routes[("/app/settings", "PUT")] = save_settings
        app_routes[("/app/settings", "DELETE")] = delete_settings
    auth_routes = {
        ("/auth/login", "GET"): login,
        ("/auth/callback", "GET"): callback,
        ("/auth/logout", "GET"): logout,
        ("/auth/logout", "POST"): logout,
    }

    async def dispatch(request: Request) -> Response:
        p, m = request.url.path, request.method
        if p == "/healthz":
            return send(200, {"ok": True, "mode": mode})
        if mode == "single" and not basic_auth_ok(request):
            return PlainTextResponse("Sign-in required", 401,
                                     headers={"www-authenticate": 'Basic realm="Immich SD Uploader", charset="UTF-8"'})
        if mode == "oidc" and p.startswith("/auth/"):
            h = auth_routes.get((p, m))
            return await h(request) if h else send(404, {"error": "Unknown endpoint"})
        if p.startswith("/app/"):
            if m not in ("GET", "HEAD") and not same_origin(request):
                return send(403, {"error": "Foreign origin rejected"})
            h = app_routes.get((p, m))
            return await h(request) if h else send(404, {"error": "Unknown endpoint"})
        if m in ("GET", "HEAD"):
            return static(request)
        return Response(status_code=405)

    async def handler(request: Request) -> Response:
        try:
            return await dispatch(request)
        except ClientDisconnect:
            return Response(status_code=499)
        except Exception as e:  # noqa: BLE001
            log("unhandled", repr(e))
            return send(500, {"error": "Internal error"})

    @contextlib.asynccontextmanager
    async def lifespan(_app):
        where = f"{'https' if cfg.tls_cert else 'http'}://0.0.0.0:{cfg.port}"
        if mode == "oidc":
            log(f"Immich SD Uploader (multi-user, OIDC: {cfg.oidc_issuer}) running on {where}, public {cfg.public_url}")
            try:
                await oidc.discover()
                log("OIDC-Discovery ok")
            except Exception as e:  # noqa: BLE001
                log(f"WARNUNG: {e}")
        else:
            log(f"Immich SD Uploader (single user) running on {where} -> {cfg.immich_url}")
        yield
        await immich.aclose()
        await oidc_http.aclose()

    methods = ["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"]
    return Starlette(routes=[Route("/{path:path}", handler, methods=methods)], lifespan=lifespan)
