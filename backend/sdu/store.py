# SPDX-FileCopyrightText: 2026 Dominik Laton
# SPDX-License-Identifier: MIT
"""Persistent user settings (JSON in the data volume), API keys encrypted with AES-256-GCM.

The file format is compatible with the earlier Node.js version: existing users.json and
secret.key files are reused unchanged.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import secrets
import threading
from datetime import datetime, timezone
from pathlib import Path

from cryptography.hazmat.primitives.ciphers.aead import AESGCM


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class Store:
    def __init__(self, data_dir: Path, secret: str):
        self.file = Path(data_dir) / "users.json"
        self._aes = AESGCM(hashlib.sha256(("sdu-enc:" + secret).encode()).digest())
        self._lock = threading.Lock()
        Path(data_dir).mkdir(parents=True, exist_ok=True)
        try:
            self.users: dict[str, dict] = json.loads(self.file.read_text("utf-8"))
        except FileNotFoundError:
            self.users = {}
        except (OSError, ValueError) as e:
            raise SystemExit(f"ERROR: {self.file} is not readable: {e}") from e

    # ------------------------------------------------------------------ Crypto
    def encrypt(self, text: str) -> str:
        iv = os.urandom(12)
        ct = self._aes.encrypt(iv, text.encode(), None)  # ciphertext || 16 byte tag
        b64 = lambda b: base64.b64encode(b).decode()  # noqa: E731
        return ":".join(["v1", b64(iv), b64(ct[-16:]), b64(ct[:-16])])

    def decrypt(self, blob: str) -> str:
        v, iv, tag, data = str(blob).split(":")
        if v != "v1":
            raise ValueError("Unknown format")
        raw = base64.b64decode(data) + base64.b64decode(tag)
        return self._aes.decrypt(base64.b64decode(iv), raw, None).decode()

    # ------------------------------------------------------------------ Reading
    @staticmethod
    def _prefix(u: dict) -> str:
        p = u.get("albumPrefix")
        return p if p is not None else (u.get("defaultAlbum") or "")

    def get_public(self, sub: str) -> dict | None:
        u = self.users.get(sub)
        if not u:
            return None
        return {
            "immichUrl": u.get("immichUrl") or "",
            "hasApiKey": bool(u.get("apiKeyEnc")),
            "albumPrefix": self._prefix(u),
            "insecureTls": bool(u.get("insecureTls")),
            "updatedAt": u.get("updatedAt"),
        }

    def get_connection(self, sub: str) -> dict | None:
        u = self.users.get(sub)
        if not u or not u.get("immichUrl") or not u.get("apiKeyEnc"):
            return None
        try:
            key = self.decrypt(u["apiKeyEnc"])
        except Exception:  # e.g. SECRET_KEY changed
            return None
        return {"immichUrl": u["immichUrl"], "apiKey": key, "insecureTls": bool(u.get("insecureTls")), "albumPrefix": self._prefix(u)}

    def get_raw_api_key(self, sub: str) -> str:
        u = self.users.get(sub)
        try:
            return self.decrypt(u["apiKeyEnc"]) if u and u.get("apiKeyEnc") else ""
        except Exception:
            return ""

    # ------------------------------------------------------------------ Writing
    def _save(self) -> None:
        tmp = self.file.with_suffix(".json.tmp")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(self.users, f, indent=2, ensure_ascii=False)
        os.replace(tmp, self.file)

    def save(self, sub: str, profile: dict, settings: dict) -> None:
        with self._lock:
            prev = dict(self.users.get(sub) or {})
            prev.pop("defaultAlbum", None)  # old field (before the album prefix)
            api_key = settings.get("apiKey") or ""
            self.users[sub] = {
                **prev,
                "sub": sub,
                "name": profile.get("name") or prev.get("name") or "",
                "email": profile.get("email") or prev.get("email") or "",
                "immichUrl": settings["immichUrl"],
                "apiKeyEnc": self.encrypt(api_key) if api_key else prev.get("apiKeyEnc"),
                "albumPrefix": settings.get("albumPrefix") or "",
                "insecureTls": bool(settings.get("insecureTls")),
                "updatedAt": _now(),
            }
            self._save()

    def touch(self, sub: str, profile: dict) -> None:
        with self._lock:
            u = self.users.get(sub)
            if not u:
                return
            u["name"] = profile.get("name") or u.get("name")
            u["email"] = profile.get("email") or u.get("email")
            u["lastLogin"] = _now()
            self._save()

    def delete(self, sub: str) -> None:
        with self._lock:
            self.users.pop(sub, None)
            self._save()


def load_secret(data_dir: Path) -> str:
    """SECRET_KEY from the environment, or generated once and stored in the data volume."""
    env = os.environ.get("SECRET_KEY")
    if env:
        if len(env) < 32:
            raise SystemExit("ERROR: SECRET_KEY must be at least 32 characters long")
        return env
    Path(data_dir).mkdir(parents=True, exist_ok=True)
    f = Path(data_dir) / "secret.key"
    try:
        return f.read_text("utf-8").strip()
    except FileNotFoundError:
        s = secrets.token_urlsafe(48)
        fd = os.open(f, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as fh:
            fh.write(s)
        return s
