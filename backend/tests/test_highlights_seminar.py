"""Tests for multi-color PDF highlights CRUD and seminar brief generation."""
from __future__ import annotations

from pathlib import Path

import httpx
import pymupdf
import pytest
from fastapi.testclient import TestClient

from app.config import build_settings
from app.main import create_app
from app.services import reading_assistant as assistant


@pytest.fixture()
def paper_workspace(tmp_path: Path, monkeypatch):
    for key in [
        "PAPERLENS_DB_PATH",
        "PAPERLENS_LLM_API_KEY",
        "DASHSCOPE_API_KEY",
        "PAPERLENS_LLM_KEY_FILE",
        "PAPERLENS_LLM_BASE_URL",
        "PAPERLENS_LLM_MODEL",
        "PAPERLENS_HOST",
    ]:
        monkeypatch.delenv(key, raising=False)
    settings = build_settings(
        project_root=tmp_path,
        data_dir=tmp_path / "data",
        exchange_dir=tmp_path / "exchange",
        zotero_dir=tmp_path / "zotero",
        host="127.0.0.1",
        db_path=tmp_path / "db" / "highlights_test.db",
    )
    app = create_app(settings, enable_watcher=False)
    with TestClient(app) as client:
        with pymupdf.open() as doc:
            p1 = doc.new_page()
            p1.insert_text((50, 60), "Metalens Focusing Efficiency Study", fontsize=18, fontname="hebo")
            p1.insert_text((50, 100), "1. Introduction", fontsize=13, fontname="hebo")
            p1.insert_text(
                (50, 128),
                "Conventional refractive lenses suffer from chromatic aberration challenges.",
                fontsize=11,
            )
            p1.insert_text(
                (50, 155),
                "We propose a novel bilayer metalens architecture for broadband imaging.",
                fontsize=11,
            )
            p1.insert_text((50, 185), "Fig. 1. Schematic of the bilayer metalens unit cell.", fontsize=10)
            p2 = doc.new_page()
            p2.insert_text((50, 60), "2. Results and Discussion", fontsize=13, fontname="hebo")
            p2.insert_text(
                (50, 95),
                "Experiments achieve a measured focusing efficiency of 86.5% at 532 nm.",
                fontsize=11,
            )
            p2.insert_text(
                (50, 125),
                "Our method is limited by fabrication tolerances at higher numerical apertures.",
                fontsize=11,
            )
            p2.insert_text((50, 155), "Fig. 2. Measured focusing efficiency versus wavelength.", fontsize=10)
            p2.insert_text((50, 195), "References", fontsize=13, fontname="hebo")
            p2.insert_text((50, 220), "[1] A. Smith, Optics Express, 2022.", fontsize=10)
            resp = client.post(
                "/api/papers/upload",
                files={"file": ("metalens.pdf", doc.tobytes(), "application/pdf")},
            )
            paper_id = resp.raise_for_status().json()["paper"]["id"]

        with pymupdf.open() as doc2:
            p = doc2.new_page()
            p.insert_text((50, 60), "Second Paper", fontsize=16, fontname="hebo")
            resp2 = client.post(
                "/api/papers/upload",
                files={"file": ("second.pdf", doc2.tobytes(), "application/pdf")},
            )
            other_paper_id = resp2.raise_for_status().json()["paper"]["id"]

        yield client, app.state.db, paper_id, other_paper_id


def test_highlights_crud_validation_and_cascade(paper_workspace):
    client, db, paper_id, other_paper_id = paper_workspace

    # Initial list is empty
    r = client.get(f"/api/papers/{paper_id}/highlights")
    assert r.status_code == 200
    assert r.json() == []

    # Unknown paper -> 404
    assert client.get("/api/papers/missing-id/highlights").status_code == 404
    assert (
        client.post(
            "/api/papers/missing-id/highlights",
            json={"page_num": 1, "rects": [[0.1, 0.1, 0.4, 0.15]]},
        ).status_code
        == 404
    )

    # Rect too small -> 422
    too_small = client.post(
        f"/api/papers/{paper_id}/highlights",
        json={"page_num": 1, "rects": [[0.1, 0.1, 0.101, 0.15]]},
    )
    assert too_small.status_code == 422

    # Page out of range -> 400
    oob = client.post(
        f"/api/papers/{paper_id}/highlights",
        json={"page_num": 99, "rects": [[0.1, 0.1, 0.4, 0.15]]},
    )
    assert oob.status_code == 400

    # Create highlight
    created = client.post(
        f"/api/papers/{paper_id}/highlights",
        json={
            "page_num": 2,
            "color": "green",
            "rects": [[0.1, 0.2, 0.6, 0.24], [0.1, 0.25, 0.45, 0.29]],
            "quote_text": "focusing efficiency of 86.5%",
            "note_text": "比传统单层高出不少",
            "block_id": "b-test-1",
        },
    )
    assert created.status_code == 200
    item = created.json()
    assert item["id"].startswith("hl_")
    assert item["paper_id"] == paper_id
    assert item["color"] == "green"
    assert len(item["rects"]) == 2
    assert item["note_text"] == "比传统单层高出不少"

    hid = item["id"]

    # Wrong paper cannot patch/delete
    assert (
        client.patch(
            f"/api/papers/{other_paper_id}/highlights/{hid}",
            json={"color": "red"},
        ).status_code
        == 404
    )
    assert client.delete(f"/api/papers/{other_paper_id}/highlights/{hid}").status_code == 404

    # Patch color & note
    patched = client.patch(
        f"/api/papers/{paper_id}/highlights/{hid}",
        json={"color": "blue", "note_text": "更新为公式核心句"},
    )
    assert patched.status_code == 200
    patched_item = patched.json()
    assert patched_item["color"] == "blue"
    assert patched_item["note_text"] == "更新为公式核心句"
    assert patched_item["quote_text"] == "focusing efficiency of 86.5%"

    # Missing highlight -> 404
    assert (
        client.patch(
            f"/api/papers/{paper_id}/highlights/hl_nonexistent",
            json={"color": "yellow"},
        ).status_code
        == 404
    )
    assert client.delete(f"/api/papers/{paper_id}/highlights/hl_nonexistent").status_code == 404

    # Delete
    deleted = client.delete(f"/api/papers/{paper_id}/highlights/{hid}")
    assert deleted.status_code == 200
    assert deleted.json() == {"ok": True}
    assert client.get(f"/api/papers/{paper_id}/highlights").json() == []

    # Cascade delete when paper is removed
    c2 = client.post(
        f"/api/papers/{paper_id}/highlights",
        json={"page_num": 1, "color": "yellow", "rects": [[0.1, 0.1, 0.5, 0.14]]},
    )
    assert c2.status_code == 200
    assert client.delete(f"/api/papers/{paper_id}").status_code == 200
    with db.connect() as conn:
        count = conn.execute(
            "SELECT COUNT(*) FROM paper_highlights WHERE paper_id=?", (paper_id,)
        ).fetchone()[0]
    assert count == 0


def test_seminar_brief_local_zero_token_mode(paper_workspace):
    client, _db, paper_id, _other = paper_workspace

    # Add note & highlight
    note_resp = client.put(
        f"/api/papers/{paper_id}/note",
        json={"content_md": "# 速记\n- 双层超透镜对准公差是关键工程瓶颈\n- 组会重点对比 532nm 效率"},
    )
    assert note_resp.status_code == 200
    hl_resp = client.post(
        f"/api/papers/{paper_id}/highlights",
        json={
            "page_num": 1,
            "color": "red",
            "rects": [[0.1, 0.15, 0.7, 0.2]],
            "quote_text": "bilayer metalens architecture",
            "note_text": "这里要问师兄加工成本",
        },
    )
    assert hl_resp.status_code == 200

    res = client.post(
        f"/api/papers/{paper_id}/seminar-brief",
        json={
            "use_ai": False,
            "include_notes": True,
            "include_highlights": True,
            "pinned_figure_labels": ["Fig. 1", "Fig. 9"],
            "focus_hint": "重点讲消色差机理和加工误差",
        },
    )
    assert res.status_code == 200
    data = res.json()
    assert data["used_ai"] is False
    assert data["model"] is None
    assert "---" in data["markdown"]
    assert "重点讲消色差机理和加工误差" in data["markdown"]
    assert "双层超透镜对准公差是关键工程瓶颈" in data["markdown"]
    assert "疑问" in data["markdown"]
    assert "bilayer metalens architecture" in data["markdown"]
    assert len(data["sections"]) == 6
    section_keys = [s["key"] for s in data["sections"]]
    assert section_keys == ["background", "innovation", "method", "figures", "highlights", "limitations"]
    assert any("Fig. 1" in ref for ref in data["figure_refs"])
    assert "Fig. 9" in data["figure_refs"]
    assert data["source_stats"]["highlights"] == 1
    assert data["source_stats"]["notes_chars"] > 0
    assert data["source_stats"]["pinned_figures"] == len(data["figure_refs"])
    assert "5–10 分钟研究生组会汇报" in data["external_prompt"]

    # Toggles off exclude highlights and notes
    res_min = client.post(
        f"/api/papers/{paper_id}/seminar-brief",
        json={
            "use_ai": False,
            "include_notes": False,
            "include_highlights": False,
        },
    )
    assert res_min.status_code == 200
    min_data = res_min.json()
    assert min_data["source_stats"]["highlights"] == 0
    assert min_data["source_stats"]["notes_chars"] == 0
    assert "双层超透镜对准公差是关键工程瓶颈" not in min_data["markdown"]
    assert "这里要问师兄加工成本" not in min_data["markdown"]


def test_seminar_brief_ai_mode_mock_and_error_safety(paper_workspace, monkeypatch):
    client, _db, paper_id, _other = paper_workspace
    secret_key = "sk-super-secret-seminar-test-key"

    async def fake_ok_post(_client, url, headers, payload):
        assert url.endswith("/chat/completions")
        assert headers["Authorization"] == f"Bearer {secret_key}"
        assert payload["model"] == "mock-seminar-model"
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "finish_reason": "stop",
                        "message": {
                            "content": "# AI 精炼组会讲稿\n\n## 1. 背景\n- 消色差聚焦 (P.1)\n\n---\n\n## 2. 实验\n- 效率 86.5% (P.2)"
                        },
                    }
                ]
            },
        )

    monkeypatch.setattr(assistant, "_post_completion", fake_ok_post)
    ok_res = client.post(
        f"/api/papers/{paper_id}/seminar-brief",
        json={
            "use_ai": True,
            "use_server_default": False,
            "base_url": "https://example.invalid/v1",
            "api_key": secret_key,
            "model": "mock-seminar-model",
        },
    )
    assert ok_res.status_code == 200
    ok_data = ok_res.json()
    assert ok_data["used_ai"] is True
    assert ok_data["model"] == "mock-seminar-model"
    assert "AI 精炼组会讲稿" in ok_data["markdown"]
    assert secret_key not in ok_res.text

    async def fake_fail_post(_client, _url, _headers, _payload):
        return httpx.Response(500, text=f"internal error with {secret_key}")

    monkeypatch.setattr(assistant, "_post_completion", fake_fail_post)
    err_res = client.post(
        f"/api/papers/{paper_id}/seminar-brief",
        json={
            "use_ai": True,
            "use_server_default": False,
            "base_url": "https://example.invalid/v1",
            "api_key": secret_key,
            "model": "mock-seminar-model",
        },
    )
    assert err_res.status_code == 502
    assert secret_key not in err_res.text
