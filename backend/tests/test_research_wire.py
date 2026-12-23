"""Offline HTTP contract tests for research tools, using only synthetic PDFs.

MockTransport replaces the socket, leaving the actual FastAPI, credentials,
evidence retrieval, PNG encoder, chat payload and response parsing in scope.
"""
from __future__ import annotations

import base64
import json
import os
from pathlib import Path

import httpx
import pymupdf
import pytest
from fastapi.testclient import TestClient

from app.config import build_settings
from app.main import create_app


MODEL = "reader-fixture"
SERVER_KEY = "test-only-server-marker"
CUSTOM_KEY = "test-only-custom-marker"
CROP = [.25, .25, .75, .75]


def _pdf(name: str, efficiency: int) -> bytes:
    with pymupdf.open() as doc:
        p = doc.new_page(width=360, height=360)
        p.insert_text((30, 46), f"{name} Optics", fontsize=18, fontname="hebo")
        for y, line in [
            (95, f"We propose the {name} cavity technique for laser control."),
            (124, "The cavity resonance (CR) denotes the central frequency."),
            (156, f"We achieve a measured efficiency of {efficiency}%."),
            (188, "Our method is limited by the spectral range."),
        ]:
            p.insert_text((30, y), line, fontsize=10)
        p = doc.new_page(width=360, height=360)
        # A blue centre and red outside distinguish the requested clip from
        # the wrong page, a full-page upload, or an accidentally blank image.
        p.draw_rect(p.rect, fill=(1, 0, 0))
        p.draw_rect(pymupdf.Rect(60, 60, 300, 300), fill=(0, 0, 1))
        p.insert_text((30, 312), "References", fontsize=14, fontname="hebo")
        p.insert_text((30, 334), "A. Miller, CitationOnly, Optics, 2011.", fontsize=10)
        return doc.tobytes()


class _Wire:
    def __init__(self):
        self.calls: list[httpx.Request] = []
        self.reply = "模拟回答 [S002] [S99999]"
        self.failure: str | None = None

    def handle(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request)
        if self.failure == "timeout":
            raise httpx.ReadTimeout(f"upstream text {SERVER_KEY}", request=request)
        if self.failure == "http":
            return httpx.Response(429, json={"error": f"upstream text {SERVER_KEY}"})
        if self.failure == "malformed":
            return httpx.Response(200, text=f"upstream text {SERVER_KEY}")
        reason = "length" if self.failure == "truncated" else "stop"
        return httpx.Response(200, json={
            "choices": [{"message": {"content": self.reply}, "finish_reason": reason}]
        })

    def content(self, custom: bool = False):
        assert len(self.calls) == 1
        req = self.calls[0]
        hostname = "custom.invalid" if custom else "model.invalid"
        assert req.method == "POST"
        assert str(req.url) == f"https://{hostname}/v1/chat/completions"
        assert req.headers["authorization"] == "Bearer " + (CUSTOM_KEY if custom else SERVER_KEY)
        assert SERVER_KEY.encode() not in req.content and CUSTOM_KEY.encode() not in req.content
        assert b"CitationOnly" not in req.content
        data = json.loads(req.content)
        assert data["model"] == ("custom-vision" if custom else MODEL)
        assert [m["role"] for m in data["messages"]] == ["system", "user"]
        return data["messages"][1]["content"]


@pytest.fixture()
def reader(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    for key in list(os.environ):
        if key.startswith("PAPERLENS_") or key == "DASHSCOPE_API_KEY":
            monkeypatch.delenv(key)
    monkeypatch.setenv("PAPERLENS_LLM_API_KEY", SERVER_KEY)
    monkeypatch.setenv("PAPERLENS_LLM_BASE_URL", "https://model.invalid/v1/")
    monkeypatch.setenv("PAPERLENS_LLM_MODEL", MODEL)
    wire = _Wire()
    real_client = httpx.AsyncClient

    def offline_client(**kwargs):
        kwargs.update(transport=httpx.MockTransport(wire.handle), trust_env=False)
        return real_client(**kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", offline_client)
    settings = build_settings(
        project_root=tmp_path, data_dir=tmp_path / "data",
        exchange_dir=tmp_path / "exchange", zotero_dir=tmp_path / "unused-zotero",
        env_file=tmp_path / "unused.env", host="127.0.0.1",
    )
    with TestClient(create_app(settings, enable_watcher=False)) as api:
        ids = []
        for name, efficiency in [("Amber", 87), ("Cyan", 88)]:
            response = api.post("/api/papers/upload", files={
                "file": (name + ".pdf", _pdf(name, efficiency), "application/pdf")
            })
            ids.append(response.raise_for_status().json()["paper"]["id"])
        assert wire.calls == []
        yield api, wire, ids


def _check_image(content: list, side: int) -> str:
    assert [part["type"] for part in content] == ["text", "image_url"]
    uri = content[1]["image_url"]["url"]
    meta, payload = uri.split(",", 1)
    assert meta == "data:image/png;base64"
    png = base64.b64decode(payload, validate=True)
    assert png.startswith(b"\x89PNG\r\n\x1a\n")
    pixmap = pymupdf.Pixmap(png)
    assert (pixmap.width, pixmap.height) == (side, side)
    for xy in [(3, 3), (side // 2, side // 2), (side - 3, side - 3)]:
        assert pixmap.pixel(*xy) == (0, 0, 255)
    return content[0]["text"]


def test_local_actions_do_not_contact_configured_model(reader):
    api, wire, ids = reader
    path = f"/api/papers/{ids[0]}"
    for mode in ("definition", "ask"):
        data = api.post(path + "/ask", json={
            "mode": mode, "question": "CR" if mode == "definition" else "cavity",
            "page_num": 1, "image_bbox": CROP,
        }).raise_for_status().json()
        assert data["model"] is None and data["sources"]
    response = api.post("/api/compare", json={"paper_ids": ids, "use_ai": False})
    assert response.raise_for_status().json()["model"] is None
    assert api.get(path + "/supplements").json() == []
    assert wire.calls == []


def test_text_ask_sends_evidence_for_selected_paper_only(reader):
    api, wire, ids = reader
    question = "CR"
    result = api.post(f"/api/papers/{ids[0]}/ask", json={
        "mode": "definition", "question": question, "page_num": 2, "use_ai": True,
    }).raise_for_status().json()
    prompt = json.loads(wire.content())
    assert prompt["问题或符号"] == question and prompt["选段页码"] == 2
    assert prompt["论文"] == "Amber Optics"
    assert any("[S002 · P.1]" in entry and "cavity resonance" in entry for entry in prompt["证据"])
    assert b"Cyan" not in wire.calls[0].content
    assert result["model"] == MODEL and result["sources"][0]["match"] == "definition"
    assert "[S002]" in result["answer"] and "S99999" not in result["answer"]


def test_formula_ask_sends_selected_rectangle_with_question(reader):
    api, wire, ids = reader
    response = api.post(f"/api/papers/{ids[0]}/ask", json={
        "question": "公式中的 CR 代表什么？", "page_num": 2, "excerpt": "CR = f",
        "image_bbox": CROP, "use_ai": True,
    })
    assert response.raise_for_status().json()["model"] == MODEL
    # A 180 point clip at 200 DPI is 500 pixels square.
    prompt = json.loads(_check_image(wire.content(), 500))
    assert prompt["选段"] == "CR = f" and "CR" in prompt["问题或符号"]


def test_vision_uses_custom_endpoint_and_does_not_save_before_confirmation(reader):
    api, wire, ids = reader
    path = f"/api/papers/{ids[1]}"
    wire.reply = "```latex\nE=mc^2\n```"
    result = api.post(path + "/recognize", json={
        "method": "vision", "kind": "formula", "page_num": 2, "bbox": CROP,
        "base_url": "https://custom.invalid/v1/chat/completions", "api_key": CUSTOM_KEY,
        "model": "custom-vision", "use_server_default": False,
    }).raise_for_status().json()
    assert "LaTeX" in _check_image(wire.content(custom=True), 550)
    assert result == {"method": "vision", "model": "custom-vision", "content": "E=mc^2"}
    assert api.get(path + "/supplements").json() == []


def test_compare_batches_once_checks_field_evidence_and_preserves_order(reader):
    api, wire, ids = reader
    wire.reply = json.dumps([
        {"index": 1, "method": {"text": "第二篇的方法", "seq_id": "S001"}},
        {"index": 0, "metrics": {"text": "第一篇的效率", "seq_id": "S003"},
         "limitations": {"text": "错误的证据类型", "seq_id": "S001"}},
    ])
    result = api.post("/api/compare", json={"paper_ids": ids[::-1], "use_ai": True}).raise_for_status().json()
    packet = json.loads(wire.content())
    assert [(p["index"], p["title"]) for p in packet] == [(0, "Cyan Optics"), (1, "Amber Optics")]
    assert "88%" in packet[0]["metrics"][0] and "87%" in packet[1]["metrics"][0]
    row0, row1 = result["rows"]
    assert [row0["paper_id"], row1["paper_id"]] == ids[::-1]
    assert row0["metrics"]["text"] == "第一篇的效率"
    assert row1["method"]["text"] == "第二篇的方法"
    assert "spectral range" in row0["limitations"]["text"]


@pytest.mark.parametrize("failure", ["timeout", "http", "malformed", "truncated"])
def test_model_failures_do_not_expose_credentials_or_upstream_data(reader, failure, caplog):
    api, wire, ids = reader
    wire.failure = failure
    wire.reply = f"upstream text {SERVER_KEY}"
    response = api.post(f"/api/papers/{ids[0]}/ask", json={
        "question": "cavity", "page_num": 1, "use_ai": True,
    })
    assert len(wire.calls) == 1
    assert response.status_code == 502 and response.json()["detail"]
    for sentinel in [SERVER_KEY, "upstream text"]:
        assert sentinel not in response.text and sentinel not in caplog.text


def test_invalid_request_and_endpoint_override_cannot_expose_keys(reader):
    api, wire, ids = reader
    path = f"/api/papers/{ids[0]}"
    override = api.post(path + "/ask", json={
        "question": "cavity", "page_num": 1, "use_ai": True,
        "base_url": "https://custom.invalid/v1",
    })
    assert override.status_code == 400 and SERVER_KEY not in override.text
    invalid = api.post(path + "/recognize", json={
        "method": "vision", "page_num": 1, "api_key": CUSTOM_KEY, "bbox": [.9, .2, .1, .8],
    })
    assert invalid.status_code == 422 and invalid.json()["detail"]
    assert CUSTOM_KEY not in invalid.text
    assert wire.calls == []
