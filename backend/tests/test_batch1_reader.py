"""Tests for Batch 1 backend features: reading state persistence, outline, references, and page-crop."""

from __future__ import annotations

import sqlite3
import struct
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import pymupdf
import pytest
from fastapi.testclient import TestClient

from app.config import Settings, build_settings
from app.main import create_app
from app.parser.references import (
    MAX_CROP_DIM_PX,
    extract_paper_outline,
    extract_paper_references,
    render_page_crop_png,
)
from app.schemas import BlockItem, PageSize, SentenceItem
from app.storage.db import MAX_SCRATCHED_WORD_IDS, Database


PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def _png_dimensions(data: bytes) -> tuple[int, int]:
    assert data.startswith(PNG_SIGNATURE), "Response body must be a valid PNG"
    assert len(data) >= 24
    width, height = struct.unpack(">II", data[16:24])
    return width, height


@pytest.fixture()
def isolated_env(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[Settings, TestClient]:
    """Create an isolated FastAPI TestClient without touching data/paper_lens.db or Zotero."""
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


def _make_sample_image_png(path: Path) -> Path:
    doc = pymupdf.open()
    try:
        page = doc.new_page(width=200, height=120)
        page.draw_rect(pymupdf.Rect(5, 5, 195, 115), color=(0.1, 0.3, 0.6), fill=(0.9, 0.95, 1.0))
        page.insert_text((25, 65), "Synthetic Plot", fontsize=16, color=(0.05, 0.2, 0.5))
        pix = page.get_pixmap(dpi=72)
        pix.save(str(path))
    finally:
        doc.close()
    return path


def _make_rich_academic_pdf(path: Path, tmp_dir: Path, *, with_toc: bool = False) -> Path:
    """Create a 2-page PDF with headings, raster figure, vector table, equations, and references."""
    img_path = _make_sample_image_png(tmp_dir / "fig1_raster.png")
    doc = pymupdf.open()
    try:
        p1 = doc.new_page(width=612, height=792)
        p1.insert_text((54, 62), "Optical Cavities for Sensing", fontsize=18, fontname="hebo")
        p1.insert_text((54, 102), "1. Introduction", fontsize=13, fontname="hebo")
        p1.insert_text(
            (54, 128),
            "As shown in Fig. 1, the cavity achieves high quality factor in silicon.",
            fontsize=10.5,
            fontname="helv",
        )
        # Embedded raster figure >= 60x60
        p1.insert_image(pymupdf.Rect(100, 160, 360, 290), filename=str(img_path))
        p1.insert_text(
            (54, 312),
            "Fig. 1. Measured transmission spectrum of the photonic cavity.",
            fontsize=9.5,
            fontname="helv",
        )
        p1.insert_text((54, 355), "2. Theory", fontsize=13, fontname="hebo")
        p1.insert_text((54, 385), "2.1 Dispersion Model", fontsize=11.5, fontname="hebo")
        # Inline equation ending in (1)
        p1.insert_text((110, 420), "E(k) = h * c / lambda + delta_0", fontsize=11, fontname="helv")
        p1.insert_text((520, 420), "(1)", fontsize=11, fontname="helv")
        # Single-line equation with right-aligned tag
        p1.insert_text((110, 460), "Q = omega_0 / gamma = 2 * pi * f_0 / delta_f   (2)", fontsize=11, fontname="helv")

        # Table with caption above and vector borders below
        p1.insert_text((54, 515), "Table 1: Summary of cavity parameters.", fontsize=9.5, fontname="helv")
        p1.draw_rect(pymupdf.Rect(54, 530, 460, 610), color=(0.2, 0.2, 0.2), width=1.0)
        p1.draw_line((54, 558), (460, 558), color=(0.2, 0.2, 0.2), width=0.8)
        p1.draw_line((54, 584), (460, 584), color=(0.5, 0.5, 0.5), width=0.5)
        p1.insert_text((62, 548), "Parameter", fontsize=9, fontname="hebo")
        p1.insert_text((220, 548), "Value", fontsize=9, fontname="hebo")
        p1.insert_text((62, 574), "Wavelength", fontsize=9, fontname="helv")
        p1.insert_text((220, 574), "1550 nm", fontsize=9, fontname="helv")

        # Page 2: Vector figure + References
        p2 = doc.new_page(width=612, height=792)
        p2.insert_text((54, 60), "3. Results", fontsize=13, fontname="hebo")
        # Vector-only figure (no raster image)
        p2.draw_rect(pymupdf.Rect(80, 90, 320, 190), color=(0.05, 0.4, 0.4), width=1.2)
        p2.draw_line((95, 175), (305, 110), color=(0.8, 0.2, 0.2), width=1.8)
        p2.insert_text(
            (54, 212),
            "Figure 2 | Vector sensitivity curve across wavelength.",
            fontsize=9.5,
            fontname="helv",
        )

        p2.insert_text((54, 280), "References", fontsize=13, fontname="hebo")
        p2.insert_text(
            (54, 310),
            "[1] A. Smith and B. Jones, Dielectric resonators for flat optics,",
            fontsize=9.5,
            fontname="helv",
        )
        p2.insert_text(
            (68, 324),
            "Nature Photonics 14, 123-130 (2020).",
            fontsize=9.5,
            fontname="helv",
        )
        p2.insert_text(
            (54, 348),
            "[2] C. Lee, Broadband achromatic metalens design, Science 362,",
            fontsize=9.5,
            fontname="helv",
        )
        p2.insert_text(
            (68, 362),
            "45-50 (2018).",
            fontsize=9.5,
            fontname="helv",
        )
        p2.insert_text(
            (54, 386),
            "[12] D. Wang et al., High-Q photonic cavities, Optica 9, 88 (2022).",
            fontsize=9.5,
            fontname="helv",
        )

        if with_toc:
            # Include valid nested levels (level 4 clamped to 3) and dirty whitespace + empty title
            doc.set_toc(
                [
                    [1, "  1.   Introduction  ", 1],
                    [2, "2.1  Dispersion Model", 1],
                    [3, "   ", 1],
                    [4, "Deep Bookmark", 2],
                ]
            )

        doc.save(str(path))
    finally:
        doc.close()
    return path


def _upload_pdf(client: TestClient, pdf_path: Path) -> str:
    resp = client.post(
        "/api/papers/upload",
        files={"file": (pdf_path.name, pdf_path.read_bytes(), "application/pdf")},
    )
    assert resp.status_code == 200, resp.text
    return resp.json()["paper"]["id"]


def test_reading_state_defaults_partial_updates_clamping_and_cascade_delete(
    isolated_env: tuple[Settings, TestClient],
    tmp_path: Path,
) -> None:
    settings, client = isolated_env
    pdf_path = _make_rich_academic_pdf(tmp_path / "state_paper.pdf", tmp_path)
    paper_id = _upload_pdf(client, pdf_path)

    # 1. Default reading state via dedicated endpoint and detail endpoint
    r_get = client.get(f"/api/papers/{paper_id}/reading-state")
    assert r_get.status_code == 200
    assert r_get.json() == {
        "paper_id": paper_id,
        "last_page_num": 1,
        "last_active_view": "pdf",
        "pdf_scratched_word_ids": [],
        "updated_at": None,
    }

    detail = client.get(f"/api/papers/{paper_id}")
    assert detail.status_code == 200
    assert detail.json()["reading_state"]["last_page_num"] == 1
    assert detail.json()["reading_state"]["last_active_view"] == "pdf"

    # 2. Partial update: page only (clamped to page_count=2)
    r_put1 = client.put(
        f"/api/papers/{paper_id}/reading-state",
        json={"last_page_num": 99},
    )
    assert r_put1.status_code == 200
    data1 = r_put1.json()
    assert data1["last_page_num"] == 2
    assert data1["last_active_view"] == "pdf"
    assert data1["pdf_scratched_word_ids"] == []
    assert data1["updated_at"] is not None

    # 3. Partial update: view only keeps page=2
    r_put2 = client.put(
        f"/api/papers/{paper_id}/reading-state",
        json={"last_active_view": "reflow"},
    )
    assert r_put2.status_code == 200
    data2 = r_put2.json()
    assert data2["last_page_num"] == 2
    assert data2["last_active_view"] == "reflow"

    # 4. Partial update: scratched word IDs deduplicated in order while preserving page & view
    r_put3 = client.put(
        f"/api/papers/{paper_id}/reading-state",
        json={"pdf_scratched_word_ids": ["p1_w2", "p1_w1", "p1_w2", "  ", "p2_w5"]},
    )
    assert r_put3.status_code == 200
    data3 = r_put3.json()
    assert data3["last_page_num"] == 2
    assert data3["last_active_view"] == "reflow"
    assert data3["pdf_scratched_word_ids"] == ["p1_w2", "p1_w1", "p2_w5"]

    # Detail response reflects latest persisted reading state
    detail2 = client.get(f"/api/papers/{paper_id}")
    assert detail2.status_code == 200
    assert detail2.json()["reading_state"] == data3

    # 5. Upper bound cap of 20000 scratched IDs
    huge_ids = [f"w{i}" for i in range(MAX_SCRATCHED_WORD_IDS + 50)]
    db = Database(settings.db_path)
    capped = db.upsert_reading_state(paper_id, pdf_scratched_word_ids=huge_ids)
    assert capped is not None
    assert len(capped.pdf_scratched_word_ids) == MAX_SCRATCHED_WORD_IDS
    assert capped.pdf_scratched_word_ids[0] == "w0"

    # 6. Cascade delete cleans paper_reading_state row
    r_del = client.delete(f"/api/papers/{paper_id}")
    assert r_del.status_code == 200
    assert client.get(f"/api/papers/{paper_id}/reading-state").status_code == 404
    with sqlite3.connect(str(settings.db_path)) as conn:
        cnt = conn.execute(
            "SELECT COUNT(*) FROM paper_reading_state WHERE paper_id = ?",
            (paper_id,),
        ).fetchone()[0]
    assert cnt == 0

    # 7. Missing paper returns 404 on all new routes
    missing = "nonexistent-paper-id"
    assert client.get(f"/api/papers/{missing}/reading-state").status_code == 404
    assert client.put(f"/api/papers/{missing}/reading-state", json={"last_page_num": 1}).status_code == 404
    assert client.get(f"/api/papers/{missing}/outline").status_code == 404
    assert client.get(f"/api/papers/{missing}/references").status_code == 404
    assert (
        client.get(f"/api/papers/{missing}/page-crop?page=1&x0=0.1&y0=0.1&x1=0.5&y1=0.5").status_code
        == 404
    )


def test_outline_pdf_toc_and_headings_fallback(
    isolated_env: tuple[Settings, TestClient],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, client = isolated_env

    # 1. PDF with embedded TOC bookmarks
    toc_pdf = _make_rich_academic_pdf(tmp_path / "with_toc.pdf", tmp_path, with_toc=True)
    toc_paper_id = _upload_pdf(client, toc_pdf)
    r_toc = client.get(f"/api/papers/{toc_paper_id}/outline")
    assert r_toc.status_code == 200
    toc_items = r_toc.json()["items"]
    assert len(toc_items) == 3  # blank bookmark filtered out
    assert all(item["source"] == "pdf_toc" for item in toc_items)
    assert toc_items[0]["title"] == "1. Introduction"
    assert toc_items[0]["level"] == 1
    assert toc_items[0]["page_num"] == 1
    assert toc_items[1]["title"] == "2.1 Dispersion Model"
    assert toc_items[1]["level"] == 2
    assert toc_items[2]["title"] == "Deep Bookmark"
    assert toc_items[2]["level"] == 3  # clamped from 4
    assert toc_items[2]["page_num"] == 2

    # 1b. Defensive clamping when a real-world malformed PDF reports level=5 or page=99
    class _MalformedTocDoc:
        page_count = 2

        def __enter__(self) -> _MalformedTocDoc:
            return self

        def __exit__(self, *args: object) -> None:
            return None

        def get_toc(self, simple: bool = True) -> list[list[object]]:
            return [
                [0, "Zero Level", 0],
                [5, "Too Deep", 99],
                [2, "   ", 1],
            ]

    with monkeypatch.context() as mp:
        mp.setattr(pymupdf, "open", lambda *_a, **_kw: _MalformedTocDoc())
        clamped_toc = extract_paper_outline(toc_pdf, [], 2)
    assert [(it.title, it.level, it.page_num, it.source) for it in clamped_toc] == [
        ("Zero Level", 1, 1, "pdf_toc"),
        ("Too Deep", 3, 2, "pdf_toc"),
    ]

    # 2. PDF without TOC falls back to headings extraction
    no_toc_pdf = _make_rich_academic_pdf(tmp_path / "no_toc.pdf", tmp_path, with_toc=False)
    no_toc_paper_id = _upload_pdf(client, no_toc_pdf)
    r_hd = client.get(f"/api/papers/{no_toc_paper_id}/outline")
    assert r_hd.status_code == 200
    hd_items = r_hd.json()["items"]
    assert hd_items
    assert all(item["source"] == "headings" for item in hd_items)
    titles = [item["title"] for item in hd_items]
    assert any("1. Introduction" in t for t in titles)
    assert any("2. Theory" in t for t in titles)
    assert any("2.1 Dispersion Model" in t for t in titles)
    assert any(t == "References" for t in titles)
    # Captions must not leak into outline
    assert not any(t.startswith(("Fig.", "Figure", "Table")) for t in titles)
    level_by_title = {item["title"]: item["level"] for item in hd_items}
    assert level_by_title["2.1 Dispersion Model"] == 2

    # 3. Synthetic Chinese headings & filtering of long headings / captions
    synthetic_blocks = [
        BlockItem(id="b1", paper_id="p", page_num=1, block_index=0, block_type="heading", bbox=[0, 0, 100, 20], source_text="摘 要"),
        BlockItem(id="b2", paper_id="p", page_num=1, block_index=1, block_type="text", bbox=[0, 30, 100, 50], source_text="第1章 绪论"),
        BlockItem(id="b3", paper_id="p", page_num=1, block_index=2, block_type="text", bbox=[0, 60, 100, 80], source_text="1.1 研究背景"),
        BlockItem(id="b4", paper_id="p", page_num=1, block_index=3, block_type="text", bbox=[0, 90, 100, 110], source_text="1.1.2 核心问题"),
        BlockItem(id="b5", paper_id="p", page_num=1, block_index=4, block_type="heading", bbox=[0, 120, 100, 140], source_text="Fig. 1. Caption should be ignored"),
        BlockItem(id="b6", paper_id="p", page_num=1, block_index=5, block_type="heading", bbox=[0, 150, 100, 170], source_text="A" * 130),
        BlockItem(id="b7", paper_id="p", page_num=2, block_index=0, block_type="heading", bbox=[0, 0, 100, 20], source_text="参考文献"),
    ]
    cn_outline = extract_paper_outline(None, synthetic_blocks, 2)
    assert [(it.title, it.level, it.page_num) for it in cn_outline] == [
        ("摘 要", 1, 1),
        ("第1章 绪论", 1, 1),
        ("1.1 研究背景", 2, 1),
        ("1.1.2 核心问题", 3, 1),
        ("参考文献", 1, 2),
    ]


def test_references_extraction_and_page_crop_validation(
    isolated_env: tuple[Settings, TestClient],
    tmp_path: Path,
) -> None:
    _, client = isolated_env
    pdf_path = _make_rich_academic_pdf(tmp_path / "refs_paper.pdf", tmp_path, with_toc=False)
    paper_id = _upload_pdf(client, pdf_path)

    r_ref = client.get(f"/api/papers/{paper_id}/references")
    assert r_ref.status_code == 200
    payload = r_ref.json()
    assert payload["paper_id"] == paper_id

    # Figures & tables
    figs = payload["figures"]
    fig_map = {(f["kind"], f["label"]): f for f in figs}
    assert ("figure", "1") in fig_map
    assert ("figure", "2") in fig_map
    assert ("table", "1") in fig_map

    fig1 = fig_map[("figure", "1")]
    assert fig1["display_label"] == "Fig. 1"
    assert fig1["image_url"] is not None
    assert fig1["crop_url"] is not None
    assert fig1["bbox"] is not None
    assert all(0.0 <= v <= 1.0 for v in fig1["bbox"])
    assert "Measured transmission" in fig1["caption"]

    # Ensure crop_url actually returns a valid PNG with caching header
    crop_resp = client.get(fig1["crop_url"])
    assert crop_resp.status_code == 200
    assert crop_resp.headers["content-type"] == "image/png"
    assert "max-age=3600" in crop_resp.headers.get("cache-control", "")
    cw, ch = _png_dimensions(crop_resp.content)
    assert cw > 0 and ch > 0
    assert max(cw, ch) <= MAX_CROP_DIM_PX

    # Vector-only Fig. 2 & Table 1 crops also render valid PNGs and frame the drawing region
    fig2 = fig_map[("figure", "2")]
    assert fig2["crop_url"] is not None
    assert fig2["bbox"] is not None
    assert fig2["bbox"][1] < 0.2  # expanded upward to include vector drawing (y=90..190)
    assert client.get(fig2["crop_url"]).status_code == 200

    tab1 = fig_map[("table", "1")]
    assert tab1["display_label"] == "Table 1"
    assert tab1["bbox"] is not None
    assert tab1["bbox"][3] > 0.72  # expanded downward to include table box (y=530..610)
    assert client.get(tab1["crop_url"]).status_code == 200

    # Equations (both split right-margin "(1)" and inline "(2)")
    eq_map = {e["label"]: e for e in payload["equations"]}
    assert "1" in eq_map
    assert "2" in eq_map
    assert eq_map["1"]["display_label"] == "Eq. (1)"
    assert eq_map["1"]["crop_url"] is not None
    assert client.get(eq_map["1"]["crop_url"]).status_code == 200
    assert eq_map["2"]["crop_url"] is not None
    assert client.get(eq_map["2"]["crop_url"]).status_code == 200

    # Citations [1], [2], [12] sorted numerically and multi-line merged
    cits = payload["citations"]
    assert [c["label"] for c in cits] == ["1", "2", "12"]
    assert cits[0]["display_label"] == "[1]"
    assert "Nature Photonics" in cits[0]["text"]
    assert "45-50 (2018)" in cits[1]["text"]
    assert "High-Q photonic cavities" in cits[2]["text"]

    # Invalid crop parameters return HTTP 400; out-of-range page returns 404
    bad_queries = [
        "page=0&x0=0.1&y0=0.1&x1=0.5&y1=0.5",
        "page=1&x0=0.5&y0=0.1&x1=0.5&y1=0.5",  # x0 == x1
        "page=1&x0=0.6&y0=0.1&x1=0.2&y1=0.5",  # x0 > x1
        "page=1&x0=-0.1&y0=0.1&x1=0.5&y1=0.5",  # negative
        "page=1&x0=0.1&y0=0.1&x1=1.2&y1=0.5",  # > 1
        "page=1&x0=0.1&y0=0.1&x1=0.101&y1=0.101",  # too small
    ]
    for q in bad_queries:
        resp = client.get(f"/api/papers/{paper_id}/page-crop?{q}")
        assert resp.status_code == 400, f"Expected 400 for {q}, got {resp.status_code}: {resp.text}"

    assert (
        client.get(f"/api/papers/{paper_id}/page-crop?page=99&x0=0.1&y0=0.1&x1=0.5&y1=0.5").status_code
        == 404
    )

    # NaN rejected cleanly by render_page_crop_png
    with pytest.raises(ValueError):
        render_page_crop_png(pdf_path, 1, float("nan"), 0.1, 0.5, 0.5)

    # Oversized DPI full-page crop is clamped to MAX_CROP_DIM_PX
    big_png = render_page_crop_png(pdf_path, 1, 0.0, 0.0, 1.0, 1.0, dpi=400)
    bw, bh = _png_dimensions(big_png)
    assert max(bw, bh) <= MAX_CROP_DIM_PX


def test_sample_paper_and_synthetic_citation_edge_cases(
    isolated_env: tuple[Settings, TestClient],
) -> None:
    _, client = isolated_env

    # Load built-in sample paper and verify outline + references work seamlessly
    load_resp = client.post("/api/papers/load-sample")
    assert load_resp.status_code == 200
    paper_id = load_resp.json()["paper"]["id"]

    outline_resp = client.get(f"/api/papers/{paper_id}/outline")
    assert outline_resp.status_code == 200
    outline_items = outline_resp.json()["items"]
    assert len(outline_items) >= 3

    refs_resp = client.get(f"/api/papers/{paper_id}/references")
    assert refs_resp.status_code == 200
    refs = refs_resp.json()
    assert any(f["kind"] == "figure" and f["label"] == "1" for f in refs["figures"])
    fig1 = next(f for f in refs["figures"] if f["kind"] == "figure" and f["label"] == "1")
    assert fig1["image_url"] is not None
    assert fig1["crop_url"] is not None
    parsed = urlparse(fig1["crop_url"])
    qs = parse_qs(parsed.query)
    assert 0.0 <= float(qs["x0"][0]) < float(qs["x1"][0]) <= 1.0
    assert 0.0 <= float(qs["y0"][0]) < float(qs["y1"][0]) <= 1.0
    assert client.get(fig1["crop_url"]).status_code == 200

    # Synthetic numeric references, truncation (>500 chars), and orphan figure fallback
    long_ref = "Author Z, " + ("Very long journal entry text " * 25) + "2024."
    blocks = [
        BlockItem(
            id="f1",
            paper_id="p",
            page_num=1,
            block_index=0,
            block_type="figure",
            bbox=[50, 50, 300, 200],
            image_url="/data/figures/p/p1_fig1.png",
            source_text="Figure (Page 1)",
        ),
        BlockItem(
            id="h_ref",
            paper_id="p",
            page_num=2,
            block_index=0,
            block_type="heading",
            bbox=[50, 50, 200, 70],
            source_text="参考文献",
        ),
        BlockItem(
            id="r1",
            paper_id="p",
            page_num=2,
            block_index=1,
            block_type="text",
            bbox=[50, 80, 500, 110],
            source_text="1. Zhang Wei, Photonics Review, 2021.",
        ),
        BlockItem(
            id="r2",
            paper_id="p",
            page_num=2,
            block_index=2,
            block_type="text",
            bbox=[50, 120, 500, 180],
            source_text=f"2. {long_ref}",
        ),
    ]
    sentences = [
        SentenceItem(
            id="s1",
            paper_id="p",
            block_id="r1",
            seq_id="S001",
            page_num=2,
            source_text="1. Zhang Wei, Photonics Review, 2021.",
        )
    ]
    syn_refs = extract_paper_references(
        "p",
        None,
        blocks,
        sentences,
        {"1": PageSize(width=612, height=792), "2": PageSize(width=612, height=792)},
    )
    assert len(syn_refs.figures) == 1
    assert syn_refs.figures[0].label == "1"
    assert syn_refs.figures[0].image_url == "/data/figures/p/p1_fig1.png"
    assert [c.label for c in syn_refs.citations] == ["1", "2"]
    assert len(syn_refs.citations[1].text) <= 500
    assert syn_refs.citations[1].text.endswith("...")


def test_standalone_numbered_citations_and_three_line_table_cluster(
    isolated_env: tuple[Settings, TestClient],
    tmp_path: Path,
) -> None:
    """Regression test for Optics Express-style split '1.' lines (0.1pt baseline skew) and 3-line tables."""
    _, client = isolated_env
    pdf_path = tmp_path / "oe_style_refs.pdf"
    doc = pymupdf.open()
    try:
        p1 = doc.new_page(width=612, height=792)
        p1.insert_text((54, 60), "1. Introduction", fontsize=13, fontname="hebo")
        p1.insert_text((54, 90), "Main body text describing experimental setup.", fontsize=10, fontname="helv")

        # Three-line academic table: header rule + inner rule + bottom rule > 40pt below inner rule
        p1.insert_text((190, 140), "Table 1. Common medium roughness constants", fontsize=9.5, fontname="helv")
        p1.draw_line((150, 152), (460, 152), color=(0.2, 0.2, 0.2), width=0.8)
        p1.insert_text((160, 163), "Material   Value", fontsize=9, fontname="hebo")
        p1.draw_line((150, 168), (460, 168), color=(0.2, 0.2, 0.2), width=0.8)
        p1.insert_text((160, 182), "SiO2       0.4112", fontsize=9, fontname="helv")
        p1.insert_text((160, 196), "Al2O3      0.6956", fontsize=9, fontname="helv")
        p1.insert_text((160, 210), "Si3N4      0.6664", fontsize=9, fontname="helv")
        p1.draw_line((150, 215), (460, 215), color=(0.2, 0.2, 0.2), width=0.8)  # 47pt below y=168

        p1.insert_text((54, 270), "References", fontsize=12, fontname="hebo")
        # Split standalone number lines whose baseline is slightly LOWER (+0.2pt) than the author text
        p1.insert_text((54, 290.2), "1.", fontsize=9, fontname="helv")
        p1.insert_text((70, 290.0), "Z. Wang, Measurement 156, 107624 (2020).", fontsize=9, fontname="helv")
        p1.insert_text((54, 304.2), "2.", fontsize=9, fontname="helv")
        p1.insert_text((70, 304.0), "R. Hartley and A. Zisserman, Multiple View Geometry", fontsize=9, fontname="helv")
        p1.insert_text((70, 316.0), "(Cambridge University Press, 2004).", fontsize=9, fontname="helv")
        p1.insert_text((54, 330.2), "3.", fontsize=9, fontname="helv")
        p1.insert_text((70, 330.0), "M. Ito and A. Ishii, IEEE TPAMI 8(4), 524-532 (1986).", fontsize=9, fontname="helv")
        # Inline style continuing sequence
        p1.insert_text((54, 344.0), "4. J. Buytaert, Opt. Express 16(1), 179-193 (2008).", fontsize=9, fontname="helv")
        doc.save(str(pdf_path))
    finally:
        doc.close()

    paper_id = _upload_pdf(client, pdf_path)
    refs_resp = client.get(f"/api/papers/{paper_id}/references")
    assert refs_resp.status_code == 200
    data = refs_resp.json()

    cits = data["citations"]
    assert [c["label"] for c in cits] == ["1", "2", "3", "4"]
    assert "Z. Wang" in cits[0]["text"]
    assert "R. Hartley" in cits[1]["text"] and "2004" in cits[1]["text"]
    assert "M. Ito" in cits[2]["text"]
    assert "J. Buytaert" in cits[3]["text"]

    tab1 = next(f for f in data["figures"] if f["kind"] == "table" and f["label"] == "1")
    assert tab1["bbox"] is not None
    # Bottom rule at y=215/792 ≈ 0.2715 must be included inside crop bbox
    assert tab1["bbox"][3] >= 215.0 / 792.0
    assert tab1["bbox"][0] <= 150.0 / 612.0
    assert tab1["bbox"][2] >= 460.0 / 612.0

