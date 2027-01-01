"""Tests for optional server-mode password authentication gate."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.config import build_settings
from app.main import create_app


def _make_server_app(
    tmp_path: Path,
    password: str,
    monkeypatch,
    *,
    base_url: str = "https://testserver",
    client_host: str = "127.0.0.1",
) -> TestClient:
    monkeypatch.setenv("PAPERLENS_SERVER_PASSWORD", password)
    settings = build_settings(
        project_root=tmp_path,
        data_dir=tmp_path / "data",
        exchange_dir=tmp_path / "exchange",
        frontend_dist_dir=tmp_path / "frontend_dist",
        env_file=tmp_path / ".env",
        host="127.0.0.1",
        port=8765,
    )
    (tmp_path / "frontend_dist").mkdir(parents=True, exist_ok=True)
    (tmp_path / "frontend_dist" / "index.html").write_text("<html><body>AppLoaded</body></html>", encoding="utf-8")
    (tmp_path / "frontend_dist" / "assets").mkdir(parents=True, exist_ok=True)
    (tmp_path / "frontend_dist" / "assets" / "app.js").write_text("console.log('ok');", encoding="utf-8")
    app = create_app(settings=settings, enable_watcher=False)
    return TestClient(app, base_url=base_url, client=(client_host, 50000))


def test_server_auth_blocks_unauthenticated_and_allows_login(tmp_path: Path, monkeypatch) -> None:
    client = _make_server_app(tmp_path, "Sup3r-S3cret-Pass!", monkeypatch)

    # Unauthenticated root shows neutral sign-in page without leaking app name
    root_resp = client.get("/")
    assert root_resp.status_code == 200
    assert "Sign In" in root_resp.text
    assert "PaperLens" not in root_resp.text
    assert "AppLoaded" not in root_resp.text
    assert root_resp.headers.get("x-robots-tag") == "noindex, nofollow"

    # API, data, docs, and static assets are all locked behind 401
    assert client.get("/api/health").status_code == 401
    assert client.get("/api/papers").status_code == 401
    assert client.get("/data/pdfs/nonexistent.pdf").status_code == 401
    assert client.get("/docs").status_code == 401
    assert client.get("/openapi.json").status_code == 401
    assert client.get("/assets/app.js").status_code == 401

    # Wrong password rejected
    bad = client.post(
        "/_auth/login",
        data={"password": "wrong-password"},
        follow_redirects=False,
    )
    assert bad.status_code == 401

    # Correct password sets HttpOnly cookie and redirects to app
    good = client.post(
        "/_auth/login",
        data={"password": "Sup3r-S3cret-Pass!"},
        headers={"X-Forwarded-Proto": "https"},
        follow_redirects=False,
    )
    assert good.status_code == 303
    assert good.headers.get("location") == "/"
    set_cookie = good.headers.get("set-cookie", "")
    assert "pl_server_auth=" in set_cookie
    assert "HttpOnly" in set_cookie
    assert "Secure" in set_cookie

    # Authenticated access succeeds for SPA, assets, and API
    assert "AppLoaded" in client.get("/").text
    assert client.get("/assets/app.js").status_code == 200
    health = client.get("/api/health")
    assert health.status_code == 200
    health_data = health.json()
    assert health_data["status"] == "ok"
    assert health_data["server_mode"] is True
    assert health_data["local_zotero_available"] is False
    assert health_data["exchange_dir"] == ""
    assert health_data["project_root"] is None

    # Server-local filesystem routes remain blocked even after login
    assert client.get("/api/zotero/status").status_code == 403
    assert client.post("/api/papers/open-local-path", json={"path": "/etc/passwd"}).status_code == 403

    # Cross-origin mutating request is rejected; same-origin HTTPS passes
    bad_origin = client.post(
        "/api/papers/sample",
        headers={"Origin": "https://evil.example", "X-Forwarded-Proto": "https"},
    )
    assert bad_origin.status_code == 403

    # Logout clears cookie
    out = client.post("/_auth/logout", follow_redirects=False)
    assert out.status_code == 303
    assert client.get("/api/health").status_code == 401


def test_server_auth_rate_limits_bruteforce(tmp_path: Path, monkeypatch) -> None:
    client = _make_server_app(tmp_path, "CorrectPass123", monkeypatch)
    headers = {"X-Real-IP": "203.0.113.42", "Accept": "application/json"}

    for _ in range(8):
        resp = client.post("/_auth/login", json={"password": "bad"}, headers=headers)
        assert resp.status_code == 401

    locked = client.post("/_auth/login", json={"password": "CorrectPass123"}, headers=headers)
    assert locked.status_code == 429

    # Different client IP can still authenticate
    other = client.post(
        "/_auth/login",
        json={"password": "CorrectPass123"},
        headers={"X-Real-IP": "203.0.113.99", "Accept": "application/json"},
    )
    assert other.status_code == 200


def test_server_auth_rate_limit_blocks_spoofed_x_real_ip_and_xff_prefix(
    tmp_path: Path, monkeypatch
) -> None:
    client = _make_server_app(
        tmp_path,
        "CorrectPass123",
        monkeypatch,
        base_url="https://papers.example.com",
        client_host="127.0.0.1",
    )

    # Reverse proxy appends the real client IP at the end of X-Forwarded-For.
    # Rotating spoofed X-Real-IP and spoofed XFF prefixes must not bypass rate limiting.
    for idx in range(8):
        resp = client.post(
            "/_auth/login",
            json={"password": "wrong"},
            headers={
                "X-Real-IP": f"10.0.0.{idx + 1}",
                "X-Forwarded-For": f"198.51.100.{idx + 1}, 203.0.113.55",
                "Accept": "application/json",
            },
        )
        assert resp.status_code == 401

    locked = client.post(
        "/_auth/login",
        json={"password": "CorrectPass123"},
        headers={
            "X-Real-IP": "10.0.0.250",
            "X-Forwarded-For": "198.51.100.250, 192.0.2.9, 203.0.113.55",
            "Accept": "application/json",
        },
    )
    assert locked.status_code == 429

    # A different real client IP at the end of XFF is not rate-limited and custom domain works.
    other = client.post(
        "/_auth/login",
        json={"password": "CorrectPass123"},
        headers={
            "X-Real-IP": "10.0.0.1",
            "X-Forwarded-For": "198.51.100.1, 203.0.113.88",
            "Accept": "application/json",
        },
    )
    assert other.status_code == 200
    assert client.get("/api/health").status_code == 200


def test_server_auth_ignores_proxy_headers_from_non_loopback_peer(
    tmp_path: Path, monkeypatch
) -> None:
    client = _make_server_app(
        tmp_path,
        "CorrectPass123",
        monkeypatch,
        base_url="https://papers.example.com",
        client_host="198.51.100.77",
    )
    for idx in range(8):
        resp = client.post(
            "/_auth/login",
            json={"password": "wrong"},
            headers={
                "X-Real-IP": f"203.0.113.{idx + 1}",
                "X-Forwarded-For": f"203.0.113.{idx + 1}",
                "Accept": "application/json",
            },
        )
        assert resp.status_code == 401

    locked = client.post(
        "/_auth/login",
        json={"password": "CorrectPass123"},
        headers={
            "X-Real-IP": "203.0.113.200",
            "X-Forwarded-For": "203.0.113.200",
            "Accept": "application/json",
        },
    )
    assert locked.status_code == 429


def test_server_auth_rate_limit_handles_multiple_xff_header_lines(
    tmp_path: Path, monkeypatch
) -> None:
    client = _make_server_app(
        tmp_path,
        "CorrectPass123",
        monkeypatch,
        base_url="https://papers.example.com",
        client_host="127.0.0.1",
    )

    for idx in range(8):
        resp = client.post(
            "/_auth/login",
            json={"password": "wrong"},
            headers=[
                ("X-Forwarded-For", f"198.51.100.{idx + 1}"),
                ("X-Forwarded-For", "203.0.113.66"),
                ("Accept", "application/json"),
            ],
        )
        assert resp.status_code == 401

    locked = client.post(
        "/_auth/login",
        json={"password": "CorrectPass123"},
        headers=[
            ("X-Forwarded-For", "198.51.100.250"),
            ("X-Forwarded-For", "203.0.113.66"),
            ("Accept", "application/json"),
        ],
    )
    assert locked.status_code == 429


def test_local_mode_health_enables_local_zotero(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.delenv("PAPERLENS_SERVER_PASSWORD", raising=False)
    settings = build_settings(
        project_root=tmp_path,
        data_dir=tmp_path / "data",
        exchange_dir=tmp_path / "exchange",
        frontend_dist_dir=tmp_path / "frontend_dist",
        env_file=tmp_path / ".env",
        host="127.0.0.1",
        port=8765,
    )
    app = create_app(settings=settings, enable_watcher=False)
    client = TestClient(app)

    health = client.get("/api/health")
    assert health.status_code == 200
    data = health.json()
    assert data["server_mode"] is False
    assert data["local_zotero_available"] is True
    assert data["exchange_dir"] == str(settings.exchange_dir)
