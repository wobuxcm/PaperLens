"""Adversarial boundary, follow-up merge, DB migration, and regression edge-case tests."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

import httpx
import pymupdf
import pytest
from fastapi.testclient import TestClient

from app.config import Settings, build_settings
from app.dictionary.pdf_words import (
    RawPageToken,
    build_aligned_word_items,
    extract_raw_page_tokens,
)
from app.main import create_app
from app.schemas import ApiConfig
from app.storage.db import Database
from app.translator.api_client import align_page_words_via_api


MOCK_SECRET_KEY = "sk-ws-mocktokenvalue00009999"


def _make_unicode_pdf(path: Path, lines: list[tuple[float, str]]) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    doc = pymupdf.open()
    page = doc.new_page(width=612, height=792)
    font_path = Path("C:/Windows/Fonts/arial.ttf")
    if font_path.exists():
        page.insert_font(fontname="utf_body", fontfile=str(font_path))
        fontname = "utf_body"
    else:
        fontname = "helv"
    for y_top, text in lines:
        page.insert_textbox(
            pymupdf.Rect(50, y_top, 560, y_top + 32),
            text,
            fontsize=10,
            fontname=fontname,
        )
    doc.save(str(path))
    doc.close()
    return path


def test_r1_list_marker_a_paren_not_leaked_as_article(tmp_path: Path) -> None:
    """List item markers like 'a)' must be skipped like '(a)' and 'b)', not emitted as prose 'a'."""
    pdf_path = _make_unicode_pdf(
        tmp_path / "list_markers.pdf",
        [
            (110.0, "a) First item in the list."),
            (145.0, "(a) Second item in the list."),
            (180.0, "Consider a = b + c in optics."),
            (215.0, "When roughness increases, a"),
        ],
    )
    _, _, tokens = extract_raw_page_tokens(pdf_path, 1)
    by_block: dict[int, list[str]] = {}
    for tok in tokens:
        by_block.setdefault(tok.block_no, []).append(tok.text)

    assert "a" not in by_block[0], f"List marker 'a)' leaked as prose 'a': {by_block[0]}"
    assert "a" not in by_block[1], f"Subfigure/list '(a)' leaked as prose 'a': {by_block[1]}"
    assert "a" not in by_block[2], f"Equation 'a = b' leaked as prose 'a': {by_block[2]}"
    assert "a" in by_block[3], f"Prose line-end article 'a' was unexpectedly dropped: {by_block[3]}"


def test_r1_degree_celsius_kelvin_and_comma_degree_boundaries(tmp_path: Path) -> None:
    """Single-letter temp units (12◦C, 100◦K) stay skipped while 12◦Celsius splits cleanly."""
    pdf_path = _make_unicode_pdf(
        tmp_path / "temp_units.pdf",
        [
            (110.0, "Measured at 12\u25e6C and 100\u25e6K with 20\u00b0of and 15\u00bafor shifts."),
            (145.0, "Heated to 12\u25e6Celsius during testing."),
        ],
    )
    _, _, tokens = extract_raw_page_tokens(pdf_path, 1)
    texts = [t.text for t in tokens]
    assert "C" not in texts and "K" not in texts
    assert "of" in texts and "for" in texts
    assert "Celsius" in texts


def test_r2_empty_raw_spans_still_renders_enriched_body_lines(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """If align_page_words_via_api returns [] and enrich backfill populates word_cache, body lines must render."""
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

    dist_dir = tmp_path / "dist"
    dist_dir.mkdir(parents=True, exist_ok=True)
    (dist_dir / "index.html").write_text("<html></html>", encoding="utf-8")
    creds = tmp_path / "creds.yaml"
    creds.write_text(f"version: 1\nrefs:\n  DASHSCOPE_API_KEY: {MOCK_SECRET_KEY}\n", encoding="utf-8")
    env_file = tmp_path / "backend.env"
    env_file.write_text(
        "PAPERLENS_LLM_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1\n"
        "PAPERLENS_LLM_MODEL=qwen3.8-flash\n"
        f"PAPERLENS_LLM_KEY_FILE={creds}\n"
        "PAPERLENS_LLM_KEY_REF=DASHSCOPE_API_KEY\n",
        encoding="utf-8",
    )
    settings = build_settings(
        project_root=tmp_path,
        data_dir=tmp_path / "data",
        exchange_dir=tmp_path / "exchange",
        db_path=tmp_path / "data" / "paper_lens.db",
        frontend_dist_dir=dist_dir,
        zotero_dir=tmp_path / "zotero",
        env_file=env_file,
        host="127.0.0.1",
        port=8765,
    )
    app = create_app(settings=settings, enable_watcher=False)

    pdf_path = _make_unicode_pdf(
        tmp_path / "empty_align_backfill.pdf",
        [(120.0, "Unusual ellipsometric identifiability improves surface imaging.")],
    )

    async def fake_post(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        user_msg = str(kwargs["json"]["messages"][-1]["content"])
        if "Words:" in user_msg:
            content_obj: Any = {
                "ellipsometric": "椭圆偏振",
                "identifiability": "可辨识性",
            }
        else:
            # Simulate empty primary + empty follow-up alignment
            content_obj = {"L1": []}
        return httpx.Response(
            200,
            request=httpx.Request("POST", url),
            json={"choices": [{"message": {"content": json.dumps(content_obj, ensure_ascii=False)}}]},
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)

    with TestClient(app) as client:
        upload = client.post(
            "/api/papers/upload",
            files={"file": ("empty_align_backfill.pdf", pdf_path.read_bytes(), "application/pdf")},
        )
        assert upload.status_code == 200
        paper_id = upload.json()["paper"]["id"]

        resp = client.post(
            f"/api/papers/{paper_id}/align-page-words",
            json={"page_num": 1, "use_server_default": True},
        )
        assert resp.status_code == 200
        words = resp.json()["words"]
        by_lower = {w["text"].lower(): w for w in words}
        assert by_lower.get("ellipsometric", {}).get("zh") == "椭圆偏振"
        assert by_lower.get("identifiability", {}).get("zh") == "可辨识性"


@pytest.mark.anyio
async def test_r2_followup_truncation_non_overlapping_merge_and_oor_guard(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Mid-line truncation triggers 1 follow-up, skips overlapping spans, and rejects OOR indices."""
    tokens = [
        RawPageToken(idx=0, x0=0.10, y0=0.15, x1=0.20, y1=0.165, text="optical", block_no=1, line_no=0, word_no=0),
        RawPageToken(idx=1, x0=0.21, y0=0.15, x1=0.30, y1=0.165, text="imaging", block_no=1, line_no=0, word_no=1),
        RawPageToken(idx=2, x0=0.10, y0=0.20, x1=0.18, y1=0.215, text="active", block_no=1, line_no=1, word_no=0),
        RawPageToken(idx=3, x0=0.19, y0=0.20, x1=0.27, y1=0.215, text="laser", block_no=1, line_no=1, word_no=1),
        RawPageToken(idx=4, x0=0.28, y0=0.20, x1=0.36, y1=0.215, text="method", block_no=1, line_no=1, word_no=2),
        RawPageToken(idx=5, x0=0.37, y0=0.20, x1=0.45, y1=0.215, text="for", block_no=1, line_no=1, word_no=3),
        RawPageToken(idx=6, x0=0.46, y0=0.20, x1=0.54, y1=0.215, text="rapid", block_no=1, line_no=1, word_no=4),
        RawPageToken(idx=7, x0=0.55, y0=0.20, x1=0.63, y1=0.215, text="surface", block_no=1, line_no=1, word_no=5),
        RawPageToken(idx=8, x0=0.64, y0=0.20, x1=0.72, y1=0.215, text="shape", block_no=1, line_no=1, word_no=6),
        RawPageToken(idx=9, x0=0.73, y0=0.20, x1=0.81, y1=0.215, text="recovery", block_no=1, line_no=1, word_no=7),
    ]
    calls = {"n": 0}

    async def fake_post(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        calls["n"] += 1
        if calls["n"] == 1:
            body: Any = {
                "L1": [["optical imaging", "光学成像"]],
                "L2": [["active laser", "主动激光"]],
            }
        else:
            body = {
                "L1": [
                    ["active laser method", "重叠测试"],
                    ["for rapid", "用于快速"],
                    ["surface shape recovery", "表面形状恢复"],
                    [99, 100, "越界"],
                ]
            }
        return httpx.Response(
            200,
            request=httpx.Request("POST", url),
            json={"choices": [{"message": {"content": json.dumps(body, ensure_ascii=False)}}]},
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)
    cfg = ApiConfig(base_url="https://api.example.com/v1", api_key=MOCK_SECRET_KEY, model="qwen3.8-flash")
    spans = await align_page_words_via_api(tokens, "Test", [], cfg)
    assert calls["n"] == 2
    assert all(zh != "重叠测试" for _, _, zh in spans)
    assert all(0 <= s <= e <= 9 for s, e, _ in spans)
    assert (5, 6, "用于快速") in spans
    assert (7, 9, "表面形状恢复") in spans


def test_r3_init_schema_idempotency_and_mixed_case_skip_cleanup(tmp_path: Path) -> None:
    """init_schema() stays idempotent across repeated calls and purges mixed-case domain abbr skips."""
    db_path = tmp_path / "mixed_case.db"
    conn = sqlite3.connect(str(db_path))
    conn.executescript(
        """
        CREATE TABLE word_cache (
            lemma TEXT PRIMARY KEY COLLATE NOCASE,
            zh TEXT NOT NULL,
            source TEXT NOT NULL DEFAULT 'api',
            updated_at TEXT NOT NULL
        );
        INSERT INTO word_cache VALUES ('DoLP', '', 'skip', '2026-01-01T00:00:00Z');
        INSERT INTO word_cache VALUES ('TOF', '', 'skip', '2026-01-01T00:00:00Z');
        INSERT INTO word_cache VALUES ('et', '', 'skip', '2026-01-01T00:00:00Z');
        """
    )
    conn.commit()
    conn.close()

    db = Database(db_path, data_dir=tmp_path)
    for _ in range(3):
        db.init_schema()
    wc = db.get_word_cache()
    assert "dolp" not in wc and "tof" not in wc
    assert wc.get("et") == ("", "skip")
