# SPDX-FileCopyrightText: 2026 Dominik Laton
# SPDX-License-Identifier: MIT
"""HTTP behavior of the server with a simulated Immich (httpx MockTransport)."""
import base64
import json

import httpx
import pytest
from starlette.testclient import TestClient

from sdu import config
from sdu.app import create_app

KEY = "test-key"


def fake_immich(request: httpx.Request) -> httpx.Response:
    if request.headers.get("x-api-key") != KEY:
        return httpx.Response(401, json={"message": "Invalid API key"})
    p = request.url.path
    if p == "/api/server/version":
        return httpx.Response(200, json={"major": 3, "minor": 4, "patch": 2})
    if p == "/api/users/me":
        return httpx.Response(200, json={"name": "Alice", "email": "a@x"})
    if p == "/api/assets/bulk-upload-check":
        assets = json.loads(request.content)["assets"]
        return httpx.Response(200, json={"results": [{"id": a["id"], "action": "accept"} for a in assets]})
    if p == "/api/search/metadata":
        q = json.loads(request.content)
        assert q["withExif"] is True and q["withDeleted"] is True and q["size"] == 1000
        # two pages: page 2 holds the hit with the same name AND the same size
        items = {
            1: [{"id": "x1", "originalFileName": "DSC1.JPG", "exifInfo": {"fileSizeInByte": 999}, "isTrashed": False}],
            2: [{"id": "x2", "originalFileName": "DSC1.JPG", "exifInfo": {"fileSizeInByte": 100}, "isTrashed": False},
                {"id": "x3", "originalFileName": "DSC2.ARW", "exifInfo": {"fileSizeInByte": 200}, "isTrashed": True},
                {"id": "x4", "originalFileName": "DSC9.JPG", "exifInfo": None}],
        }[q["page"]]
        return httpx.Response(200, json={"assets": {"items": items, "nextPage": "2" if q["page"] == 1 else None}})
    if p == "/api/assets":
        body = request.read()
        assert int(request.headers["content-length"]) == len(body)
        assert b"assetData" in body
        return httpx.Response(201, json={"id": "asset-1", "status": "created"})
    if p == "/api/albums" and request.method == "GET":
        return httpx.Response(200, json=[{"id": "al-1", "albumName": "vorhanden"}])
    if p == "/api/albums" and request.method == "POST":
        return httpx.Response(201, json={"id": "al-2", "albumName": json.loads(request.content)["albumName"]})
    if p == "/api/stacks" and request.method == "POST":
        ids = json.loads(request.content)["assetIds"]
        return httpx.Response(201, json={"id": "st-1", "primaryAssetId": ids[0], "assets": [{"id": i} for i in ids]})
    if p.startswith("/api/albums/") and p.endswith("/assets"):
        ids = json.loads(request.content)["ids"]
        return httpx.Response(200, json=[{"id": i, "success": True} for i in ids])
    return httpx.Response(404)


@pytest.fixture
def make_client(tmp_path, monkeypatch):
    def make(**env):
        static = tmp_path / "static"
        (static / "assets").mkdir(parents=True, exist_ok=True)
        (static / "index.html").write_text("<!doctype html><title>x</title>")
        (static / "assets" / "app-abc123.js").write_text("console.log(1)")
        (static / "THIRD-PARTY-LICENSES.md").write_text("# Licenses")
        base = {"IMMICH_URL": "http://immich", "IMMICH_API_KEY": KEY, "STATIC_DIR": str(static), "DATA_DIR": str(tmp_path / "data")}
        # redirect the Immich clients to the fake
        transport = httpx.MockTransport(fake_immich)
        orig = httpx.AsyncClient.__init__

        def patched(self, *a, **kw):
            kw["transport"] = transport
            orig(self, *a, **kw)

        monkeypatch.setattr(httpx.AsyncClient, "__init__", patched)
        app = create_app(config.load({**base, **env}))
        return TestClient(app)
    return make


def test_health_and_static(make_client):
    c = make_client()
    assert c.get("/healthz").json() == {"ok": True, "mode": "single"}
    r = c.get("/")
    assert r.status_code == 200 and "text/html" in r.headers["content-type"] and r.headers["cache-control"] == "no-cache"
    r = c.get("/assets/app-abc123.js")
    assert "immutable" in r.headers["cache-control"]
    assert c.get("/../../etc/passwd").status_code == 404
    assert c.get("/nope.js").status_code == 404
    r = c.get("/THIRD-PARTY-LICENSES.md")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/plain")


def test_config_and_me(make_client):
    c = make_client()
    j = c.get("/app/config").json()
    assert j["immichVersion"] == "3.4.2" and j["legacyFields"] is False and j["user"] == "Alice"
    assert c.get("/app/me").json()["mode"] == "single"


def test_check_upload_album(make_client):
    c = make_client()
    r = c.post("/app/check", json={"assets": [{"id": "a", "checksum": "00"}, {"bad": 1}]})
    assert r.json()["results"] == [{"id": "a", "action": "accept"}]
    files = {"assetData": ("DSC1.JPG", b"x" * 100_000, "image/jpeg")}
    r = c.post("/app/upload", files=files, data={"fileCreatedAt": "2025-01-01T00:00:00.000Z"})
    assert r.status_code == 201 and r.json()["id"] == "asset-1"
    assert c.post("/app/upload", json={}).status_code == 400
    assert c.post("/app/album", json={"name": "vorhanden", "assetIds": ["1", "2"]}).json() == {"albumId": "al-1", "added": 2}
    assert c.post("/app/album", json={"name": "neu", "assetIds": ["1"]}).json() == {"albumId": "al-2", "added": 1}
    assert c.post("/app/album", json={"name": "", "assetIds": ["1"]}).status_code == 400


def test_known_by_name_and_size(make_client):
    c = make_client()
    r = c.post("/app/known", json={
        "ranges": [{"after": "2025-07-13T00:00:00.000Z", "before": "2025-07-16T00:00:00.000Z"}],
        "files": [{"id": "0", "name": "DSC1.JPG", "size": 100}, {"id": "1", "name": "DSC2.ARW", "size": 200},
                  {"id": "2", "name": "DSC3.JPG", "size": 100}, {"id": "3", "name": "DSC2.ARW", "size": 201}],
    })
    assert r.status_code == 200
    assert r.json() == {"results": [{"id": "0", "assetId": "x2", "isTrashed": False},
                                    {"id": "1", "assetId": "x3", "isTrashed": True}], "complete": True}
    assert c.post("/app/known", json={"ranges": [], "files": []}).status_code == 400


def test_origin_check(make_client):
    c = make_client()
    r = c.post("/app/check", json={"assets": []}, headers={"origin": "https://evil.example"})
    assert r.status_code == 403
    r = c.post("/app/check", json={"assets": []}, headers={"origin": "http://testserver"})
    assert r.status_code == 200


def test_basic_auth(make_client):
    c = make_client(APP_PASSWORD="geheim")
    assert c.get("/").status_code == 401
    assert c.get("/healthz").status_code == 200
    ok = "Basic " + base64.b64encode(b"x:geheim").decode()
    bad = "Basic " + base64.b64encode(b"x:falsch").decode()
    assert c.get("/", headers={"authorization": ok}).status_code == 200
    assert c.get("/", headers={"authorization": bad}).status_code == 401


def test_wrong_key(make_client):
    c = make_client(IMMICH_API_KEY="wrong")
    j = c.get("/app/config").json()
    assert "rejected" in j["error"]


def test_oidc_mode_requires_login(make_client):
    c = make_client(OIDC_ISSUER="http://oidc", OIDC_CLIENT_ID="id", OIDC_CLIENT_SECRET="s", PUBLIC_URL="http://localhost:3000",
                    IMMICH_URL="", IMMICH_API_KEY="")
    assert c.get("/app/me").json() == {"mode": "oidc", "user": None, "providerName": "authentik", "login": "auth/login"}
    assert c.get("/app/config").status_code == 401


def test_stack(make_client):
    c = make_client()
    r = c.post("/app/stack", json={"assetIds": ["jpg", "arw"]})
    assert r.json() == {"stackId": "st-1", "primaryAssetId": "jpg"}
    assert c.post("/app/stack", json={"assetIds": ["only-one"]}).status_code == 400
    assert c.post("/app/stack", json={"assetIds": ["a", "a"]}).status_code == 400
