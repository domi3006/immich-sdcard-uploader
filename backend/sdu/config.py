# SPDX-FileCopyrightText: 2026 Dominik Laton
# SPDX-License-Identifier: MIT
"""Configuration from environment variables."""
from __future__ import annotations

import os
import re
from dataclasses import dataclass, field
from pathlib import Path


def _bool(v: str | None) -> bool:
    return bool(re.match(r"^(1|true|yes|on)$", v or "", re.I))


def norm_url(u: str | None) -> str:
    u = (u or "").strip().rstrip("/")
    return u[:-4] if u.endswith("/api") else u


def _list(v: str | None, lower: bool = False) -> list[str]:
    items = [s.strip() for s in (v or "").split(",") if s.strip()]
    return [s.lower() for s in items] if lower else items


@dataclass(frozen=True)
class Config:
    port: int = 3000
    static_dir: Path = Path(__file__).resolve().parent.parent / "static"
    data_dir: Path = Path(__file__).resolve().parent.parent / "data"
    public_url: str = ""
    device_id: str = "sony-a6000-sd-uploader"
    tls_cert: str = ""
    tls_key: str = ""
    session_days: float = 30.0
    # single user
    immich_url: str = ""
    api_key: str = ""
    app_password: str = ""
    album_prefix: str = ""
    insecure_tls: bool = False
    # multi-user (OIDC)
    oidc_issuer: str = ""
    oidc_client_id: str = ""
    oidc_client_secret: str = ""
    oidc_scopes: str = "openid profile email"
    oidc_name: str = "authentik"
    oidc_groups: list[str] = field(default_factory=list)
    allowed_hosts: list[str] = field(default_factory=list)
    allow_insecure_tls_setting: bool = False

    @property
    def mode(self) -> str:
        return "oidc" if self.oidc_issuer else "single"


def load(env: dict[str, str] | None = None) -> Config:
    e = os.environ if env is None else env
    kw = {}
    if e.get("STATIC_DIR"):
        kw["static_dir"] = Path(e["STATIC_DIR"])
    if e.get("DATA_DIR"):
        kw["data_dir"] = Path(e["DATA_DIR"])
    return Config(
        port=int(e.get("PORT") or 3000),
        public_url=norm_url(e.get("PUBLIC_URL")),
        device_id=e.get("DEVICE_ID") or "sony-a6000-sd-uploader",
        tls_cert=e.get("TLS_CERT_FILE") or "",
        tls_key=e.get("TLS_KEY_FILE") or "",
        session_days=float(e.get("SESSION_DAYS") or 30),
        immich_url=norm_url(e.get("IMMICH_URL")),
        api_key=e.get("IMMICH_API_KEY") or "",
        app_password=e.get("APP_PASSWORD") or "",
        album_prefix=e.get("ALBUM_PREFIX") or e.get("DEFAULT_ALBUM") or "",
        insecure_tls=_bool(e.get("IMMICH_INSECURE_TLS")),
        oidc_issuer=e.get("OIDC_ISSUER") or "",
        oidc_client_id=e.get("OIDC_CLIENT_ID") or "",
        oidc_client_secret=e.get("OIDC_CLIENT_SECRET") or "",
        oidc_scopes=e.get("OIDC_SCOPES") or "openid profile email",
        oidc_name=e.get("OIDC_PROVIDER_NAME") or "authentik",
        oidc_groups=_list(e.get("OIDC_ALLOWED_GROUPS")),
        allowed_hosts=_list(e.get("ALLOWED_IMMICH_HOSTS"), lower=True),
        allow_insecure_tls_setting=_bool(e.get("ALLOW_INSECURE_TLS_SETTING")),
        **kw,
    )


def validate(cfg: Config) -> None:
    """Exits with a clear message if required values are missing."""
    if cfg.mode == "oidc":
        if not cfg.oidc_client_id or not cfg.oidc_client_secret:
            raise SystemExit("ERROR: OIDC_CLIENT_ID and OIDC_CLIENT_SECRET must be set.")
        if not re.match(r"^https?://", cfg.public_url):
            raise SystemExit("ERROR: PUBLIC_URL (e.g. https://sd.example.com) must be set in OIDC mode.")
    elif not cfg.immich_url or not cfg.api_key:
        raise SystemExit("ERROR: Set either OIDC_ISSUER (multi-user) or IMMICH_URL + IMMICH_API_KEY (single user).")
