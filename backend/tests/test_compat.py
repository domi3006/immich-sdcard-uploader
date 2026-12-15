# SPDX-FileCopyrightText: 2026 Dominik Laton
# SPDX-License-Identifier: MIT
"""Compatibility with data of the earlier Node.js version and basic functions."""
import json
import time

import pytest

from sdu.auth import Sessions
from sdu.immich import validate_url
from sdu.store import Store

SECRET = "compat-secret-0123456789abcdefghijklmnop"
NODE_BLOB = "v1:gjXqjPsYyrk1JsJO:4Brztn2wDnQeRk83K2bjVw==:lW9s/YE7F+DgEduonowW4gtW"
NODE_TOKEN = "eyJzdWIiOiJ1MSIsIm5hbWUiOiJBIiwiZXhwIjo0MTAyNDQ0ODAwfQ.Ukx6t9a-475ICk9e3yNd4eIVxJ0LCIjysTHOUuozqtU"


def test_decrypt_node_blob(tmp_path):
    assert Store(tmp_path, SECRET).decrypt(NODE_BLOB) == "immich-api-key-XYZ"


def test_encrypt_roundtrip(tmp_path):
    s = Store(tmp_path, SECRET)
    blob = s.encrypt("äbc-123")
    assert blob.startswith("v1:") and len(blob.split(":")) == 4
    assert s.decrypt(blob) == "äbc-123"
    with pytest.raises(Exception):
        Store(tmp_path, SECRET + "x").decrypt(blob)


def test_session_token_matches_node():
    s = Sessions(SECRET, secure=False, days=30)
    assert s.sign({"sub": "u1", "name": "A", "exp": 4102444800}) == NODE_TOKEN
    assert s.verify(NODE_TOKEN)["sub"] == "u1"
    assert s.verify(NODE_TOKEN[:-2] + "xx") is None
    assert s.verify(s.sign({"sub": "x", "exp": int(time.time()) - 1})) is None
    assert s.verify("garbage") is None and s.verify(None) is None


def test_store_save_touch_delete(tmp_path):
    s = Store(tmp_path, SECRET)
    s.save("u1", {"name": "Alice", "email": "a@x"}, {"immichUrl": "http://i", "apiKey": "k1", "albumPrefix": "p", "insecureTls": False})
    assert s.get_connection("u1") == {"immichUrl": "http://i", "apiKey": "k1", "insecureTls": False, "albumPrefix": "p"}
    # an empty key keeps the old one
    s.save("u1", {}, {"immichUrl": "http://j", "apiKey": "", "albumPrefix": "", "insecureTls": True})
    assert s.get_raw_api_key("u1") == "k1"
    assert s.get_public("u1")["immichUrl"] == "http://j"
    s.touch("u1", {"name": "Alice2"})
    data = json.loads((tmp_path / "users.json").read_text())
    assert data["u1"]["name"] == "Alice2" and "lastLogin" in data["u1"]
    assert (tmp_path / "users.json").stat().st_mode & 0o777 == 0o600
    s.delete("u1")
    assert s.get_public("u1") is None


def test_legacy_default_album(tmp_path):
    (tmp_path / "users.json").write_text(json.dumps({"u": {"immichUrl": "http://i", "defaultAlbum": "alt"}}))
    assert Store(tmp_path, SECRET).get_public("u")["albumPrefix"] == "alt"


@pytest.mark.parametrize("raw,expect", [
    ("https://photos.example.com/", "https://photos.example.com"),
    ("http://immich:2283/api", "http://immich:2283"),
    ("https://Photos.Example.com/sub/", "https://photos.example.com/sub"),
])
def test_validate_url_ok(raw, expect):
    assert validate_url(raw, []) == expect


@pytest.mark.parametrize("raw,msg", [
    ("ftp://x", "http"), ("http://u:p@x", "credentials"), ("http://x?a=1", "parameters"), ("nonsense", "Invalid"),
])
def test_validate_url_bad(raw, msg):
    with pytest.raises(ValueError, match=msg):
        validate_url(raw, [])


def test_validate_url_allowed_hosts():
    assert validate_url("http://immich:2283", ["immich"]) == "http://immich:2283"
    assert validate_url("http://immich:2283", ["immich:2283"]) == "http://immich:2283"
    with pytest.raises(ValueError, match="not allowed"):
        validate_url("http://evil", ["immich"])
