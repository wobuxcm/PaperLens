"""Tests for cross-library global search (Upgrade 2) and figure drawer denoising (Upgrade 3)."""
from __future__ import annotations

import json
import uuid

from fastapi.testclient import TestClient

from app.main import app
from app.parser.references import _extract_figures_and_tables
from app.research_models import HighlightCreate
from app.schemas import BlockItem, PageSize, SentenceItem
from app.storage.db import Database
from app.storage.research import create_highlight, ensure_tables, search_library


def _seed_paper(
    db: Database,
    *,
    paper_id: str,
    title: str,
    page_count: int = 10,
    sentences: list[tuple[int, str, str, str | None]] | None = None,
    note_md: str = "",
) -> None:
    now = "2026-12-19T00:00:00Z"
    page_sizes = {str(p): {"width": 600.0, "height": 800.0} for p in range(1, page_count + 1)}
    with db.connect() as conn:
        ensure_tables(conn)
        conn.execute(
            """
            INSERT INTO papers (id, file_hash, title, filename, file_path, page_count,
                                page_sizes_json, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                paper_id,
                f"hash-{paper_id}",
                title,
                f"{paper_id}.pdf",
                f"/tmp/{paper_id}.pdf",
                page_count,
                json.dumps(page_sizes),
                now,
                now,
            ),
        )
        for idx, (page_num, seq_id, src, tr) in enumerate(sentences or []):
            block_id = f"blk-{paper_id}-{idx}"
            conn.execute(
                """
                INSERT INTO blocks (id, paper_id, page_num, block_index, block_type, bbox_json, source_text)
                VALUES (?, ?, ?, ?, 'text', '[10,10,100,40]', ?)
                """,
                (block_id, paper_id, page_num, idx, src),
            )
            conn.execute(
                """
                INSERT INTO sentences (id, paper_id, block_id, seq_id, page_num, source_text, translated_text)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (str(uuid.uuid4()), paper_id, block_id, seq_id, page_num, src, tr),
            )
        if note_md:
            conn.execute(
                "INSERT INTO notes (paper_id, content_md, updated_at) VALUES (?, ?, ?)",
                (paper_id, note_md, now),
            )


def test_global_search_empty_and_multi_term_cross_lang(tmp_path) -> None:
    db = Database(tmp_path / "test.db")
    _seed_paper(
        db,
        paper_id="p1",
        title="Achromatic Metalens Design",
        sentences=[
            (2, "S001", "The metasurface achieves high diffraction efficiency.", "超表面实现了高衍射效率。"),
            (3, "S002", "Unrelated baseline calibration paragraph.", "无关的基线校准段落。"),
        ],
        note_md=(
            "> **核心结论** (P.4)\n"
            "注意超表面色散补偿需要满足相位延迟条件。<!-- hl:hl_abc123 -->\n\n"
            "另一张卡片不含关键词。"
        ),
    )
    _seed_paper(
        db,
        paper_id="p2",
        title="Broadband Waveguide Optics",
        sentences=[
            (5, "S001", "Dispersion engineering in silicon nitride waveguides.", "氮化硅波导中的色散工程。"),
        ],
    )
    hl = create_highlight(
        db,
        "p1",
        HighlightCreate(
            page_num=6,
            color="green",
            rects=[(0.1, 0.2, 0.5, 0.25)],
            quote_text="High numerical aperture metalens array",
            note_text="高数值孔径超透镜阵列",
        ),
    )

    # Empty query
    empty = search_library(db, "   ")
    assert empty.total == 0
    assert empty.paper_count == 0
    assert empty.hits == []

    # Title hit (case-insensitive)
    r_title = search_library(db, "achromatic metalens", scope="papers")
    assert any(h.source == "title" and h.paper_id == "p1" and h.page_num == 1 for h in r_title.hits)

    # Cross-language AND match (English + Chinese in same sentence)
    r_mix = search_library(db, "metasurface 衍射效率", scope="papers")
    assert r_mix.total == 1
    hit = r_mix.hits[0]
    assert hit.paper_id == "p1"
    assert hit.page_num == 2
    assert hit.seq_id == "S001"
    assert hit.secondary != ""

    # Chinese-only match classified as translation
    r_zh = search_library(db, "色散工程", scope="papers")
    assert r_zh.total == 1
    assert r_zh.hits[0].source == "translation"
    assert r_zh.hits[0].paper_id == "p2"

    # Note card extracts P.x and <!-- hl:id --> and hides HTML comment
    r_note = search_library(db, "色散补偿", scope="notes")
    assert r_note.total == 1
    note_hit = r_note.hits[0]
    assert note_hit.source == "note"
    assert note_hit.page_num == 4
    assert note_hit.highlight_id == "hl_abc123"
    assert "<!--" not in note_hit.snippet
    assert "hl_abc123" not in note_hit.snippet

    # Highlight search
    r_hl = search_library(db, "高数值孔径", scope="highlights")
    assert r_hl.total == 1
    hl_hit = r_hl.hits[0]
    assert hl_hit.source == "highlight"
    assert hl_hit.highlight_id == hl.id
    assert hl_hit.highlight_color == "green"
    assert hl_hit.page_num == 6


def test_global_search_anti_monopoly_and_api_endpoint(tmp_path) -> None:
    db = Database(tmp_path / "test_fair.db")
    long_sents = [
        (i, f"S{i:03d}", f"Optical phase shift element {i}.", f"光学相位调制单元 {i}。")
        for i in range(1, 51)
    ]
    _seed_paper(db, paper_id="thesis", title="Long Thesis", page_count=60, sentences=long_sents)
    _seed_paper(
        db,
        paper_id="short",
        title="Short Paper",
        page_count=5,
        sentences=[(2, "S001", "Optical phase shift summary.", "光学相位总结。")],
    )

    res = search_library(db, "optical phase", scope="all", limit=10)
    assert res.total == 51
    assert res.paper_count == 2
    assert len(res.hits) == 10
    paper_ids = {h.paper_id for h in res.hits}
    assert paper_ids == {"thesis", "short"}

    # Verify HTTP route GET /api/search
    old_db = getattr(app.state, "db", None)
    app.state.db = db
    try:
        client = TestClient(app)
        resp = client.get("/api/search", params={"q": "optical phase", "scope": "papers", "limit": 6})
        assert resp.status_code == 200
        payload = resp.json()
        assert payload["total"] == 51
        assert payload["paper_count"] == 2
        assert len(payload["hits"]) == 6
    finally:
        if old_db is not None:
            app.state.db = old_db


def test_figure_drawer_denoising_filters_noise_keeps_real_figures() -> None:
    page_sizes = {str(p): PageSize(width=600.0, height=800.0) for p in range(1, 5)}

    blocks = [
        # Page 1: numbered Fig. 1 raster + caption
        BlockItem(
            id="fig1-main", paper_id="p", page_num=1, block_index=0, block_type="figure",
            bbox=[60, 120, 540, 380], source_text="", image_url="/img/fig1.png",
        ),
        BlockItem(
            id="cap1", paper_id="p", page_num=1, block_index=1, block_type="text",
            bbox=[60, 390, 540, 420], source_text="Fig. 1. Main experimental setup.",
        ),
        # Page 1: subfigure fragment right next to Fig. 1 -> should be denoised
        BlockItem(
            id="fig1-sub", paper_id="p", page_num=1, block_index=2, block_type="figure",
            bbox=[545, 200, 580, 300], source_text="", image_url="/img/sub.png",
        ),
        # Page 1: header narrow banner -> should be denoised
        BlockItem(
            id="hdr-1", paper_id="p", page_num=1, block_index=3, block_type="figure",
            bbox=[30, 15, 570, 55], source_text="", image_url="/img/hdr.png",
        ),
        # Page 1: tiny ORCID icon -> should be denoised
        BlockItem(
            id="icon-1", paper_id="p", page_num=1, block_index=4, block_type="figure",
            bbox=[100, 500, 118, 518], source_text="", image_url="/img/icon.png",
        ),
        # Pages 2, 3, 4: repeated logo at bottom-right corner across 3 pages -> should be denoised
        BlockItem(
            id="logo-2", paper_id="p", page_num=2, block_index=0, block_type="figure",
            bbox=[500, 680, 560, 740], source_text="", image_url="/img/logo.png",
        ),
        BlockItem(
            id="logo-3", paper_id="p", page_num=3, block_index=0, block_type="figure",
            bbox=[500, 680, 560, 740], source_text="", image_url="/img/logo.png",
        ),
        BlockItem(
            id="logo-4", paper_id="p", page_num=4, block_index=0, block_type="figure",
            bbox=[500, 680, 560, 740], source_text="", image_url="/img/logo.png",
        ),
        # Page 2: genuine standalone uncaptioned large figure in body -> MUST be kept!
        BlockItem(
            id="real-orphan", paper_id="p", page_num=2, block_index=1, block_type="figure",
            bbox=[90, 220, 480, 520], source_text="", image_url="/img/real.png",
        ),
    ]
    sentences: list[SentenceItem] = []

    items = _extract_figures_and_tables("p", blocks, sentences, page_sizes, doc=None)
    labels = [it.display_label for it in items]
    block_ids = {it.block_id for it in items}

    assert "Fig. 1" in labels
    assert "real-orphan" in block_ids
    assert "fig1-sub" not in block_ids
    assert "hdr-1" not in block_ids
    assert "icon-1" not in block_ids
    assert "logo-2" not in block_ids
    assert "logo-3" not in block_ids
    assert "logo-4" not in block_ids
    assert len(items) == 2
