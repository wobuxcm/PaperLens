"""Unit and API tests for PaperLens AI Q&A history, thumbnail compression, and follow-up context."""
from __future__ import annotations

import base64
import json
from pathlib import Path

import pymupdf
import pytest
from fastapi.testclient import TestClient

from app.api import research_study as research_api
from app.config import build_settings
from app.main import create_app
from app.schemas import ApiConfig
from app.services import reading_assistant as assistant
from app.storage import research as research_storage


def _make_transparent_png_data_url(width: int = 1600, height: int = 1000) -> str:
    pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, width, height), True)
    # Fully transparent background with a crisp dark-blue stroke block in the center
    pix.set_rect(pymupdf.IRect(0, 0, width, height), (0, 0, 0, 0))
    pix.set_rect(pymupdf.IRect(width // 4, height // 4, width // 2, height // 2), (20, 40, 200, 255))
    b64 = base64.b64encode(pix.tobytes("png")).decode("ascii")
    return f"data:image/png;base64,{b64}"


def _make_tiny_webp_data_url() -> str:
    return "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA="


@pytest.fixture()
def ask_workspace(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    for key in [
        "PAPERLENS_DB_PATH",
        "PAPERLENS_LLM_API_KEY",
        "DASHSCOPE_API_KEY",
        "PAPERLENS_LLM_KEY_FILE",
        "PAPERLENS_LLM_BASE_URL",
        "PAPERLENS_LLM_MODEL",
        "PAPERLENS_HOST",
        "PAPERLENS_SERVER_PASSWORD",
    ]:
        monkeypatch.delenv(key, raising=False)
    settings = build_settings(
        project_root=tmp_path,
        data_dir=tmp_path / "data",
        exchange_dir=tmp_path / "exchange",
        zotero_dir=tmp_path / "zotero",
        env_file=tmp_path / "unused.env",
        host="127.0.0.1",
        db_path=tmp_path / "db" / "ask_history.db",
    )
    app = create_app(settings, enable_watcher=False)
    with TestClient(app) as client:
        paper_ids: list[str] = []
        for idx in (1, 2):
            with pymupdf.open() as doc:
                p1 = doc.new_page()
                p1.insert_text((50, 60), f"Photonic Cavity Paper {idx}", fontsize=16, fontname="hebo")
                p1.insert_text(
                    (50, 100),
                    "The coupling constant (kappa) denotes the mode interaction strength.",
                    fontsize=11,
                )
                p2 = doc.new_page()
                p2.insert_text((50, 60), "2. Experimental Results", fontsize=14, fontname="hebo")
                p2.insert_text(
                    (50, 100),
                    f"We achieve {90 + idx}.5% coupling efficiency under resonant excitation.",
                    fontsize=11,
                )
                resp = client.post(
                    "/api/papers/upload",
                    files={"file": (f"cavity_{idx}.pdf", doc.tobytes(), "application/pdf")},
                )
                paper_ids.append(resp.raise_for_status().json()["paper"]["id"])
        yield client, app.state.db, paper_ids[0], paper_ids[1]


def test_local_ask_auto_persists_and_keeps_newest_first(ask_workspace):
    client, _, paper_id, other_paper_id = ask_workspace

    assert client.get(f"/api/papers/{paper_id}/ask-history").json() == []

    # Backward-compatible minimal payload (no anchor_bbox / save_history / follow_up_context)
    r1 = client.post(
        f"/api/papers/{paper_id}/ask",
        json={"question": "kappa", "mode": "definition", "page_num": 1, "use_ai": False},
    ).raise_for_status().json()
    h1 = r1["history_item"]
    assert h1 is not None
    assert h1["paper_id"] == paper_id
    assert h1["mode"] == "definition"
    assert h1["page_num"] == 1
    assert h1["question"] == "kappa"
    assert h1["bbox"] is None
    assert h1["image_thumb_data_url"] is None
    assert h1["model"] is None
    assert h1["answer"] == r1["answer"]
    assert len(h1["sources"]) == len(r1["sources"]) >= 1

    # Second entry with anchor_bbox (should appear first when listed)
    r2 = client.post(
        f"/api/papers/{paper_id}/ask",
        json={
            "question": "What efficiency is achieved?",
            "excerpt": "We achieve 91.5% coupling efficiency.",
            "page_num": 2,
            "use_ai": False,
            "anchor_bbox": [0.1, 0.2, 0.6, 0.35],
        },
    ).raise_for_status().json()
    h2 = r2["history_item"]
    assert h2 is not None
    assert h2["bbox"] == [0.1, 0.2, 0.6, 0.35]
    assert h2["image_thumb_data_url"] is None

    # Other paper stays isolated
    assert client.get(f"/api/papers/{other_paper_id}/ask-history").json() == []

    history = client.get(f"/api/papers/{paper_id}/ask-history").raise_for_status().json()
    assert [item["id"] for item in history] == [h2["id"], h1["id"]]


def test_anchor_bbox_precedence_over_image_bbox(ask_workspace):
    client, _, paper_id, _ = ask_workspace

    # Only image_bbox provided -> saved as bbox
    res_img = client.post(
        f"/api/papers/{paper_id}/ask",
        json={
            "question": "Explain region",
            "page_num": 1,
            "use_ai": False,
            "image_bbox": [0.12, 0.22, 0.42, 0.52],
        },
    ).raise_for_status().json()
    assert res_img["history_item"]["bbox"] == [0.12, 0.22, 0.42, 0.52]

    # Both anchor_bbox and image_bbox provided -> anchor_bbox wins
    res_both = client.post(
        f"/api/papers/{paper_id}/ask",
        json={
            "question": "Explain region with anchor",
            "page_num": 1,
            "use_ai": False,
            "image_bbox": [0.1, 0.1, 0.2, 0.2],
            "anchor_bbox": [0.3, 0.4, 0.7, 0.6],
        },
    ).raise_for_status().json()
    assert res_both["history_item"]["bbox"] == [0.3, 0.4, 0.7, 0.6]


def test_save_history_false_skips_persistence(ask_workspace):
    client, _, paper_id, _ = ask_workspace

    res = client.post(
        f"/api/papers/{paper_id}/ask",
        json={
            "question": "kappa",
            "page_num": 1,
            "use_ai": False,
            "save_history": False,
        },
    ).raise_for_status().json()
    assert res["history_item"] is None
    assert client.get(f"/api/papers/{paper_id}/ask-history").json() == []


def test_ai_ask_passes_follow_up_context_and_persists_model(ask_workspace, monkeypatch: pytest.MonkeyPatch):
    client, _, paper_id, _ = ask_workspace
    captured: dict[str, object] = {}

    async def fake_complete(config, system, prompt, *, image=None, image_data_url=None, max_tokens=1500):
        captured["system"] = system
        captured["prompt"] = prompt
        captured["image_data_url"] = image_data_url
        return "结合前文，[S002] 中的耦合常数越大，模式分裂越明显。"

    monkeypatch.setattr(
        research_api,
        "_model",
        lambda request, data: ApiConfig(
            base_url="https://example.invalid/v1",
            api_key="test-key",
            model="test-vision-model",
        ),
    )
    monkeypatch.setattr(assistant, "complete", fake_complete)

    sketch_url = _make_transparent_png_data_url(1200, 900)
    res = client.post(
        f"/api/papers/{paper_id}/ask",
        json={
            "question": "那它和能级分裂是什么关系？",
            "excerpt": "The coupling constant (kappa) denotes the mode interaction strength.",
            "page_num": 1,
            "use_ai": True,
            "image_data_url": sketch_url,
            "anchor_bbox": [0.1, 0.15, 0.8, 0.3],
            "follow_up_context": [
                {"question": "kappa 是什么？", "answer": "kappa 表示模式耦合强度。"},
            ],
        },
    ).raise_for_status().json()

    prompt_data = json.loads(str(captured["prompt"]))
    assert prompt_data["前几轮追问上下文"] == [
        {"问": "kappa 是什么？", "答": "kappa 表示模式耦合强度。"}
    ]
    assert "前几轮追问上下文" in str(captured["system"])
    assert captured["image_data_url"] == sketch_url

    item = res["history_item"]
    assert item is not None
    assert item["model"] == "test-vision-model"
    assert item["bbox"] == [0.1, 0.15, 0.8, 0.3]
    thumb = item["image_thumb_data_url"]
    assert isinstance(thumb, str)
    assert thumb.startswith("data:image/jpeg;base64,")
    assert len(thumb.encode("ascii")) <= 220 * 1024

    # Verify decoded thumbnail has longest edge <= 640 and white background (transparent -> white)
    thumb_bytes = base64.b64decode(thumb.split(",", 1)[1])
    pix = pymupdf.Pixmap(thumb_bytes)
    assert max(pix.width, pix.height) <= 640
    assert pix.pixel(0, 0)[0] > 240 and pix.pixel(0, 0)[1] > 240 and pix.pixel(0, 0)[2] > 240


def test_thumbnail_compression_size_limits_and_fallbacks():
    # Large transparent PNG compresses well under 220KB and scales to <= 640px
    large_png = _make_transparent_png_data_url(1920, 1280)
    compressed = research_storage.compress_ask_thumbnail(large_png)
    assert compressed is not None
    assert compressed.startswith("data:image/jpeg;base64,")
    assert len(compressed) <= 220 * 1024
    out = pymupdf.Pixmap(base64.b64decode(compressed.split(",", 1)[1]))
    assert out.width == 640 and out.height == 427

    # Small unsupported WebP keeps original safely
    tiny_webp = _make_tiny_webp_data_url()
    assert research_storage.compress_ask_thumbnail(tiny_webp) == tiny_webp

    # Oversized unsupported WebP drops thumbnail instead of bloating SQLite
    huge_webp_b64 = base64.b64encode(b"RIFF" + b"0" * (240 * 1024)).decode("ascii")
    huge_webp = f"data:image/webp;base64,{huge_webp_b64}"
    assert research_storage.compress_ask_thumbnail(huge_webp) is None

    # Invalid/corrupted inputs never raise
    assert research_storage.compress_ask_thumbnail(None) is None
    assert research_storage.compress_ask_thumbnail("not-a-data-url") is None
    assert research_storage.compress_ask_thumbnail("data:image/png;base64,***bad***") == "data:image/png;base64,***bad***"


def test_delete_clear_404_cascade_and_validation(ask_workspace):
    client, db, paper_id, other_paper_id = ask_workspace

    # Missing paper -> 404 across all history endpoints
    assert client.get("/api/papers/missing-id/ask-history").status_code == 404
    assert client.delete("/api/papers/missing-id/ask-history/ask_nope").status_code == 404
    assert client.delete("/api/papers/missing-id/ask-history").status_code == 404

    # Follow-up context max_length=6 validation
    too_many_turns = [{"question": f"q{i}", "answer": f"a{i}"} for i in range(7)]
    assert (
        client.post(
            f"/api/papers/{paper_id}/ask",
            json={"question": "test", "page_num": 1, "follow_up_context": too_many_turns},
        ).status_code
        == 422
    )

    # Create two entries on paper_id and one on other_paper_id
    e1 = client.post(
        f"/api/papers/{paper_id}/ask",
        json={"question": "kappa", "page_num": 1, "use_ai": False},
    ).raise_for_status().json()["history_item"]["id"]
    e2 = client.post(
        f"/api/papers/{paper_id}/ask",
        json={"question": "efficiency", "page_num": 2, "use_ai": False},
    ).raise_for_status().json()["history_item"]["id"]
    other_e = client.post(
        f"/api/papers/{other_paper_id}/ask",
        json={"question": "kappa", "page_num": 1, "use_ai": False},
    ).raise_for_status().json()["history_item"]["id"]

    # Cross-paper delete and missing entry -> 404
    assert client.delete(f"/api/papers/{paper_id}/ask-history/{other_e}").status_code == 404
    assert client.delete(f"/api/papers/{paper_id}/ask-history/ask_missing").status_code == 404

    # Single delete removes only target
    assert client.delete(f"/api/papers/{paper_id}/ask-history/{e1}").status_code == 200
    assert [it["id"] for it in client.get(f"/api/papers/{paper_id}/ask-history").json()] == [e2]

    # Clear removes all items for paper_id, leaves other_paper_id intact
    assert client.delete(f"/api/papers/{paper_id}/ask-history").status_code == 200
    assert client.get(f"/api/papers/{paper_id}/ask-history").json() == []
    assert [it["id"] for it in client.get(f"/api/papers/{other_paper_id}/ask-history").json()] == [other_e]

    # Cascade delete when paper is deleted
    assert client.delete(f"/api/papers/{other_paper_id}").status_code == 200
    with db.connect() as conn:
        remaining = conn.execute(
            "SELECT COUNT(*) FROM paper_ask_history WHERE paper_id = ?",
            (other_paper_id,),
        ).fetchone()[0]
    assert remaining == 0
