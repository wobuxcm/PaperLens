"""Tests for default local-mode Host/Origin guard and non-loopback lan_mode detection."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import build_settings
from app.main import create_app


def _make_local_client(
    tmp_path: Path,
    monkeypatch,
    *,
    bind_host: str = "127.0.0.1",
    base_url: str = "http://127.0.0.1:8765",
    client_host: str = "127.0.0.1",
) -> tuple[TestClient, object]:
    monkeypatch.delenv("PAPERLENS_SERVER_PASSWORD", raising=False)
    settings = build_settings(
        project_root=tmp_path,
        data_dir=tmp_path / "data",
        exchange_dir=tmp_path / "exchange",
        frontend_dist_dir=tmp_path / "frontend_dist",
        env_file=tmp_path / ".env",
        host=bind_host,
        port=8765,
    )
    app = create_app(settings=settings, enable_watcher=False)
    return TestClient(app, base_url=base_url, client=(client_host, 50000)), app


@pytest.mark.parametrize(
    ("bind_host", "expected_lan_mode"),
    [
        ("127.0.0.1", False),
        ("127.0.1.1", False),
        ("localhost", False),
        ("LOCALHOST", False),
        ("::1", False),
        ("[::1]", False),
        ("0.0.0.0", True),
        ("::", True),
        ("[::]", True),
        ("192.168.1.25", True),
        ("10.0.0.8", True),
    ],
)
def test_settings_lan_mode_detects_any_non_loopback_host(
    tmp_path: Path, bind_host: str, expected_lan_mode: bool
) -> None:
    settings = build_settings(
        project_root=tmp_path,
        data_dir=tmp_path / "data",
        exchange_dir=tmp_path / "exchange",
        frontend_dist_dir=tmp_path / "frontend_dist",
        env_file=tmp_path / ".env",
        host=bind_host,
        port=8765,
    )
    assert settings.lan_mode is expected_lan_mode


@pytest.mark.parametrize("bind_host", ["192.168.1.25", "::"])
def test_non_loopback_bind_host_activates_lan_gate(
    tmp_path: Path, monkeypatch, bind_host: str
) -> None:
    client, app = _make_local_client(
        tmp_path,
        monkeypatch,
        bind_host=bind_host,
        base_url="http://192.168.1.25:8765",
        client_host="192.168.1.99",
    )
    assert hasattr(app.state, "pair_token")

    # Remote LAN client without pairing cookie gets 401 from LAN gate (not 403 from local guard)
    unpaired = client.get("/api/health")
    assert unpaired.status_code == 401

    # Pairing with valid token grants access over LAN IP Host header
    pair_resp = client.post(
        "/api/network/pair",
        headers={"x-paperlens-pair": app.state.pair_token},
    )
    assert pair_resp.status_code == 200
    assert client.get("/api/health").status_code == 200


@pytest.mark.parametrize(
    "valid_host",
    [
        "localhost",
        "localhost:8765",
        "LOCALHOST:8765",
        "127.0.0.1",
        "127.0.0.1:8765",
        "[::1]",
        "[::1]:8765",
    ],
)
def test_local_guard_allows_loopback_host_headers(
    tmp_path: Path, monkeypatch, valid_host: str
) -> None:
    client, _ = _make_local_client(tmp_path, monkeypatch)
    resp = client.get("/api/health", headers={"Host": valid_host})
    assert resp.status_code == 200


@pytest.mark.parametrize(
    "invalid_host",
    [
        "evil.example",
        "evil.example:8765",
        "localhost.evil.example",
        "127.0.0.1.evil.example",
        "evil.example@localhost",
        "192.168.1.25:8765",
        "testserver",
        "localhost:99999",
        "",
    ],
)
def test_local_guard_blocks_dns_rebinding_host_headers(
    tmp_path: Path, monkeypatch, invalid_host: str
) -> None:
    client, _ = _make_local_client(tmp_path, monkeypatch)
    resp = client.get("/api/health", headers={"Host": invalid_host})
    assert resp.status_code == 403


@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE"])
@pytest.mark.parametrize("bad_origin", ["https://evil.example", "http://evil.example:8765", "null"])
def test_local_guard_blocks_cross_origin_mutating_requests(
    tmp_path: Path, monkeypatch, method: str, bad_origin: str
) -> None:
    client, _ = _make_local_client(tmp_path, monkeypatch)
    resp = client.request(
        method,
        "/api/glossary",
        headers={"Origin": bad_origin},
        json={},
    )
    assert resp.status_code == 403


@pytest.mark.parametrize(
    ("base_url", "allowed_origin"),
    [
        ("http://127.0.0.1:8765", "http://127.0.0.1:8765"),
        ("http://localhost:8765", "http://localhost:8765"),
        ("http://[::1]:8765", "http://[::1]:8765"),
        ("http://127.0.0.1:8765", "http://localhost:5173"),
        ("http://127.0.0.1:8765", "http://127.0.0.1:5173"),
    ],
)
def test_local_guard_allows_same_origin_and_vite_dev_origin_writes(
    tmp_path: Path, monkeypatch, base_url: str, allowed_origin: str
) -> None:
    client, _ = _make_local_client(tmp_path, monkeypatch, base_url=base_url)
    resp = client.post(
        "/api/glossary",
        headers={"Origin": allowed_origin},
        json={"term": "metasurface", "translation": "超表面", "domain": "optics"},
    )
    assert resp.status_code != 403


def test_local_guard_allows_get_with_origin_and_write_without_origin(
    tmp_path: Path, monkeypatch
) -> None:
    client, _ = _make_local_client(tmp_path, monkeypatch)
    assert client.get("/api/health", headers={"Origin": "https://other.example"}).status_code == 200
    assert client.post("/api/glossary", json={}).status_code != 403
