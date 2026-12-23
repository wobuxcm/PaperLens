"""Regression tests for PaperLens R1 tokenization/cache, R2 alignment coverage/backfill, and R3 cache versioning."""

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
    _expand_raw_pymupdf_words,
    _lookup_with_cache,
    build_aligned_word_items,
    extract_page_words,
    extract_raw_page_tokens,
    find_uncovered_body_words,
)
from app.main import create_app
from app.schemas import ApiConfig, GlossaryTerm, PdfWordItem
from app.storage.db import DOMAIN_ABBR_SKIP_CLEANUP, PAGE_ALIGNMENT_VERSION, Database
from app.translator.api_client import align_page_words_via_api


MOCK_SECRET_KEY = "sk-ws-mocktokenvalue00007777"


def _make_unicode_pdf(path: Path, lines: list[tuple[float, str]], *, title: str = "") -> Path:
    """Create a 1-page PDF using a Unicode TrueType font when available so symbols survive extraction."""
    path.parent.mkdir(parents=True, exist_ok=True)
    doc = pymupdf.open()
    page = doc.new_page(width=612, height=792)
    font_path = Path("C:/Windows/Fonts/arial.ttf")
    if font_path.exists():
        page.insert_font(fontname="utf_body", fontfile=str(font_path))
        fontname = "utf_body"
    else:
        fontname = "helv"
    if title:
        page.insert_textbox(pymupdf.Rect(50, 22, 560, 48), title, fontsize=11, fontname=fontname)
    for y_top, text in lines:
        page.insert_textbox(
            pymupdf.Rect(50, y_top, 560, y_top + 40),
            text,
            fontsize=10,
            fontname=fontname,
        )
    doc.save(str(path))
    doc.close()
    return path


@pytest.fixture()
def isolated_env(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[Settings, TestClient]:
    """Isolated FastAPI TestClient with temp DB, exchange dir, and mock server LLM config."""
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
    (dist_dir / "index.html").write_text("<html><body>PaperLens SPA</body></html>", encoding="utf-8")

    mock_creds = tmp_path / "mock_credentials.yaml"
    mock_creds.write_text(
        f"version: 1\nrefs:\n  DASHSCOPE_API_KEY: {MOCK_SECRET_KEY}\n",
        encoding="utf-8",
    )
    mock_env = tmp_path / "mock_backend.env"
    mock_env.write_text(
        "PAPERLENS_LLM_PROVIDER=阿里云百炼 (DashScope)\n"
        "PAPERLENS_LLM_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1\n"
        "PAPERLENS_LLM_MODEL=qwen3.8-flash\n"
        "PAPERLENS_LLM_AVAILABLE_MODELS=qwen3.8-flash,qwen-plus\n"
        f"PAPERLENS_LLM_KEY_FILE={mock_creds}\n"
        "PAPERLENS_LLM_KEY_REF=DASHSCOPE_API_KEY\n",
        encoding="utf-8",
    )

    settings = build_settings(
        project_root=tmp_path,
        data_dir=tmp_path / "data",
        exchange_dir=tmp_path / "workspace_exchange",
        db_path=tmp_path / "data" / "paper_lens.db",
        frontend_dist_dir=dist_dir,
        zotero_dir=tmp_path / "empty_zotero",
        env_file=mock_env,
        host="127.0.0.1",
        port=8765,
    )
    app = create_app(settings=settings, enable_watcher=False)
    with TestClient(app) as client:
        yield settings, client


# ---------------------------------------------------------------------------
# R1: Glued Parentheses, Numeric/Degree Boundaries, Preserved Abbrs & Articles
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("raw_token", "expected_pieces"),
    [
        ("roughness(The", ["roughness", "The"]),
        ("laser(the", ["laser", "the"]),
        ("method(preserved", ["method", "preserved"]),
        ("multi-wavelength(Multi-WL)", ["multi-wavelength", "Multi-WL"]),
        ("method,(the)", ["method", "the"]),
        ("word),(next", ["word", "next"]),
    ],
)
def test_r1_glued_parentheses_and_consecutive_separators(
    raw_token: str,
    expected_pieces: list[str],
) -> None:
    parsed = _expand_raw_pymupdf_words(
        [(100.0, 200.0, 260.0, 212.0, raw_token, 1, 0, 0)],
        origin_x=0.0,
        origin_y=0.0,
    )
    pieces = [str(item["raw"]) for item in parsed]
    assert pieces == expected_pieces

    # Verify proportional non-overlapping horizontal boxes
    for prev_item, next_item in zip(parsed, parsed[1:]):
        assert float(prev_item["x0"]) < float(prev_item["x1"]) < float(next_item["x0"]) < float(next_item["x1"])

    # Verify inner parenthesized piece carries in_parens=True when wrapped in (...)
    if f"({expected_pieces[-1]})" in raw_token:
        assert parsed[-1]["in_parens"] is True


@pytest.mark.parametrize(
    ("raw_token", "expected_words"),
    [
        # Target numeric / degree / reference glued cases -> MUST split & yield prose word
        ("0.3\u2013the", ["the"]),
        ("(6).By", ["By"]),
        ("[6].By", ["By"]),
        ("12\u25e6at", ["at"]),
        ("20\u25e6of", ["of"]),
        ("0\u25e6and", ["and"]),
        ("0\u25e6to", ["to"]),
        ("15\u25e6for", ["for"]),
        ("0\u25e6,and", ["and"]),
        ("(12\u25e6)at", ["at"]),
        # Pure formulas / decimals / references -> MUST stay skipped / unsplit
        ("m00", []),
        ("SiO2", []),
        ("1(b)", []),
        ("1(a)).", []),
        ("6(b))", []),
        ("400\u2013760", []),
        ("2.8mm", []),
        ("3.14", []),
        ("Eq.(5)", []),
        ("0\u25e6:", []),
    ],
)
def test_r1_numeric_degree_ref_boundaries_and_formula_preservation(
    tmp_path: Path,
    raw_token: str,
    expected_words: list[str],
) -> None:
    pdf_path = _make_unicode_pdf(
        tmp_path / "boundary.pdf",
        [(120.0, f"Optical {raw_token} measurement")],
    )
    _, _, tokens = extract_raw_page_tokens(pdf_path, 1)
    middle = [t.text for t in tokens if t.text not in ("Optical", "measurement")]
    assert middle == expected_words


def test_r1_leading_dot_preserved_abbrs_and_line_end_articles(tmp_path: Path) -> None:
    pdf_path = _make_unicode_pdf(
        tmp_path / "abbr_and_articles.pdf",
        [
            (110.0, ".Consequently, this optical method (e.g., polarization) works, i.e., reliably."),
            (140.0, "Fig. 6. (a) DoLP map versus the monochromatic nature of a pattern."),
            (170.0, "When 0.05<\u03c3/\u03bb<0.3, the"),
        ],
    )

    _, _, raw_tokens = extract_raw_page_tokens(pdf_path, 1)
    token_texts = [t.text for t in raw_tokens]

    # Leading dot stripped cleanly; e.g. / i.e. preserved intact; "e.g" never emitted
    assert "Consequently" in token_texts
    assert "e.g." in token_texts
    assert "i.e." in token_texts
    assert "e.g" not in token_texts
    assert "i.e" not in token_texts

    # Subfigure label "(a)" is NOT misclassified as prose article "a", while prose "a" before "pattern" is kept
    a_tokens = [t for t in raw_tokens if t.text.lower() == "a"]
    assert len(a_tokens) == 1
    assert not a_tokens[0].in_parens

    # Line-end isolated "the" after skipped formula token is kept in raw_tokens
    line3_tokens = [t for t in raw_tokens if t.text.lower() == "the" and t.y0 > 0.20]
    assert len(line3_tokens) == 1

    # Offline mode translates .Consequently, e.g., i.e., and DoLP
    _, _, offline_words, _ = extract_page_words(pdf_path, 1, [], {})
    off_by_lower = {w.text.lower(): w for w in offline_words}
    assert off_by_lower["consequently"].zh
    assert off_by_lower["e.g."].zh == "例如"
    assert off_by_lower["i.e."].zh == "即"
    assert off_by_lower["dolp"].zh == "线偏振度"

    # AI-aligned mode: adjacent articles absorbed ("the monochromatic nature", "a pattern"),
    # while isolated line-end "the" maps cleanly via Step 5b ("该")
    mono_idx = next(t.idx for t in raw_tokens if t.text == "monochromatic")
    nature_idx = next(t.idx for t in raw_tokens if t.text == "nature")
    when_idx = next(t.idx for t in raw_tokens if t.text == "When")
    aligned = build_aligned_word_items(
        page_num=1,
        tokens=raw_tokens,
        raw_spans=[
            (mono_idx, nature_idx, "单色特性"),
            (when_idx, when_idx, "当"),
        ],
        glossary=[],
    )
    aligned_by_lower = {w.text.lower(): w for w in aligned}
    assert "the monochromatic nature" in aligned_by_lower
    assert "a pattern" in aligned_by_lower
    assert aligned_by_lower["e.g."].zh == "例如"
    assert aligned_by_lower["i.e."].zh == "即"
    # Isolated line-end "the" on line 3 gets Step 5b backstop "该"
    isolated_the = [w for w in aligned if w.text.lower() == "the" and w.y0 > 0.20]
    assert len(isolated_the) == 1
    assert isolated_the[0].zh == "该"


# ---------------------------------------------------------------------------
# R1: word_cache 'skip' Cleanup, Context Abbreviations & Body Block Recovery
# ---------------------------------------------------------------------------


def test_r1_word_cache_skip_cleanup_and_lookup_fallback(tmp_path: Path) -> None:
    db_path = tmp_path / "legacy_skip.db"
    conn = sqlite3.connect(str(db_path))
    conn.executescript(
        """
        CREATE TABLE word_cache (
            lemma TEXT PRIMARY KEY COLLATE NOCASE,
            zh TEXT NOT NULL,
            source TEXT NOT NULL DEFAULT 'api',
            updated_at TEXT NOT NULL
        );
        """
    )
    for abbr in DOMAIN_ABBR_SKIP_CLEANUP:
        conn.execute(
            "INSERT INTO word_cache (lemma, zh, source, updated_at) VALUES (?, '', 'skip', '2026-12-19T06:00:00Z')",
            (abbr,),
        )
    # Non-abbr author/city skip entry should remain untouched
    conn.execute(
        "INSERT INTO word_cache (lemma, zh, source, updated_at) VALUES ('jiangxi', '', 'skip', '2026-12-19T06:00:00Z')"
    )
    conn.commit()
    conn.close()

    db = Database(db_path, data_dir=tmp_path)
    wc = db.get_word_cache()
    for abbr in DOMAIN_ABBR_SKIP_CLEANUP:
        assert abbr not in wc, f"Stale skip entry for {abbr!r} should be purged on init_schema"
    assert wc["jiangxi"] == ("", "skip")

    # Even if word_cache in memory still has source='skip' for 'dolp', _lookup_with_cache
    # must NEVER block OFFLINE_LEXICON fallback; unknown words with skip still return skip.
    stale_cache = {"dolp": ("", "skip"), "tof": ("", "skip"), "aop": ("", "skip"), "jiangxi": ("", "skip")}
    assert _lookup_with_cache("DoLP", {}, stale_cache, set())[1] == "线偏振度"
    assert _lookup_with_cache("ToF", {}, stale_cache, set())[1] == "飞行时间"
    assert _lookup_with_cache("AoP", {}, stale_cache, set())[1] == "偏振角"
    assert _lookup_with_cache("jiangxi", {}, stale_cache, set())[2] == "skip"


def test_r1_context_defined_abbreviations_offline_and_aligned(tmp_path: Path) -> None:
    pdf_path = _make_unicode_pdf(
        tmp_path / "context_abbrs.pdf",
        [
            (110.0, "time of flight (ToF) and degree of linear polarization (DoLP) imaging."),
            (140.0, "high dynamic range (HDR), polarization structured light (PSL), and angle of polarization (AoP)."),
            (170.0, "rigorous coupled-wave analysis (RCWA) with perfectly matched layer (PML)."),
            (200.0, "an iris diaphragm (ID) and a cylindrical lens (CL) focus the beam."),
        ],
    )

    _, _, raw_tokens = extract_raw_page_tokens(pdf_path, 1)
    by_upper = {t.text: t for t in raw_tokens if t.text.isupper() or t.text in ("ToF", "DoLP", "AoP")}
    for abbr in ("ToF", "DoLP", "HDR", "PSL", "AoP", "RCWA", "PML", "ID", "CL"):
        assert abbr in by_upper and by_upper[abbr].in_parens is True

    # 1. Offline mode resolves abbreviations whose definitions are in lexicon/glossary (and CL via cylindrical+lens)
    wc_before: dict[str, tuple[str, str]] = {}
    _, _, offline_words, _ = extract_page_words(pdf_path, 1, [], wc_before)
    off_map = {w.text: w.zh for w in offline_words}
    for abbr in ("ToF", "DoLP", "HDR", "PSL", "AoP", "RCWA", "PML", "CL"):
        assert off_map.get(abbr), f"Offline mode failed to resolve context abbreviation {abbr}"
    assert wc_before == {}  # must not pollute word_cache

    # When component words ("iris", "diaphragm") are in word_cache, offline mode resolves (ID) too
    wc_with_components: dict[str, tuple[str, str]] = {
        "iris": ("虹膜", "api"),
        "diaphragm": ("光阑", "api"),
    }
    _, _, offline_with_cache, _ = extract_page_words(pdf_path, 1, [], wc_with_components)
    assert {w.text: w.zh for w in offline_with_cache}.get("ID")
    assert "id" not in wc_with_components  # must not pollute word_cache with "id"

    # 2. AI-aligned mode resolves context-defined abbreviations using aligned phrases too
    id_phrase_start = next(t.idx for t in raw_tokens if t.text == "iris")
    id_phrase_end = next(t.idx for t in raw_tokens if t.text == "diaphragm")
    cl_phrase_start = next(t.idx for t in raw_tokens if t.text == "cylindrical")
    cl_phrase_end = next(t.idx for t in raw_tokens if t.text == "lens")
    aligned = build_aligned_word_items(
        page_num=1,
        tokens=raw_tokens,
        raw_spans=[
            (id_phrase_start, id_phrase_end, "可变光阑"),
            (cl_phrase_start, cl_phrase_end, "柱面透镜"),
        ],
        glossary=[],
    )
    aligned_map = {w.text: w.zh for w in aligned}
    assert aligned_map.get("ID") == "可变光阑"
    assert aligned_map.get("CL") == "柱面透镜"
    for abbr in ("ToF", "DoLP", "HDR", "PSL", "AoP", "RCWA", "PML"):
        assert aligned_map.get(abbr), f"Aligned mode failed to resolve {abbr}"


def test_r1_echoed_body_acronyms_still_fallback_while_non_acronym_rejected(tmp_path: Path) -> None:
    pdf_path = _make_unicode_pdf(
        tmp_path / "echoed_acronyms.pdf",
        [
            (110.0, "Optical Imaging evaluates DoLP, HDR, PSL, AoP, and RCWA metrics."),
            (140.0, "Degree of linear polarization (DoLP) and high dynamic range (HDR) imaging."),
            (170.0, "Polarization structured light (PSL), angle of polarization (AoP), and (RCWA)."),
        ],
    )
    _, _, raw_tokens = extract_raw_page_tokens(pdf_path, 1)

    echo_spans: list[tuple[int, int, str]] = []
    for tok in raw_tokens:
        if tok.text in ("DoLP", "HDR", "PSL", "AoP", "RCWA", "Imaging"):
            echo_spans.append((tok.idx, tok.idx, tok.text))

    items = build_aligned_word_items(
        page_num=1,
        tokens=raw_tokens,
        raw_spans=echo_spans,
        glossary=[],
    )
    by_text = {w.text: w.zh for w in items}
    assert by_text.get("DoLP") == "线偏振度"
    assert by_text.get("HDR") == "高动态范围"
    assert by_text.get("PSL") == "偏振结构光"
    assert by_text.get("AoP") == "偏振角"
    assert by_text.get("RCWA", "").startswith("严格耦合波")
    assert "Imaging" not in by_text



def test_r1_unaligned_body_block_recovery_vs_header_exclusion() -> None:
    tokens = [
        # Block 0: Header at y0=0.04 (must NEVER be backfilled even if omitted)
        RawPageToken(idx=0, x0=0.10, y0=0.04, x1=0.22, y1=0.055, text="Research", block_no=0, line_no=0, word_no=0),
        RawPageToken(idx=1, x0=0.23, y0=0.04, x1=0.35, y1=0.055, text="Article", block_no=0, line_no=0, word_no=1),
        # Block 1: Aligned body block
        RawPageToken(idx=2, x0=0.10, y0=0.18, x1=0.20, y1=0.195, text="optical", block_no=1, line_no=0, word_no=0),
        RawPageToken(idx=3, x0=0.21, y0=0.18, x1=0.32, y1=0.195, text="surface", block_no=1, line_no=0, word_no=1),
        # Block 2: Completely omitted body prose block at y0=0.30
        RawPageToken(idx=4, x0=0.10, y0=0.30, x1=0.16, y1=0.315, text="the", block_no=2, line_no=0, word_no=0),
        RawPageToken(idx=5, x0=0.17, y0=0.30, x1=0.32, y1=0.315, text="theoretical", block_no=2, line_no=0, word_no=1),
        RawPageToken(idx=6, x0=0.33, y0=0.30, x1=0.49, y1=0.315, text="identifiability", block_no=2, line_no=0, word_no=2),
    ]
    raw_spans = [(2, 3, "光学表面")]

    initial = build_aligned_word_items(1, tokens, raw_spans, [])
    missing = find_uncovered_body_words(tokens, initial, raw_spans=raw_spans)
    assert "identifiability" in missing
    assert "research" not in missing and "article" not in missing

    # After enriching "identifiability" into word_cache and rebuilding, omitted body block renders!
    enriched_cache = {"identifiability": ("可辨识性", "api")}
    rebuilt = build_aligned_word_items(1, tokens, raw_spans, [], word_cache=enriched_cache)
    by_lower = {w.text.lower(): w for w in rebuilt}
    assert "research" not in by_lower and "article" not in by_lower
    assert by_lower["the theoretical"].zh  # bare "the" absorbed into "theoretical" via Step 5
    assert by_lower["identifiability"].zh == "可辨识性"


# ---------------------------------------------------------------------------
# R2: Chunk Line Coverage Follow-up & Missing-Word Backfill + Mode 3 Gap-Fill
# ---------------------------------------------------------------------------


@pytest.mark.anyio
async def test_r2_align_chunk_followup_only_missing_lines(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Build tokens: L1 header (y0=0.04, excluded), L2-L3 body lines (returned in call 1),
    # L4-L5 body prose lines (omitted in call 1 -> MUST trigger 1 lightweight follow-up for L4-L5 only)
    tokens = [
        RawPageToken(idx=0, x0=0.10, y0=0.04, x1=0.22, y1=0.055, text="Optics", block_no=0, line_no=0, word_no=0),
        RawPageToken(idx=1, x0=0.23, y0=0.04, x1=0.35, y1=0.055, text="Express", block_no=0, line_no=0, word_no=1),
        RawPageToken(idx=2, x0=0.10, y0=0.15, x1=0.20, y1=0.165, text="active", block_no=1, line_no=0, word_no=0),
        RawPageToken(idx=3, x0=0.21, y0=0.15, x1=0.32, y1=0.165, text="imaging", block_no=1, line_no=0, word_no=1),
        RawPageToken(idx=4, x0=0.10, y0=0.20, x1=0.22, y1=0.215, text="surface", block_no=1, line_no=1, word_no=0),
        RawPageToken(idx=5, x0=0.23, y0=0.20, x1=0.36, y1=0.215, text="roughness", block_no=1, line_no=1, word_no=1),
        RawPageToken(idx=6, x0=0.10, y0=0.25, x1=0.24, y1=0.265, text="theoretical", block_no=2, line_no=0, word_no=0),
        RawPageToken(idx=7, x0=0.25, y0=0.25, x1=0.40, y1=0.265, text="dependence", block_no=2, line_no=0, word_no=1),
        RawPageToken(idx=8, x0=0.10, y0=0.30, x1=0.20, y1=0.315, text="empirical", block_no=2, line_no=1, word_no=0),
        RawPageToken(idx=9, x0=0.21, y0=0.30, x1=0.34, y1=0.315, text="foundation", block_no=2, line_no=1, word_no=1),
    ]

    prompts_seen: list[str] = []

    async def fake_post(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        user_msg = str(kwargs["json"]["messages"][-1]["content"])
        prompts_seen.append(user_msg)
        if len(prompts_seen) == 1:
            # Primary call returns only L2 & L3, omitting L4 & L5
            body = {
                "L1": [],
                "L2": [["active imaging", "主动成像"]],
                "L3": [["surface roughness", "表面粗糙度"]],
            }
        else:
            # Follow-up must contain ONLY the omitted body lines ("theoretical dependence", "empirical foundation")
            assert "active imaging" not in user_msg
            assert "Optics Express" not in user_msg
            assert "theoretical dependence" in user_msg
            assert "empirical foundation" in user_msg
            body = {
                "L1": [["theoretical dependence", "理论依赖"]],
                "L2": [["empirical foundation", "经验基础"]],
            }
        return httpx.Response(
            200,
            request=httpx.Request("POST", url),
            json={"choices": [{"message": {"content": json.dumps(body, ensure_ascii=False)}}]},
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)
    cfg = ApiConfig(
        base_url="https://dashscope.aliyuncs.com/compatible-mode/v1",
        api_key=MOCK_SECRET_KEY,
        model="qwen3.8-flash",
    )
    spans = await align_page_words_via_api(tokens, "Test Paper", [], cfg)
    assert len(prompts_seen) == 2
    assert (2, 3, "主动成像") in spans
    assert (4, 5, "表面粗糙度") in spans
    assert (6, 7, "理论依赖") in spans
    assert (8, 9, "经验基础") in spans

    # If the follow-up request fails (e.g. HTTP 502), primary spans must still be preserved
    followup_fail_calls = {"n": 0}

    async def fake_post_followup_fail(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        followup_fail_calls["n"] += 1
        if followup_fail_calls["n"] == 1:
            return httpx.Response(
                200,
                request=httpx.Request("POST", url),
                json={
                    "choices": [
                        {
                            "message": {
                                "content": json.dumps(
                                    {"L2": [["active imaging", "主动成像"]], "L3": [["surface roughness", "表面粗糙度"]]},
                                    ensure_ascii=False,
                                )
                            }
                        }
                    ]
                },
            )
        return httpx.Response(502, request=httpx.Request("POST", url), text="upstream gateway error")

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post_followup_fail)
    fallback_spans = await align_page_words_via_api(tokens, "Test Paper", [], cfg)
    assert (2, 3, "主动成像") in fallback_spans
    assert (4, 5, "表面粗糙度") in fallback_spans


def test_r2_post_align_backfills_uncovered_body_words_via_enrich(
    isolated_env: tuple[Settings, TestClient],
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    settings, client = isolated_env
    pdf_path = _make_unicode_pdf(
        tmp_path / "backfill_page.pdf",
        [
            (120.0, "Active imaging relies on coherent illumination."),
            (160.0, "Unusual ellipsometric identifiability remains challenging."),
        ],
    )
    upload = client.post(
        "/api/papers/upload",
        files={"file": ("backfill_page.pdf", pdf_path.read_bytes(), "application/pdf")},
    )
    assert upload.status_code == 200
    paper_id = upload.json()["paper"]["id"]

    llm_calls: list[str] = []

    async def fake_post(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        user_msg = str(kwargs["json"]["messages"][-1]["content"])
        if "Words:" in user_msg:
            llm_calls.append("enrich")
            return httpx.Response(
                200,
                request=httpx.Request("POST", url),
                json={
                    "choices": [
                        {
                            "message": {
                                "content": json.dumps(
                                    {
                                        "ellipsometric": "椭圆偏振",
                                        "identifiability": "可辨识性",
                                    },
                                    ensure_ascii=False,
                                )
                            }
                        }
                    ]
                },
            )
        llm_calls.append("align")
        # Return alignment only for line 1; omit line 2 completely even on follow-up
        return httpx.Response(
            200,
            request=httpx.Request("POST", url),
            json={
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {"L1": [["Active imaging", "主动成像"], ["coherent illumination", "相干照明"]]},
                                ensure_ascii=False,
                            )
                        }
                    }
                ]
            },
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)

    resp = client.post(
        f"/api/papers/{paper_id}/align-page-words",
        json={"page_num": 1, "use_server_default": True},
    )
    assert resp.status_code == 200
    assert "enrich" in llm_calls

    words = resp.json()["words"]
    by_lower = {w["text"].lower(): w for w in words}
    assert by_lower["ellipsometric"]["zh"] == "椭圆偏振"
    assert by_lower["identifiability"]["zh"] == "可辨识性"

    # Persisted globally in word_cache and in paper_page_alignments with current algo_version
    db = Database(settings.db_path, data_dir=settings.data_dir)
    wc = db.get_word_cache(["ellipsometric", "identifiability"])
    assert wc["ellipsometric"] == ("椭圆偏振", "api")
    assert wc["identifiability"] == ("可辨识性", "api")
    assert db.get_page_alignment(paper_id, 1) is not None


def test_r2_mode3_sentence_gloss_allow_gap_fill(
    isolated_env: tuple[Settings, TestClient],
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _, client = isolated_env
    pdf_path = _make_unicode_pdf(
        tmp_path / "mode3_gap_fill.pdf",
        [(120.0, "Optical identifiability improves surface appearance.")],
        title="Mode 3 Gap Fill Paper",
    )
    upload = client.post(
        "/api/papers/upload",
        files={"file": ("mode3_gap_fill.pdf", pdf_path.read_bytes(), "application/pdf")},
    )
    assert upload.status_code == 200
    paper_id = upload.json()["paper"]["id"]
    sentences = client.get(f"/api/papers/{paper_id}").json()["sentences"]
    target_seq = next(s["seq_id"] for s in sentences if "identifiability" in s["source_text"])

    enrich_calls: list[str] = []

    async def fake_post(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        assert kwargs["headers"]["Authorization"] == f"Bearer {MOCK_SECRET_KEY}"
        user_msg = str(kwargs["json"]["messages"][-1]["content"])
        enrich_calls.append(user_msg)
        return httpx.Response(
            200,
            request=httpx.Request("POST", url),
            json={
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {"identifiability": "可辨识性"},
                                ensure_ascii=False,
                            )
                        }
                    }
                ]
            },
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)

    resp = client.post(
        f"/api/papers/{paper_id}/sentences/{target_seq}/gloss",
        json={"allow_gap_fill": True, "use_server_default_api": False},
    )
    assert resp.status_code == 200
    assert MOCK_SECRET_KEY not in resp.text
    assert len(enrich_calls) == 1

    tok_map = {t["word"].lower(): t for t in resp.json()["tokens"]}
    assert tok_map["identifiability"]["zh"] == "可辨识性"
    assert tok_map["identifiability"]["source"] == "api"


# ---------------------------------------------------------------------------
# R3: Alignment Cache Versioning & Backward Compatibility
# ---------------------------------------------------------------------------


def test_r3_legacy_table_migration_version_refresh_and_compat(
    isolated_env: tuple[Settings, TestClient],
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    settings, client = isolated_env
    pdf_path = _make_unicode_pdf(
        tmp_path / "versioned_cache.pdf",
        [(120.0, "Coherent polarization light illuminates the target.")],
    )
    upload = client.post(
        "/api/papers/upload",
        files={"file": ("versioned_cache.pdf", pdf_path.read_bytes(), "application/pdf")},
    )
    assert upload.status_code == 200
    paper_id = upload.json()["paper"]["id"]

    # Simulate legacy pre-R3 database state: drop & recreate paper_page_alignments WITHOUT algo_version
    legacy_words = [
        PdfWordItem(
            id="p1_w0",
            x0=0.1,
            y0=0.15,
            x1=0.2,
            y1=0.17,
            text="Coherent",
            lookup_key="coherent",
            zh="旧缓存",
            source="ai_align",
        )
    ]
    conn = sqlite3.connect(str(settings.db_path))
    conn.executescript(
        """
        DROP TABLE paper_page_alignments;
        CREATE TABLE paper_page_alignments (
            paper_id TEXT NOT NULL,
            page_num INTEGER NOT NULL,
            spans_json TEXT NOT NULL,
            model TEXT NOT NULL DEFAULT '',
            updated_at TEXT NOT NULL,
            PRIMARY KEY (paper_id, page_num)
        );
        """
    )
    conn.execute(
        "INSERT INTO paper_page_alignments (paper_id, page_num, spans_json, model, updated_at) VALUES (?, 1, ?, 'qwen3.8-flash', '2026-12-19T07:00:00Z')",
        (paper_id, json.dumps([w.model_dump() for w in legacy_words], ensure_ascii=False)),
    )
    conn.commit()
    conn.close()

    # init_schema() adds algo_version INTEGER NOT NULL DEFAULT 1 safely
    db = Database(settings.db_path, data_dir=settings.data_dir)
    assert db.get_page_alignment(paper_id, 1) is None  # stale v1 ignored under default min_version=2
    legacy_hit = db.get_page_alignment(paper_id, 1, min_version=1)
    assert legacy_hit is not None and legacy_hit[0][0].zh == "旧缓存"

    # GET /page-words sees stale v1 as missing and falls back to offline instead of serving stale v1
    get_resp = client.get(f"/api/papers/{paper_id}/page-words?page=1")
    assert get_resp.status_code == 200
    assert get_resp.json()["alignment_mode"] == "offline"

    # POST /align-page-words refreshes stale v1 row and upgrades it to PAGE_ALIGNMENT_VERSION
    async def fake_post(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        user_msg = str(kwargs["json"]["messages"][-1]["content"])
        if "Words:" in user_msg:
            payload_obj: Any = {}
        else:
            payload_obj = {"L1": [["Coherent polarization", "相干偏振"]]}
        return httpx.Response(
            200,
            request=httpx.Request("POST", url),
            json={"choices": [{"message": {"content": json.dumps(payload_obj, ensure_ascii=False)}}]},
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)
    post_resp = client.post(
        f"/api/papers/{paper_id}/align-page-words",
        json={"page_num": 1, "use_server_default": True},
    )
    assert post_resp.status_code == 200
    assert post_resp.json()["alignment_mode"] == "ai_cached"

    upgraded = db.get_page_alignment(paper_id, 1)
    assert upgraded is not None
    assert any(w.zh == "相干偏振" for w in upgraded[0])

    # Backward-compatible 4-arg positional save_page_alignment still works
    db.save_page_alignment(paper_id, 2, legacy_words, "qwen3.8-flash")
    assert db.get_page_alignment(paper_id, 2) is not None
