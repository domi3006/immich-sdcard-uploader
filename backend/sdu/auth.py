# SPDX-FileCopyrightText: 2026 Dominik Laton
# SPDX-License-Identifier: MIT
"""Sessions (HMAC-signed cookies) and OpenID Connect login (e.g. authentik).

Authorization code flow with PKCE, confidential client. The ID token comes directly from the token
endpoint via TLS; according to OIDC Core 3.1.3.7 the TLS validation may then replace the signature
check. iss, aud, exp and nonce are checked. Cookie format compatible with the earlier Node.js version.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import time
from urllib.parse import urlencode

import httpx


def b64u(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def b64u_dec(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


class Sessions:
    def __init__(self, secret: str, secure: bool, days: float):
        self._key = hashlib.sha256(("sdu-mac:" + secret).encode()).digest()
        self.secure = secure
        self.max_age = round(days * 86400)

    def sign(self, obj: dict) -> str:
        payload = b64u(json.dumps(obj, separators=(",", ":"), ensure_ascii=False).encode())
        mac = b64u(hmac.new(self._key, payload.encode(), hashlib.sha256).digest())
        return f"{payload}.{mac}"

    def verify(self, token: str | None) -> dict | None:
        if not token or "." not in token:
            return None
        payload, mac = token.split(".", 1)
        expect = hmac.new(self._key, payload.encode(), hashlib.sha256).digest()
        try:
            if not hmac.compare_digest(b64u_dec(mac), expect):
                return None
            obj = json.loads(b64u_dec(payload))
        except (ValueError, TypeError):
            return None
        if not isinstance(obj, dict) or not obj.get("exp") or obj["exp"] < time.time():
            return None
        return obj

    def cookie(self, name: str, value: str, max_age: int) -> str:
        parts = [f"{name}={value}", "Path=/", "HttpOnly", "SameSite=Lax", f"Max-Age={max_age}"]
        if self.secure:
            parts.append("Secure")
        return "; ".join(parts)

    def clear(self, name: str) -> str:
        return self.cookie(name, "", 0)

    def create(self, user: dict) -> str:
        return self.cookie("sdu_session", self.sign({**user, "exp": int(time.time()) + self.max_age}), self.max_age)


class OidcError(Exception):
    pass


class OidcClient:
    def __init__(self, http: httpx.AsyncClient, *, issuer: str, client_id: str, client_secret: str,
                 redirect_uri: str, post_logout_uri: str, scopes: str, allowed_groups: list[str]):
        self.http = http
        self.issuer = issuer.rstrip("/")
        self.client_id = client_id
        self.client_secret = client_secret
        self.redirect_uri = redirect_uri
        self.post_logout_uri = post_logout_uri
        self.scopes = scopes
        self.allowed_groups = allowed_groups
        self._meta: dict | None = None
        self._meta_at = 0.0

    async def discover(self) -> dict:
        if self._meta and time.time() - self._meta_at < 3600:
            return self._meta
        r = await self.http.get(self.issuer + "/.well-known/openid-configuration", timeout=20)
        meta = r.json() if r.status_code == 200 else None
        if not meta or "authorization_endpoint" not in meta:
            raise OidcError(f"OIDC discovery failed (HTTP {r.status_code})")
        self._meta, self._meta_at = meta, time.time()
        return meta

    async def begin(self) -> tuple[str, dict]:
        m = await self.discover()
        state, nonce, verifier = b64u(secrets.token_bytes(24)), b64u(secrets.token_bytes(24)), b64u(secrets.token_bytes(48))
        challenge = b64u(hashlib.sha256(verifier.encode()).digest())
        query = urlencode({
            "response_type": "code", "client_id": self.client_id, "redirect_uri": self.redirect_uri,
            "scope": self.scopes, "state": state, "nonce": nonce,
            "code_challenge": challenge, "code_challenge_method": "S256",
        })
        sep = "&" if "?" in m["authorization_endpoint"] else "?"
        flow = {"state": state, "nonce": nonce, "verifier": verifier, "exp": int(time.time()) + 600}
        return m["authorization_endpoint"] + sep + query, flow

    async def finish(self, params, flow: dict | None) -> dict:
        if params.get("error"):
            raise OidcError(f"Sign-in rejected: {params.get('error_description') or params.get('error')}")
        if not flow or not params.get("state") or params.get("state") != flow.get("state"):
            raise OidcError("Invalid sign-in state – please sign in again")
        code = params.get("code")
        if not code:
            raise OidcError("No authorization code received")

        m = await self.discover()
        r = await self.http.post(m["token_endpoint"], timeout=20, headers={"accept": "application/json"}, data={
            "grant_type": "authorization_code", "code": code, "redirect_uri": self.redirect_uri,
            "client_id": self.client_id, "client_secret": self.client_secret, "code_verifier": flow["verifier"],
        })
        tok = r.json() if r.headers.get("content-type", "").startswith("application/json") else {}
        if r.status_code != 200 or not tok.get("id_token"):
            raise OidcError(f"Token request failed (HTTP {r.status_code}{': ' + tok['error'] if tok.get('error') else ''})")
        claims = decode_jwt(tok["id_token"])
        if str(claims.get("iss", "")).rstrip("/") != str(m.get("issuer") or self.issuer).rstrip("/"):
            raise OidcError("ID token: wrong issuer (iss)")
        aud = claims.get("aud")
        if self.client_id not in (aud if isinstance(aud, list) else [aud]):
            raise OidcError("ID token: wrong audience (aud)")
        if not claims.get("exp") or claims["exp"] < time.time() - 60:
            raise OidcError("ID token expired")
        if claims.get("nonce") != flow.get("nonce"):
            raise OidcError("ID token: nonce does not match")
        if not claims.get("sub"):
            raise OidcError("ID token without sub")

        info = dict(claims)
        if m.get("userinfo_endpoint") and tok.get("access_token"):
            ui = await self.http.get(m["userinfo_endpoint"], timeout=20, headers={"authorization": f"Bearer {tok['access_token']}"})
            if ui.status_code == 200:
                data = ui.json()
                if data.get("sub") == claims["sub"]:
                    info.update(data)
        groups = [str(g) for g in info.get("groups") or []] if isinstance(info.get("groups"), list) else []
        if self.allowed_groups and not any(g in self.allowed_groups for g in groups):
            raise OidcError("No access: the user is in none of the allowed groups")
        return {
            "sub": str(claims["sub"]),
            "name": info.get("name") or info.get("preferred_username") or info.get("nickname") or info.get("email") or "User",
            "email": info.get("email") or "",
        }

    async def logout_url(self) -> str | None:
        try:
            m = await self.discover()
        except Exception:
            return None
        end = m.get("end_session_endpoint")
        if not end:
            return None
        sep = "&" if "?" in end else "?"
        return end + sep + urlencode({"client_id": self.client_id, "post_logout_redirect_uri": self.post_logout_uri})


def decode_jwt(jwt: str) -> dict:
    parts = str(jwt).split(".")
    if len(parts) != 3:
        raise OidcError("ID token is not in JWT format")
    return json.loads(b64u_dec(parts[1]))


def parse_cookies(header: str | None) -> dict[str, str]:
    out = {}
    for part in (header or "").split(";"):
        if "=" in part:
            k, v = part.split("=", 1)
            out[k.strip()] = v.strip()
    return out
