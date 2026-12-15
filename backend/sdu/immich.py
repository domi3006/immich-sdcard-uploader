# SPDX-FileCopyrightText: 2026 Dominik Laton
# SPDX-License-Identifier: MIT
"""Access to the Immich API on behalf of a user."""
from __future__ import annotations

import time
from dataclasses import dataclass
from urllib.parse import urlsplit

import httpx

from .config import norm_url


@dataclass(frozen=True)
class Conn:
    immich_url: str
    api_key: str
    insecure_tls: bool = False
    album_prefix: str = ""


class ImmichError(Exception):
    pass


class Immich:
    """Keeps one HTTP client with and one without certificate validation (reused connections)."""

    def __init__(self) -> None:
        limits = httpx.Limits(max_connections=50, max_keepalive_connections=10)
        self.secure = httpx.AsyncClient(limits=limits, timeout=30)
        self.insecure = httpx.AsyncClient(limits=limits, timeout=30, verify=False)
        self._versions: dict[str, tuple[float, dict]] = {}

    def client(self, conn: Conn) -> httpx.AsyncClient:
        return self.insecure if conn.insecure_tls else self.secure

    async def aclose(self) -> None:
        await self.secure.aclose()
        await self.insecure.aclose()

    async def json(self, conn: Conn, method: str, path: str, body=None) -> tuple[int, object]:
        """Returns (status, JSON or text)."""
        try:
            r = await self.client(conn).request(
                method, conn.immich_url + "/api" + path, json=body,
                headers={"x-api-key": conn.api_key, "accept": "application/json"},
            )
        except httpx.HTTPError as e:
            raise ImmichError(_net_msg(e)) from e
        try:
            return r.status_code, r.json()
        except ValueError:
            return r.status_code, r.text

    async def version(self, conn: Conn) -> dict:
        c = self._versions.get(conn.immich_url)
        if c and time.time() - c[0] < 300:
            return c[1]
        status, j = await self.json(conn, "GET", "/server/version")
        if status == 404:  # very old versions
            status, j = await self.json(conn, "GET", "/server-info/version")
        if status == 401:
            raise ImmichError("API key is rejected by Immich")
        if status != 200 or not isinstance(j, dict) or not isinstance(j.get("major"), int):
            raise ImmichError(f"no Immich response at {conn.immich_url} (HTTP {status})")
        v = {"major": j["major"], "minor": j.get("minor", 0), "patch": j.get("patch", 0)}
        self._versions[conn.immich_url] = (time.time(), v)
        return v

    async def test_connection(self, conn: Conn) -> dict:
        """Checks URL + key against Immich. Returns {version, user, warnings}."""
        v = await self.version(conn)
        status, me = await self.json(conn, "GET", "/users/me")
        if status == 401:
            raise ImmichError("API key is rejected by Immich")
        warnings = []
        if status != 200:
            warnings.append(f"User info not readable (HTTP {status}) – permission \"user.read\" missing?")
        chk, _ = await self.json(conn, "POST", "/assets/bulk-upload-check", {"assets": []})
        if chk in (401, 403):
            raise ImmichError("API key has no upload permission (\"asset.upload\")")
        al, _ = await self.json(conn, "GET", "/albums")
        if al != 200:
            warnings.append("Albums not readable – the album function is not available")
        return {
            "version": f"{v['major']}.{v['minor']}.{v['patch']}",
            "user": user_name(me) if status == 200 else None,
            "warnings": warnings,
        }


def user_name(me) -> str | None:
    return (me.get("name") or me.get("email")) if isinstance(me, dict) else None


def validate_url(raw, allowed_hosts: list[str]) -> str:
    s = norm_url(str(raw or ""))
    try:
        u = urlsplit(s)
        hostname = (u.hostname or "").lower()
        port = u.port
    except ValueError as e:
        raise ValueError("Invalid URL") from e
    if u.scheme not in ("http", "https") and u.scheme:
        raise ValueError("URL must start with http:// or https://")
    if not u.scheme or not hostname:
        raise ValueError("Invalid URL")
    if u.username or u.password:
        raise ValueError("URL must not contain credentials")
    if u.query or u.fragment or "?" in s or "#" in s:
        raise ValueError("URL must not contain parameters")
    if allowed_hosts:
        hp = f"{hostname}:{port}" if port else hostname
        if hostname not in allowed_hosts and hp not in allowed_hosts:
            raise ValueError(f"Server not allowed (allowed: {', '.join(allowed_hosts)})")
    host = f"[{hostname}]" if ":" in hostname else hostname
    netloc = f"{host}:{port}" if port else host
    return norm_url(f"{u.scheme}://{netloc}{u.path}")


def _net_msg(e: Exception) -> str:
    cause = e.__cause__ or e.__context__
    msg = str(e) or type(e).__name__
    if cause and str(cause) and str(cause) not in msg:
        msg = f"{msg} ({cause})"
    return msg
