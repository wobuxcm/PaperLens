"""Tests for Tier-1 Feature A: smart noise classification & priority-page SSE streaming translation."""

from __future__ import annotations

import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pymupdf
import pytest
from fastapi import Request
from fastapi.testclient import TestClient

from app.api import routes_translation as routes_translation_mod
from app.config import Settings, build_settings
from app.main import create_app
from app.parser.noise import NoiseClassification, classify_paper_noise
from app.schemas import (
    ApiConfig,
    BlockItem,
    CitationRefItem,
    GlossaryTerm,
    PageSize,
    SentenceItem,
)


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


def _parse_sse_events(raw_text: str) -> list[dict[str, Any]]:
    events: list[dict[str, Any]] = []
    for chunk in raw_text.split("\n\n"):
        for line in chunk.splitlines():
            if line.startswith("data: "):
                events.append(json.loads(line[6:]))
    return events


def _create_three_page_optics_pdf(path: Path) -> Path:
    """Create a 3-page Optics Express-like PDF with repeating headers, DOI footer, body, and References."""
    doc = pymupdf.open()
    try:
        # Page 1: repeating top header + title + abstract + body mentioning "references" + bottom DOI footer
        p1 = doc.new_page(width=612, height=792)
        p1.insert_text(
            (110, 40),
            "Research Article Vol. 34, No. 10 / 18 May 2026 / Optics Express 18498",
            fontsize=8,
        )
        p1.insert_text(
            (72, 130),
            "Multi-wavelength polarization structured light for 3D reconstruction",
            fontsize=15,
        )
        p1.insert_text(
            (72, 210),
            "Abstract: Polarization structured light enables accurate surface reconstruction.",
            fontsize=11,
        )
        p1.insert_text(
            (72, 280),
            "Prior references demonstrate that spectral multiplexing suppresses cross-talk.",
            fontsize=11,
        )
        p1.insert_text(
            (72, 742),
            "#596392 https://doi.org/10.1364/OE.596392 Journal (c) 2026 Received 25 Feb 2026; revised 29 Apr 2026; accepted 29 Apr 2026; published 11 May 2026",
            fontsize=7.5,
        )

        # Page 2: repeating top header + section + body
        p2 = doc.new_page(width=612, height=792)
        p2.insert_text(
            (110, 40),
            "Research Article Vol. 34, No. 10 / 18 May 2026 / Optics Express 18499",
            fontsize=8,
        )
        p2.insert_text((72, 130), "2. Principles", fontsize=13)
        p2.insert_text(
            (72, 200),
            "The degree of linear polarization separates specular reflections cleanly.",
            fontsize=11,
        )
        p2.insert_text(
            (72, 260),
            "Calibration uses a precision Mueller matrix imaging polarimeter.",
            fontsize=11,
        )

        # Page 3: repeating top header + results body + References heading + citations
        p3 = doc.new_page(width=612, height=792)
        p3.insert_text(
            (110, 40),
            "Research Article Vol. 34, No. 10 / 18 May 2026 / Optics Express 18500",
            fontsize=8,
        )
        p3.insert_text((72, 130), "3. Results", fontsize=13)
        p3.insert_text(
            (72, 200),
            "Measured reconstruction error stays below fifty micrometers across targets.",
            fontsize=11,
        )
        p3.insert_text((72, 340), "References", fontsize=13)
        p3.insert_text(
            (72, 390),
            "[1] Z. Wang, Review of three-dimensional measurement, Measurement 156, 107624 (2020).",
            fontsize=10,
        )
        p3.insert_text(
            (72, 430),
            "[2] R. Huang, Polarization structured light reconstruction, Opt. Express 30, 1234 (2022).",
            fontsize=10,
        )

        doc.save(str(path))
    finally:
        doc.close()
    return path


def _upload_pdf(client: TestClient, pdf_path: Path) -> str:
    with pdf_path.open("rb") as fh:
        res = client.post(
            "/api/papers/upload",
            files={"file": (pdf_path.name, fh, "application/pdf")},
        )
    assert res.status_code == 200, res.text
    return str(res.json()["paper"]["id"])


def test_citation_ref_item_schema_backward_compatible() -> None:
    legacy = CitationRefItem(
        id="ref-1",
        label="1",
        display_label="[1]",
        text="[1] A. Smith, Opt. Express 34, 18498 (2026).",
        page_num=5,
    )
    assert legacy.authors is None
    assert legacy.title is None
    assert legacy.venue is None
    assert legacy.year is None
    assert legacy.doi is None
    assert legacy.arxiv_id is None
    assert legacy.matched_paper_id is None
    assert legacy.matched_paper_title is None

    enriched = CitationRefItem(
        id="ref-2",
        label="2",
        display_label="[2]",
        text='[2] W. Wang, "Polarization 3D," Opt. Express 34(10), 18498 (2026).',
        page_num=6,
        block_id="blk-ref-2",
        authors="W. Wang",
        title="Polarization 3D",
        venue="Opt. Express 34(10)",
        year="2026",
        doi="10.1364/OE.596392",
        arxiv_id="2601.12345",
        matched_paper_id="paper-abc",
        matched_paper_title="Polarization 3D",
    )
    assert enriched.doi == "10.1364/OE.596392"
    assert enriched.matched_paper_id == "paper-abc"


def test_classify_paper_noise_headers_doi_references_and_safety_guards() -> None:
    page_sizes = {str(p): PageSize(width=612.0, height=792.0) for p in range(1, 5)}

    def blk(
        bid: str,
        page: int,
        idx: int,
        btype: str,
        bbox: list[float],
        text: str,
    ) -> BlockItem:
        return BlockItem(
            id=bid,
            paper_id="p1",
            page_num=page,
            block_index=idx,
            block_type=btype,  # type: ignore[arg-type]
            bbox=bbox,
            source_text=text,
        )

    def sent(seq_id: str, bid: str, page: int, text: str) -> SentenceItem:
        return SentenceItem(
            id=f"id-{seq_id}",
            paper_id="p1",
            block_id=bid,
            seq_id=seq_id,
            page_num=page,
            source_text=text,
        )

    blocks = [
        # Page 1: header, title, authors, abstract, body mentioning "references", figure caption near bottom, DOI/copyright footer
        blk("b-h1", 1, 0, "text", [120, 32, 490, 44], "Research Article Vol. 34, No. 10 / 18 May 2026 / Optics Express 18498"),
        blk("b-title", 1, 1, "heading", [72, 95, 540, 145], "Target enhanced 3D reconstruction based on polarization light"),
        blk("b-authors", 1, 2, "heading", [72, 155, 500, 175], "WEIRAN WANG, YANGWAN ZHONG, AND FENG WANG"),
        blk("b-abs", 1, 3, "text", [72, 200, 540, 320], "Abstract: Line-structured light 3D reconstruction achieves high accuracy."),
        blk("b-prose-ref", 1, 4, "text", [72, 340, 540, 410], "Previous references reported limitations under strong ambient light."),
        blk("b-prose-doi", 1, 5, "text", [72, 430, 540, 470], "Our benchmark dataset is hosted at https://doi.org/10.5281/zenodo.12345 for reproducibility."),
        blk("b-copy", 1, 6, "text", [72, 500, 540, 520], "© 2026 Optica Publishing Group under the terms of the Optica Open Access Publishing Agreement"),
        blk("b-doi", 1, 7, "text", [110, 718, 500, 740], "#596392 https://doi.org/10.1364/OE.596392 Journal © 2026 Received 25 Feb 2026; revised 29 Apr 2026; accepted 29 Apr 2026; published 11 May 2026"),
        # Page 2: header, section heading, body, figure caption at bottom edge, bare page number
        blk("b-h2", 2, 0, "text", [120, 32, 490, 44], "Research Article Vol. 34, No. 10 / 18 May 2026 / Optics Express 18499"),
        blk("b-sec2", 2, 1, "heading", [72, 96, 260, 112], "2. Experimental Setup"),
        blk("b-body2", 2, 2, "text", [72, 130, 540, 260], "The polarized camera captures four linear polarization channels simultaneously."),
        blk("b-figcap", 2, 3, "text", [72, 712, 540, 742], "Fig. 1. Schematic diagram of the multi-wavelength optical system."),
        blk("b-pnum2", 2, 4, "text", [295, 752, 315, 766], "2"),
        # Page 3: header, References heading, numbered entries
        blk("b-h3", 3, 0, "text", [120, 32, 490, 44], "Research Article Vol. 34, No. 10 / 18 May 2026 / Optics Express 18500"),
        blk("b-ref-hd", 3, 1, "heading", [72, 140, 180, 156], "References"),
        blk("b-ref-1", 3, 2, "text", [72, 170, 540, 240], "1. Z. Wang, Review of 3D shape measurement, Measurement 156, 107624 (2020), https://doi.org/10.1016/j.measurement.2020.107624."),
        blk("b-ref-2", 3, 3, "text", [72, 250, 540, 320], "2. R. Huang et al., Polarization structured light, Opt. Express 30, 1234 (2022)."),
        # Page 4: header + post-reference Appendix heading + appendix body (must NOT be classified as reference!)
        blk("b-h4", 4, 0, "text", [120, 32, 490, 44], "Research Article Vol. 34, No. 10 / 18 May 2026 / Optics Express 18501"),
        blk("b-app-hd", 4, 1, "heading", [72, 120, 240, 138], "Appendix A"),
        blk("b-app-body", 4, 2, "text", [72, 150, 540, 240], "This appendix derives the closed-form Mueller matrix calibration equations."),
    ]

    sentences = [
        sent("S001", "b-h1", 1, blocks[0].source_text),
        sent("S002", "b-abs", 1, blocks[3].source_text),
        sent("S003", "b-prose-ref", 1, blocks[4].source_text),
        sent("S004", "b-prose-doi", 1, blocks[5].source_text),
        sent("S005", "b-copy", 1, blocks[6].source_text),
        sent("S006", "b-doi", 1, blocks[7].source_text),
        sent("S007", "b-h2", 2, blocks[8].source_text),
        sent("S008", "b-body2", 2, blocks[10].source_text),
        sent("S009", "b-figcap", 2, blocks[11].source_text),
        sent("S010", "b-pnum2", 2, blocks[12].source_text),
        sent("S011", "b-h3", 3, blocks[13].source_text),
        sent("S012", "b-ref-1", 3, blocks[15].source_text),
        sent("S013", "b-ref-2", 3, blocks[16].source_text),
        sent("S014", "b-h4", 4, blocks[17].source_text),
        sent("S015", "b-app-body", 4, blocks[19].source_text),
    ]

    result = classify_paper_noise(blocks, sentences, page_sizes)
    assert isinstance(result, NoiseClassification)

    # All repeating headers, copyright, DOI/Received metadata, and bare page number detected
    assert result.header_footer_seq_ids == ["S001", "S005", "S006", "S007", "S010", "S011", "S014"]
    # References entries detected (including DOI-bearing citation in References), stopping before Appendix A
    assert result.reference_seq_ids == ["S012", "S013"]
    assert "b-ref-hd" in result.reference_block_ids

    # Strict disjointness & union property
    assert set(result.header_footer_seq_ids).isdisjoint(set(result.reference_seq_ids))
    assert result.all_noise_seq_ids == set(result.header_footer_seq_ids) | set(result.reference_seq_ids)

    # Safety guards: title, authors, abstract, section headings, prose mentioning "references"/DOI,
    # bottom figure caption, and post-reference Appendix MUST NEVER be flagged as noise.
    protected_blocks = {
        "b-title",
        "b-authors",
        "b-abs",
        "b-prose-ref",
        "b-prose-doi",
        "b-sec2",
        "b-body2",
        "b-figcap",
        "b-app-hd",
        "b-app-body",
    }
    assert protected_blocks.isdisjoint(result.header_footer_block_ids)
    assert protected_blocks.isdisjoint(result.reference_block_ids)
    protected_seqs = {"S002", "S003", "S004", "S008", "S009", "S015"}
    assert protected_seqs.isdisjoint(result.all_noise_seq_ids)


def test_paper_detail_returns_noise_seq_ids(
    isolated_client: tuple[Settings, TestClient],
    tmp_path: Path,
) -> None:
    _, client = isolated_client
    pdf_path = _create_three_page_optics_pdf(tmp_path / "oe_sample.pdf")
    paper_id = _upload_pdf(client, pdf_path)

    res = client.get(f"/api/papers/{paper_id}")
    assert res.status_code == 200, res.text
    detail = res.json()

    hf_ids = set(detail["header_footer_seq_ids"])
    ref_ids = set(detail["reference_seq_ids"])
    assert hf_ids, "Expected repeating Optics Express headers and DOI footer to be classified"
    assert ref_ids, "Expected References entries to be classified"
    assert hf_ids.isdisjoint(ref_ids)

    by_seq = {s["seq_id"]: s["source_text"] for s in detail["sentences"]}

    # Verify repeating headers on all 3 pages and DOI footer are in header_footer_seq_ids
    for seq_id, text in by_seq.items():
        if "Optics Express 1849" in text or "Optics Express 1850" in text or "doi.org/10.1364/OE.596392" in text:
            assert seq_id in hf_ids, f"Expected {seq_id} ({text}) in header_footer_seq_ids"
        if "Measurement 156" in text or "Opt. Express 30" in text:
            assert seq_id in ref_ids, f"Expected {seq_id} ({text}) in reference_seq_ids"
        if (
            "Abstract:" in text
            or "Prior references demonstrate" in text
            or "degree of linear polarization" in text
            or "Measured reconstruction error" in text
        ):
            assert seq_id not in hf_ids and seq_id not in ref_ids, (
                f"Body sentence {seq_id} ({text}) must NOT be classified as noise"
            )


def test_translate_api_stream_priority_order_skip_noise_and_db_persistence(
    isolated_client: tuple[Settings, TestClient],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, client = isolated_client
    pdf_path = _create_three_page_optics_pdf(tmp_path / "oe_stream.pdf")
    paper_id = _upload_pdf(client, pdf_path)

    detail = client.get(f"/api/papers/{paper_id}").json()
    noise_ids = set(detail["header_footer_seq_ids"]) | set(detail["reference_seq_ids"])
    expected_body_ids = {s["seq_id"] for s in detail["sentences"] if s["seq_id"] not in noise_ids}
    assert noise_ids and expected_body_ids

    call_page_order: list[int] = []
    db_persisted_counts_before_call: list[int] = []

    async def fake_translate(
        targets: list[SentenceItem],
        glossary: list[GlossaryTerm],
        api_config: ApiConfig,
        *,
        on_batch_done: Any = None,
    ) -> tuple[dict[str, str], list[str]]:
        assert targets, "Stream should not call translate for empty page"
        page_nums = {s.page_num for s in targets}
        assert len(page_nums) == 1
        pnum = next(iter(page_nums))
        call_page_order.append(pnum)

        # Verify previous page's translations were already persisted to SQLite before this page starts
        already_translated = sum(
            1
            for s in client.app.state.db.list_sentences(paper_id)  # type: ignore[union-attr]
            if s.translated_text
        )
        db_persisted_counts_before_call.append(already_translated)

        mapped = {s.seq_id: f"第{pnum}页译文-{s.seq_id}" for s in targets}
        if on_batch_done is not None:
            on_batch_done(mapped)
        return mapped, []

    monkeypatch.setattr(routes_translation_mod, "translate_sentences_via_api", fake_translate)

    res = client.post(
        f"/api/papers/{paper_id}/translate-api/stream",
        json={
            "use_server_default": False,
            "base_url": "https://example.invalid/v1",
            "api_key": "test-stream-key",
            "model": "test-model",
            "only_missing": True,
            "skip_noise": True,
            "priority_page": 2,
        },
    )
    assert res.status_code == 200, res.text
    assert res.headers["content-type"].startswith("text/event-stream")
    assert "no-cache" in res.headers.get("cache-control", "").lower()
    assert res.headers.get("x-accel-buffering") == "no"

    events = _parse_sse_events(res.text)
    assert len(events) == 5  # start + 3 page batches + done

    start_ev = events[0]
    assert start_ev["event"] == "start"
    assert start_ev["ordered_pages"] == [2, 3, 1]
    assert start_ev["skipped_noise"] == len(noise_ids)
    assert start_ev["total_targets"] == len(expected_body_ids)

    batch_evs = events[1:4]
    assert [ev["event"] for ev in batch_evs] == ["batch", "batch", "batch"]
    assert [ev["page_num"] for ev in batch_evs] == [2, 3, 1]
    assert call_page_order == [2, 3, 1]

    # DB persistence happened incrementally after each page before the next page started
    assert db_persisted_counts_before_call[0] == 0
    assert db_persisted_counts_before_call[1] > 0
    assert db_persisted_counts_before_call[2] > db_persisted_counts_before_call[1]

    # Progress increments monotonically to total_targets
    completed_seq = [ev["completed_targets"] for ev in batch_evs]
    assert completed_seq[0] < completed_seq[1] < completed_seq[2] == len(expected_body_ids)
    streamed_ids: set[str] = set()
    for ev in batch_evs:
        assert ev["total_targets"] == len(expected_body_ids)
        assert ev["failed_seq_ids"] == []
        assert ev["updated_count"] == len(ev["translations"])
        streamed_ids.update(ev["translations"].keys())
    assert streamed_ids == expected_body_ids
    assert streamed_ids.isdisjoint(noise_ids)

    done_ev = events[-1]
    assert done_ev["event"] == "done"
    assert done_ev["updated_count"] == len(expected_body_ids)
    assert done_ev["total_sentences"] == len(detail["sentences"])
    assert done_ev["skipped_noise"] == len(noise_ids)
    assert done_ev["failed_seq_ids"] == []

    # Verify DB final state: all body sentences translated, all noise sentences untouched
    after = client.get(f"/api/papers/{paper_id}").json()
    for sent in after["sentences"]:
        if sent["seq_id"] in noise_ids:
            assert not sent["translated_text"], f"Noise sentence {sent['seq_id']} should be skipped"
        else:
            assert sent["translated_text"] == f"第{sent['page_num']}页译文-{sent['seq_id']}"


def test_translate_api_stream_stops_on_client_disconnect(
    isolated_client: tuple[Settings, TestClient],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, client = isolated_client
    pdf_path = _create_three_page_optics_pdf(tmp_path / "oe_disconnect.pdf")
    paper_id = _upload_pdf(client, pdf_path)

    called_pages: list[int] = []
    disconnect_checks = 0

    async def fake_is_disconnected(self: Request) -> bool:
        nonlocal disconnect_checks
        disconnect_checks += 1
        # Allow first page (check #1), simulate user clicking Pause before second page (check #2)
        return disconnect_checks >= 2

    async def fake_translate(
        targets: list[SentenceItem],
        glossary: list[GlossaryTerm],
        api_config: ApiConfig,
        *,
        on_batch_done: Any = None,
    ) -> tuple[dict[str, str], list[str]]:
        pnum = targets[0].page_num
        called_pages.append(pnum)
        mapped = {s.seq_id: f"已保存-{s.seq_id}" for s in targets}
        if on_batch_done is not None:
            on_batch_done(mapped)
        return mapped, []

    monkeypatch.setattr(Request, "is_disconnected", fake_is_disconnected)
    monkeypatch.setattr(routes_translation_mod, "translate_sentences_via_api", fake_translate)

    res = client.post(
        f"/api/papers/{paper_id}/translate-api/stream",
        json={
            "use_server_default": False,
            "base_url": "https://example.invalid/v1",
            "api_key": "test-disconnect-key",
            "model": "test-model",
            "only_missing": True,
            "skip_noise": True,
            "priority_page": 2,
        },
    )
    assert res.status_code == 200
    events = _parse_sse_events(res.text)
    assert [ev["event"] for ev in events] == ["start", "batch"]
    assert events[1]["page_num"] == 2
    assert called_pages == [2]

    # Page 2 saved cleanly in DB; Pages 1 and 3 were never translated
    after = client.get(f"/api/papers/{paper_id}").json()
    noise_ids = set(after["header_footer_seq_ids"]) | set(after["reference_seq_ids"])
    p2_body = [s for s in after["sentences"] if s["page_num"] == 2 and s["seq_id"] not in noise_ids]
    p1_p3_body = [s for s in after["sentences"] if s["page_num"] in (1, 3) and s["seq_id"] not in noise_ids]
    assert p2_body and all(s["translated_text"] for s in p2_body)
    assert p1_p3_body and all(not s["translated_text"] for s in p1_p3_body)


def test_translate_api_stream_validation_and_error_event_never_leaks_key(
    isolated_client: tuple[Settings, TestClient],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, client = isolated_client

    # 404 before streaming for unknown paper
    missing_res = client.post(
        "/api/papers/nonexistent-paper/translate-api/stream",
        json={"use_server_default": False, "api_key": "k", "base_url": "https://example.invalid/v1", "model": "m"},
    )
    assert missing_res.status_code == 404

    pdf_path = _create_three_page_optics_pdf(tmp_path / "oe_err.pdf")
    paper_id = _upload_pdf(client, pdf_path)

    # 400 before streaming when API key is missing/unconfigured
    unconfigured_res = client.post(
        f"/api/papers/{paper_id}/translate-api/stream",
        json={"use_server_default": True},
    )
    assert unconfigured_res.status_code == 400

    secret_key = "custom-super-secret-api-key-XYZ999"
    bearer_secret = "sk-leakedBearerSecret123456"

    async def failing_translate(
        targets: list[SentenceItem],
        glossary: list[GlossaryTerm],
        api_config: ApiConfig,
        *,
        on_batch_done: Any = None,
    ) -> tuple[dict[str, str], list[str]]:
        raise RuntimeError(
            f"Upstream failure for {secret_key} Authorization: Bearer {bearer_secret}"
        )

    monkeypatch.setattr(routes_translation_mod, "translate_sentences_via_api", failing_translate)

    err_res = client.post(
        f"/api/papers/{paper_id}/translate-api/stream",
        json={
            "use_server_default": False,
            "base_url": "https://example.invalid/v1",
            "api_key": secret_key,
            "model": "test-model",
            "skip_noise": True,
            "priority_page": 1,
        },
    )
    assert err_res.status_code == 200
    assert secret_key not in err_res.text
    assert bearer_secret not in err_res.text

    events = _parse_sse_events(err_res.text)
    assert [ev["event"] for ev in events] == ["start", "error"]
    assert "***" in events[1]["detail"]
    assert secret_key not in events[1]["detail"]
    assert bearer_secret not in events[1]["detail"]


def test_translate_api_non_stream_supports_skip_noise_and_priority_page(
    isolated_client: tuple[Settings, TestClient],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, client = isolated_client
    pdf_path = _create_three_page_optics_pdf(tmp_path / "oe_nonstream.pdf")
    paper_id = _upload_pdf(client, pdf_path)

    detail = client.get(f"/api/papers/{paper_id}").json()
    noise_ids = set(detail["header_footer_seq_ids"]) | set(detail["reference_seq_ids"])

    captured_pages: list[int] = []
    captured_seq_ids: list[str] = []

    async def fake_translate(
        targets: list[SentenceItem],
        glossary: list[GlossaryTerm],
        api_config: ApiConfig,
        *,
        on_batch_done: Any = None,
    ) -> tuple[dict[str, str], list[str]]:
        captured_pages.extend(s.page_num for s in targets)
        captured_seq_ids.extend(s.seq_id for s in targets)
        mapped = {s.seq_id: f"译-{s.seq_id}" for s in targets}
        if on_batch_done is not None:
            on_batch_done(mapped)
        return mapped, []

    monkeypatch.setattr(routes_translation_mod, "translate_sentences_via_api", fake_translate)

    res = client.post(
        f"/api/papers/{paper_id}/translate-api",
        json={
            "use_server_default": False,
            "base_url": "https://example.invalid/v1",
            "api_key": "test-key",
            "model": "test-model",
            "only_missing": True,
            "skip_noise": True,
            "priority_page": 2,
        },
    )
    assert res.status_code == 200, res.text
    assert set(captured_seq_ids).isdisjoint(noise_ids)

    # Distinct page sequence in order of appearance must be 2 -> 3 -> 1
    distinct_order = list(dict.fromkeys(captured_pages))
    assert distinct_order == [2, 3, 1]
