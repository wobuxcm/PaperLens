"""Tests for bilingual mode backend support: reading_state 'bilingual' view & per-page translate-api."""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pymupdf
import pytest
from fastapi.testclient import TestClient

from app.api import routes_translation as routes_translation_mod
from app.config import Settings, build_settings
from app.main import create_app
from app.schemas import ApiConfig, GlossaryTerm, SentenceItem


@pytest.fixture()
def isolated_client(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> Iterator[tuple[Settings, TestClient]]:
    """Create an isolated FastAPI TestClient without touching real DB or credentials."""
    for env_key in (
        "PAPERLENS_LLM_API_KEY",
        "DASHSCOPE_API_KEY",
        "PAPERLENS_LLM_PROVIDER",
        "PAPERLENS_LLM_BASE_URL",
        "PAPERLENS_LLM_MODEL",
        "PAPERLENS_LLM_AVAILABLE_MODELS",
        "PAPERLENS_LLM_KEY_FILE",
        "PAPERLENS_LLM_KEY_REF",
    ):
        monkeypatch.delenv(env_key, raising=False)

    dist_dir = tmp_path / "frontend_dist"
    dist_dir.mkdir(parents=True, exist_ok=True)
    (dist_dir / "index.html").write_text("<html><body>SPA</body></html>", encoding="utf-8")

    mock_env = tmp_path / "empty.env"
    mock_env.write_text("", encoding="utf-8")

    settings = build_settings(
        project_root=tmp_path,
        data_dir=tmp_path / "data",
        exchange_dir=tmp_path / "workspace_exchange",
        db_path=tmp_path / "data" / "paper_lens.db",
        frontend_dist_dir=dist_dir,
        zotero_dir=tmp_path / "zotero_unused",
        env_file=mock_env,
        host="127.0.0.1",
        port=8765,
    )
    app = create_app(settings=settings, enable_watcher=False)
    with TestClient(app) as client:
        yield settings, client


def _create_two_page_pdf(path: Path) -> Path:
    doc = pymupdf.open()
    try:
        p1 = doc.new_page(width=612, height=792)
        p1.insert_text((72, 90), "1. Introduction", fontsize=14)
        p1.insert_text(
            (72, 125),
            "Optical metasurfaces enable subwavelength phase control across visible bands.",
            fontsize=11,
        )
        p2 = doc.new_page(width=612, height=792)
        p2.insert_text((72, 90), "2. Experimental Results", fontsize=14)
        p2.insert_text(
            (72, 125),
            "Measured focusing efficiency reaches eighty percent at the target wavelength.",
            fontsize=11,
        )
        doc.save(str(path))
    finally:
        doc.close()
    return path


def _upload_two_page_paper(client: TestClient, tmp_path: Path) -> str:
    pdf_path = _create_two_page_pdf(tmp_path / "two_page.pdf")
    with pdf_path.open("rb") as fh:
        res = client.post(
            "/api/papers/upload",
            files={"file": ("two_page.pdf", fh, "application/pdf")},
        )
    assert res.status_code == 200, res.text
    return str(res.json()["paper"]["id"])


def test_reading_state_persists_bilingual_view(
    isolated_client: tuple[Settings, TestClient],
    tmp_path: Path,
) -> None:
    _, client = isolated_client
    paper_id = _upload_two_page_paper(client, tmp_path)

    put_res = client.put(
        f"/api/papers/{paper_id}/reading-state",
        json={"last_active_view": "bilingual", "last_page_num": 2},
    )
    assert put_res.status_code == 200, put_res.text
    body = put_res.json()
    assert body["last_active_view"] == "bilingual"
    assert body["last_page_num"] == 2

    # Partial update touching only page number must preserve bilingual view
    put_page_only = client.put(
        f"/api/papers/{paper_id}/reading-state",
        json={"last_page_num": 1},
    )
    assert put_page_only.status_code == 200
    assert put_page_only.json()["last_active_view"] == "bilingual"
    assert put_page_only.json()["last_page_num"] == 1

    # Round-trip via GET reading-state and GET paper detail
    get_res = client.get(f"/api/papers/{paper_id}/reading-state")
    assert get_res.status_code == 200
    assert get_res.json()["last_active_view"] == "bilingual"

    detail_res = client.get(f"/api/papers/{paper_id}")
    assert detail_res.status_code == 200
    assert detail_res.json()["reading_state"]["last_active_view"] == "bilingual"

    # Invalid view rejected with 422
    bad_res = client.put(
        f"/api/papers/{paper_id}/reading-state",
        json={"last_active_view": "unknown_view"},
    )
    assert bad_res.status_code == 422


def test_translate_api_filters_by_page_nums(
    isolated_client: tuple[Settings, TestClient],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, client = isolated_client
    paper_id = _upload_two_page_paper(client, tmp_path)

    detail = client.get(f"/api/papers/{paper_id}").json()
    p1_ids = [s["seq_id"] for s in detail["sentences"] if s["page_num"] == 1]
    p2_ids = [s["seq_id"] for s in detail["sentences"] if s["page_num"] == 2]
    assert p1_ids and p2_ids

    captured_calls: list[list[str]] = []

    async def fake_translate(
        targets: list[SentenceItem],
        glossary: list[GlossaryTerm],
        api_config: ApiConfig,
        *,
        on_batch_done: Any = None,
    ) -> tuple[dict[str, str], list[str]]:
        captured_calls.append([s.seq_id for s in targets])
        mapped = {s.seq_id: f"译文-{s.seq_id}" for s in targets}
        if mapped and on_batch_done is not None:
            on_batch_done(mapped)
        return mapped, []

    monkeypatch.setattr(routes_translation_mod, "translate_sentences_via_api", fake_translate)

    # Translate ONLY page 2
    res = client.post(
        f"/api/papers/{paper_id}/translate-api",
        json={
            "use_server_default": False,
            "base_url": "https://example.invalid/v1",
            "api_key": "test-key",
            "model": "test-model",
            "only_missing": True,
            "page_nums": [2],
        },
    )
    assert res.status_code == 200, res.text
    payload = res.json()
    assert payload["updated_count"] == len(p2_ids)
    assert captured_calls == [p2_ids]

    # Verify page 1 remains untranslated and page 2 is translated
    after = client.get(f"/api/papers/{paper_id}").json()
    for sent in after["sentences"]:
        if sent["page_num"] == 1:
            assert not sent["translated_text"]
        elif sent["page_num"] == 2:
            assert sent["translated_text"] == f"译文-{sent['seq_id']}"

    # Calling again for page 2 with only_missing=True sends empty target list (0 updates)
    res_again = client.post(
        f"/api/papers/{paper_id}/translate-api",
        json={
            "use_server_default": False,
            "base_url": "https://example.invalid/v1",
            "api_key": "test-key",
            "model": "test-model",
            "only_missing": True,
            "page_nums": [2],
        },
    )
    assert res_again.status_code == 200
    assert res_again.json()["updated_count"] == 0
    assert captured_calls[-1] == []


def test_split_sentences_handles_missing_space_boundaries() -> None:
    from app.parser.pdf_parser import split_sentences

    assert split_sentences(
        "diminishing the sense of immersion.To address this interference, IR is used."
    ) == [
        "diminishing the sense of immersion.",
        "To address this interference, IR is used.",
    ]
    assert split_sentences(
        "yielding the fitting model given in Eq. (6).By substituting into Eq. (4), DoLP is obtained."
    ) == [
        "yielding the fitting model given in Eq. (6).",
        "By substituting into Eq. (4), DoLP is obtained.",
    ]
    assert split_sentences(
        "measured by an ellipsometer [26].This reveals the physical trend."
    ) == [
        "measured by an ellipsometer [26].",
        "This reveals the physical trend.",
    ]
    # Abbreviations, decimals, and URLs remain intact
    assert split_sentences(
        "See e.g. Fig. 1 and https://www.nature.com/articles/1 for 1.55 um results."
    ) == [
        "See e.g. Fig. 1 and https://www.nature.com/articles/1 for 1.55 um results.",
    ]


def test_sentence_rects_endpoint_returns_distinct_sentence_boxes(
    isolated_client: tuple[Settings, TestClient],
    tmp_path: Path,
) -> None:
    _, client = isolated_client
    pdf_path = tmp_path / "multi_sent.pdf"
    doc = pymupdf.open()
    try:
        page = doc.new_page(width=612, height=792)
        rect = pymupdf.Rect(72, 100, 520, 320)
        paragraph = (
            "First sentence introduces the optical measurement setup clearly across the page. "
            "Second sentence explains the polarization calibration procedure in detail. "
            "Third sentence reports the final reconstruction accuracy achieved by our method."
        )
        page.insert_textbox(rect, paragraph, fontsize=11)
        doc.save(str(pdf_path))
    finally:
        doc.close()

    with pdf_path.open("rb") as fh:
        up = client.post(
            "/api/papers/upload",
            files={"file": ("multi_sent.pdf", fh, "application/pdf")},
        )
    assert up.status_code == 200, up.text
    paper_id = str(up.json()["paper"]["id"])

    detail = client.get(f"/api/papers/{paper_id}").json()
    assert len(detail["sentences"]) == 3

    rects_res = client.get(f"/api/papers/{paper_id}/sentence-rects?page=1")
    assert rects_res.status_code == 200, rects_res.text
    payload = rects_res.json()
    assert payload["paper_id"] == paper_id
    assert payload["page_num"] == 1
    assert len(payload["sentences"]) == 3

    # Each sentence gets normalized [0..1] rects and distinct coordinates (not all identical block bbox)
    rect_sets = []
    for item in payload["sentences"]:
        assert item["rects"], f"Expected non-empty rects for {item['seq_id']}"
        for x0, y0, x1, y1 in item["rects"]:
            assert 0.0 <= x0 < x1 <= 1.0
            assert 0.0 <= y0 < y1 <= 1.0
        rect_sets.append(tuple(tuple(r) for r in item["rects"]))
    assert len(set(rect_sets)) == 3


def test_spa_index_html_disables_browser_cache(
    isolated_client: tuple[Settings, TestClient],
) -> None:
    _, client = isolated_client
    res = client.get("/")
    assert res.status_code == 200
    cache_control = res.headers.get("cache-control", "").lower()
    assert "no-cache" in cache_control
    assert "no-store" in cache_control
