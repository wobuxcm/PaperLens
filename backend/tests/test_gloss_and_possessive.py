"""Tests for curly apostrophe/possessive PDF extraction, AI alignment, cache backfill, and gloss self-healing."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx
import pymupdf
import pytest
from fastapi.testclient import TestClient

from app.config import Settings, build_settings
from app.dictionary.gloss import gloss_sentence_offline, normalize_apostrophes
from app.dictionary.pdf_words import (
    RawPageToken,
    extract_page_words,
    extract_raw_page_tokens,
    supplement_cached_apostrophe_words,
)
from app.main import create_app
from app.schemas import GlossaryTerm, PdfWordItem, WordGlossToken
from app.translator.api_client import (
    _match_line_items_to_tokens,
    _normalize_phrase_words,
    _parse_alignment_spans,
    enrich_words_via_api,
)
from app.schemas import ApiConfig


MOCK_SECRET_KEY = "sk-ws-mocktokenvalue00008888"


def _make_pdf(path: Path, title: str, body: str) -> Path:
    """Create a 1-page PDF using Unicode TrueType font when available so curly apostrophes survive extraction."""
    path.parent.mkdir(parents=True, exist_ok=True)
    doc = pymupdf.open()
    page = doc.new_page(width=612, height=792)
    font_path = Path("C:/Windows/Fonts/arial.ttf")
    if font_path.exists():
        page.insert_font(fontname="utf_body", fontfile=str(font_path))
        fontname = "utf_body"
    else:
        fontname = "helv"
    page.insert_textbox(pymupdf.Rect(50, 40, 560, 80), title, fontsize=15, fontname=fontname)
    page.insert_textbox(pymupdf.Rect(50, 110, 560, 320), body, fontsize=10.5, fontname=fontname)
    doc.save(str(path))
    doc.close()
    return path


@pytest.fixture()
def isolated_env(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[Settings, TestClient]:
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


def test_normalize_apostrophes_and_pdf_extraction_with_curly_apostrophes(tmp_path: Path) -> None:
    assert normalize_apostrophes("user\u2019s \u2018Maxwell\u02bcs\u2032 don\u2019t") == "user's 'Maxwell's' don't"

    pdf_path = _make_pdf(
        tmp_path / "curly_possessive.pdf",
        "User\u2019s Gaze and Optical System",
        (
            "The system tracks the user\u2019s gaze and respects users\u2019 privacy. "
            "Maxwell\u2019s equations don\u2019t fail when it\u2019s calibrated, and \u201cuser\u2019s\u201d input can\u2019t be ignored. "
            "Single-quoted \u2018users\u2019 stays plain plural."
        ),
    )

    # 1. extract_raw_page_tokens must retain curly-apostrophe tokens and normalize to ASCII '
    _, _, raw_tokens = extract_raw_page_tokens(pdf_path, 1)
    raw_texts = [t.text for t in raw_tokens]
    assert "user's" in raw_texts
    assert "users'" in raw_texts
    assert "Maxwell's" in raw_texts
    assert "don't" in raw_texts
    assert "it's" in raw_texts
    assert "can't" in raw_texts
    assert "users" in raw_texts

    # 2. extract_page_words resolves possessives and contractions accurately
    glossary = [GlossaryTerm(en="Maxwell", zh="麦克斯韦", category="optics")]
    _, _, words, _ = extract_page_words(pdf_path, 1, glossary, {})
    by_text = {w.text.lower(): w for w in words}
    assert by_text["user's"].zh == "用户的"
    assert by_text["users'"].zh == "用户的"
    assert by_text["maxwell's"].zh == "麦克斯韦的"
    assert by_text["maxwell's"].source == "glossary"
    assert by_text["don't"].zh == "不"
    assert by_text["it's"].zh == "它是"
    assert by_text["can't"].zh == "不能"


def test_ai_alignment_and_enrich_normalize_curly_vs_straight_apostrophes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert _normalize_phrase_words("user\u2019s gaze and users\u2019 models") == [
        "user's",
        "gaze",
        "and",
        "users'",
        "models",
    ]

    # Simulate PDF line tokens containing curly apostrophes while LLM returns ASCII apostrophes
    line_toks = [
        RawPageToken(idx=0, x0=0.10, y0=0.20, x1=0.18, y1=0.22, text="user\u2019s", block_no=1, line_no=0, word_no=0),
        RawPageToken(idx=1, x0=0.19, y0=0.20, x1=0.26, y1=0.22, text="gaze", block_no=1, line_no=0, word_no=1),
        RawPageToken(idx=2, x0=0.27, y0=0.20, x1=0.35, y1=0.22, text="users\u2019", block_no=1, line_no=0, word_no=2),
        RawPageToken(idx=3, x0=0.36, y0=0.20, x1=0.44, y1=0.22, text="models", block_no=1, line_no=0, word_no=3),
    ]
    matched = _match_line_items_to_tokens(
        [["user's gaze", "用户视线"], ["users' models", "用户模型"]],
        line_toks,
    )
    assert matched == [(0, 1, "用户视线"), (2, 3, "用户模型")]

    # Vice versa: straight token vs curly LLM output via _parse_alignment_spans
    parsed = _parse_alignment_spans(
        '{"L1": [["user\\u2019s gaze", "用户视线"], ["users\\u2019 models", "用户模型"]]}',
        {"L1": line_toks},
    )
    assert parsed == [(0, 1, "用户视线"), (2, 3, "用户模型")]

    # enrich_words_via_api normalizes curly keys on both input and LLM JSON output
    async def fake_post(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        return httpx.Response(
            200,
            request=httpx.Request("POST", url),
            json={"choices": [{"message": {"content": '{"user\u2019s": "用户的", "maxwell\'s": "麦克斯韦的"}'}}]},
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)
    import asyncio

    resolved = asyncio.run(
        enrich_words_via_api(
            ["user\u2019s", "Maxwell\u2019s"],
            "Test Paper",
            ApiConfig(base_url="https://mock.local/v1", api_key="k", model="m"),
        )
    )
    assert resolved == {"user's": "用户的", "maxwell's": "麦克斯韦的"}


def test_legacy_ai_cached_page_words_self_heals_missing_apostrophe_words(
    isolated_env: tuple[Settings, TestClient],
    tmp_path: Path,
) -> None:
    _, client = isolated_env
    pdf_path = _make_pdf(
        tmp_path / "cached_possessive.pdf",
        "Cached Alignment Backfill",
        "The camera tracks the user\u2019s viewpoint and users\u2019 motion reliably.",
    )
    upload = client.post(
        "/api/papers/upload",
        files={"file": ("cached_possessive.pdf", pdf_path.read_bytes(), "application/pdf")},
    )
    assert upload.status_code == 200
    paper_id = upload.json()["paper"]["id"]

    # Extract raw tokens to simulate a LEGACY AI cache that dropped both apostrophe tokens ("user's", "users'")
    _, _, raw_tokens = extract_raw_page_tokens(pdf_path, 1)
    legacy_cached_items = [
        PdfWordItem(
            id=f"p1_w{i}",
            x0=t.x0,
            y0=t.y0,
            x1=t.x1,
            y1=t.y1,
            text=t.text,
            lookup_key=t.text.lower(),
            zh="已缓存词",
            source="ai_align",
        )
        for i, t in enumerate(raw_tokens)
        if "'" not in t.text
    ]
    assert len(legacy_cached_items) < len(raw_tokens)

    db = client.app.state.db  # type: ignore[attr-defined]
    db.save_page_alignment(paper_id, 1, legacy_cached_items, "qwen3.8-flash")

    # GET /page-words serves ai_cached and automatically supplements uncovered "user's" & "users'" with 0 LLM calls!
    resp = client.get(f"/api/papers/{paper_id}/page-words?page=1")
    assert resp.status_code == 200
    body = resp.json()
    assert body["alignment_mode"] == "ai_cached"
    assert body["alignment_model"] == "qwen3.8-flash"

    by_text = {w["text"].lower(): w for w in body["words"]}
    assert "user's" in by_text and by_text["user's"]["zh"] == "用户的"
    assert "users'" in by_text and by_text["users'"]["zh"] == "用户的"
    # Existing cached spans stay intact
    assert by_text["camera"]["zh"] == "已缓存词"
    assert by_text["camera"]["source"] == "ai_align"

    # If a cached span ALREADY covers "user's", supplement must NOT add a duplicate box
    already_covered = [
        PdfWordItem(
            id=f"p1_cov{i}",
            x0=t.x0,
            y0=t.y0,
            x1=t.x1,
            y1=t.y1,
            text=t.text,
            lookup_key=t.text.lower(),
            zh="已有用户译文" if "'" in t.text else "已缓存词",
            source="ai_align",
        )
        for i, t in enumerate(raw_tokens)
    ]
    supplemented_noop = supplement_cached_apostrophe_words(
        pdf_path, 1, already_covered, [], {}
    )
    assert len(supplemented_noop) == len(already_covered)
    assert sum(1 for w in supplemented_noop if w.text.lower() == "user's") == 1


def test_user_screenshot_sentence_gloss_offline_zero_missing() -> None:
    sentence = (
        "However, light in natural scenes is predominantly incoherent "
        "(e.g., sunlight, light reflected from objects), and its polarization state "
        "cannot be adequately described by simple linear or circular polarization models."
    )
    glossary = [GlossaryTerm(en="polarization", zh="偏振", category="optics")]
    tokens = gloss_sentence_offline(sentence, glossary)

    non_punct = [t for t in tokens if not t.is_punctuation]
    missing = [t.word for t in non_punct if not t.zh.strip()]
    assert missing == [], f"Unexpected missing gloss tokens: {missing}"

    by_word = {t.word.lower(): t for t in non_punct}
    assert by_word["incoherent"].zh == "非相干的"
    assert "光" in by_word["sunlight"].zh
    assert by_word["cannot"].zh == "不能"
    assert by_word["predominantly"].zh == "主要地"
    assert by_word["adequately"].zh == "充分地"
    assert by_word["e.g."].zh == "例如"
    assert by_word["polarization"].zh == "偏振"
    assert by_word["polarization"].source == "glossary"
    assert by_word["models"].zh == "模型"


def test_gloss_curly_apostrophes_possessives_prefixes_compounds_and_word_cache() -> None:
    # 1. Curly apostrophes stay intact (never split user’s into user + ’ + s),
    # while single-quoted -s words like ‘users’ detach their closing quote cleanly!
    text = "The user\u2019s natural\u2019s users\u2019 model don\u2019t ignore it\u2019s state while \u2018light\u2019 and \u2018users\u2019 differ."
    tokens = gloss_sentence_offline(text, [])
    words = [t.word for t in tokens if not t.is_punctuation]
    assert "user\u2019s" in words
    assert "users\u2019" in words
    assert "users" in words
    assert "light" in words
    assert "don\u2019t" in words
    assert "it\u2019s" in words
    # Ensure user’s was NOT split into user + ’ + s
    assert "s" not in words

    by_word = {t.word.lower(): t for t in tokens if not t.is_punctuation}
    assert by_word["user\u2019s"].zh == "用户的"
    assert by_word["users\u2019"].zh == "用户的"
    assert by_word["users"].zh == "用户"
    assert "光" in by_word["light"].zh
    # Does not duplicate "的" when base gloss already ends with "的"
    assert by_word["natural\u2019s"].zh == "自然的"
    assert not by_word["natural\u2019s"].zh.endswith("的的")
    assert by_word["don\u2019t"].zh == "不"
    assert by_word["it\u2019s"].zh == "它是"

    # 2. Generalized prefix decomposition & two-word compound decomposition for unseen words
    morph_text = "nonmagnetic subatomic recalibrate uncalibrated beamwidth lineshape framerate"
    morph_tokens = gloss_sentence_offline(morph_text, [])
    morph_map = {t.word.lower(): t for t in morph_tokens if not t.is_punctuation}
    for w in ("nonmagnetic", "subatomic", "recalibrate", "uncalibrated", "beamwidth", "lineshape", "framerate"):
        assert morph_map[w].zh, f"Expected morphological fallback gloss for '{w}'"
    assert morph_map["nonmagnetic"].zh.startswith("非")
    assert morph_map["subatomic"].zh.startswith("亚")
    assert "光束" in morph_map["beamwidth"].zh and "宽" in morph_map["beamwidth"].zh

    # 3. word_cache lookup works and yields to glossary precedence
    cache = {
        "quasiparticle": ("准粒子", "api"),
        "polarization": ("缓存偏振", "api"),
    }
    gloss_terms = [GlossaryTerm(en="polarization", zh="术语偏振", category="optics")]
    cached_tokens = gloss_sentence_offline("quasiparticle polarization", gloss_terms, word_cache=cache)
    c_map = {t.word.lower(): t for t in cached_tokens if not t.is_punctuation}
    assert c_map["quasiparticle"].zh == "准粒子"
    assert c_map["quasiparticle"].source == "api"
    assert c_map["polarization"].zh == "术语偏振"
    assert c_map["polarization"].source == "glossary"


def test_gloss_route_self_heals_stale_cache_fills_via_server_llm_and_degrades_gracefully(
    isolated_env: tuple[Settings, TestClient],
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _, client = isolated_env

    # Sentence containing user's + screenshot words + a genuinely unseen rare term ("chiroptical")
    sentence_text = (
        "The user\u2019s sunlight sensor shows incoherent chiroptical response that cannot be ignored."
    )
    pdf_path = _make_pdf(
        tmp_path / "gloss_heal.pdf",
        "Nonlinear Optical Sensing",
        sentence_text,
    )
    upload = client.post(
        "/api/papers/upload",
        files={"file": ("gloss_heal.pdf", pdf_path.read_bytes(), "application/pdf")},
    )
    assert upload.status_code == 200
    paper_id = upload.json()["paper"]["id"]

    # Seed a stale cached gloss containing empty zh ("—") AND a user manual edit on "sensor"
    db = client.app.state.db  # type: ignore[attr-defined]
    stale_tokens = [
        WordGlossToken(word="The", lemma="the", zh="该", is_punctuation=False, source="dict"),
        WordGlossToken(word="user", lemma="user", zh="用户", is_punctuation=False, source="dict"),
        WordGlossToken(word="\u2019", lemma="\u2019", zh="", is_punctuation=True, source="dict"),
        WordGlossToken(word="s", lemma="s", zh="", is_punctuation=False, source="dict"),
        WordGlossToken(word="sunlight", lemma="sunlight", zh="", is_punctuation=False, source="dict"),
        WordGlossToken(word="sensor", lemma="sensor", zh="手工传感器", is_punctuation=False, source="manual"),
        WordGlossToken(word="shows", lemma="show", zh="显示", is_punctuation=False, source="dict"),
        WordGlossToken(word="incoherent", lemma="incoherent", zh="", is_punctuation=False, source="dict"),
        WordGlossToken(word="chiroptical", lemma="chiroptical", zh="", is_punctuation=False, source="dict"),
        WordGlossToken(word="response", lemma="response", zh="响应", is_punctuation=False, source="dict"),
        WordGlossToken(word="that", lemma="that", zh="其", is_punctuation=False, source="dict"),
        WordGlossToken(word="cannot", lemma="cannot", zh="", is_punctuation=False, source="dict"),
        WordGlossToken(word="be", lemma="be", zh="被", is_punctuation=False, source="dict"),
        WordGlossToken(word="ignored", lemma="ignore", zh="忽略", is_punctuation=False, source="dict"),
        WordGlossToken(word=".", lemma=".", zh="", is_punctuation=True, source="dict"),
    ]
    assert db.save_word_glosses(paper_id, "S001", stale_tokens)

    enrich_requests: list[list[str]] = []

    async def fake_post(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        assert url == "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions"
        assert kwargs["headers"]["Authorization"] == f"Bearer {MOCK_SECRET_KEY}"
        user_msg = str(kwargs["json"]["messages"][-1]["content"])
        if "Words:" in user_msg:
            words_json = user_msg.split("Words:", 1)[1].strip()
            requested = json.loads(words_json)
            enrich_requests.append(requested)
            reply_map = {w: "手性光学的" for w in requested}
            return httpx.Response(
                200,
                request=httpx.Request("POST", url),
                json={"choices": [{"message": {"content": json.dumps(reply_map, ensure_ascii=False)}}]},
            )
        # Full-sentence API gloss with one intentionally empty token ("sunlight") to verify offline backfill
        full_tokens = [
            {"word": "The", "lemma": "the", "zh": "该", "is_punctuation": False},
            {"word": "sunlight", "lemma": "sunlight", "zh": "", "is_punctuation": False},
            {"word": "chiroptical", "lemma": "chiroptical", "zh": "手性光学的", "is_punctuation": False},
            {"word": "sensor", "lemma": "sensor", "zh": "光学传感器", "is_punctuation": False},
        ]
        return httpx.Response(
            200,
            request=httpx.Request("POST", url),
            json={"choices": [{"message": {"content": json.dumps(full_tokens, ensure_ascii=False)}}]},
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)

    # 1. Request gloss without force_refresh: stale cache heals offline + sends ONLY unseen word to server LLM!
    resp1 = client.post(f"/api/papers/{paper_id}/sentences/S001/gloss", json={})
    assert resp1.status_code == 200
    assert MOCK_SECRET_KEY not in resp1.text
    tokens1 = resp1.json()["tokens"]
    by_word1 = {t["word"].lower(): t for t in tokens1 if not t["is_punctuation"]}

    assert "user\u2019s" in by_word1 and by_word1["user\u2019s"]["zh"] == "用户的"
    assert "光" in by_word1["sunlight"]["zh"]
    assert by_word1["incoherent"]["zh"] == "非相干的"
    assert by_word1["cannot"]["zh"] == "不能"
    # Manual edit MUST be preserved across self-heal
    assert by_word1["sensor"]["zh"] == "手工传感器"
    assert by_word1["sensor"]["source"] == "manual"
    # Rare unseen word resolved via on-demand server LLM gap-fill
    assert by_word1["chiroptical"]["zh"] == "手性光学的"
    assert by_word1["chiroptical"]["source"] == "api"
    # Only the genuinely missing word was sent to LLM (not sunlight/incoherent/cannot/user's)
    assert enrich_requests == [["chiroptical"]]

    # 2. Second request hits healed cache + persistent word_cache with ZERO additional LLM calls!
    resp2 = client.post(f"/api/papers/{paper_id}/sentences/S001/gloss", json={})
    assert resp2.status_code == 200
    assert len(enrich_requests) == 1
    assert db.get_word_cache(["chiroptical"])["chiroptical"][0] == "手性光学的"

    # 3. Full-sentence API gloss backfills empty LLM token offline and caches valid single-word API glosses
    resp_full_api = client.post(
        f"/api/papers/{paper_id}/sentences/S001/gloss",
        json={"use_server_default_api": True, "force_refresh": True},
    )
    assert resp_full_api.status_code == 200
    by_word_api = {t["word"].lower(): t for t in resp_full_api.json()["tokens"] if not t["is_punctuation"]}
    assert "光" in by_word_api["sunlight"]["zh"]
    assert by_word_api["sunlight"]["source"] == "dict"
    assert db.get_word_cache(["sensor"])["sensor"][0] == "光学传感器"

    # 4. Graceful degradation: if server LLM fails during on-demand gap-fill, still return HTTP 200 offline tokens
    async def failing_post(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        raise httpx.ConnectTimeout("simulated timeout")

    monkeypatch.setattr(httpx.AsyncClient, "post", failing_post)

    resp_fallback = client.post(
        f"/api/papers/{paper_id}/sentences/S001/gloss",
        json={"text": "sunlight cannot explain xyzunseentoken."},
    )
    assert resp_fallback.status_code == 200
    fb_map = {t["word"].lower(): t for t in resp_fallback.json()["tokens"] if not t["is_punctuation"]}
    assert "光" in fb_map["sunlight"]["zh"]
    assert fb_map["cannot"]["zh"] == "不能"
    assert fb_map["xyzunseentoken"]["zh"] == ""


def test_gloss_self_heal_preserves_manual_without_contaminating_repeated_word_and_in_api_mode(
    isolated_env: tuple[Settings, TestClient],
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _, client = isolated_env

    # Repeated word "light" appears twice (same structure as screenshot sentence S053).
    sentence_text = "Natural light is incoherent and reflected light cannot be simple."
    pdf_path = _make_pdf(
        tmp_path / "repeated_manual.pdf",
        "Repeated Word Manual Preservation",
        sentence_text,
    )
    upload = client.post(
        "/api/papers/upload",
        files={"file": ("repeated_manual.pdf", pdf_path.read_bytes(), "application/pdf")},
    )
    assert upload.status_code == 200
    paper_id = upload.json()["paper"]["id"]

    # Seed stale cache with missing "incoherent"/"cannot" and a manual edit on ONLY the 1st "light"
    db = client.app.state.db  # type: ignore[attr-defined]
    stale_same_len = [
        WordGlossToken(word="Natural", lemma="natural", zh="自然的", is_punctuation=False, source="dict"),
        WordGlossToken(word="light", lemma="light", zh="手工入射光", is_punctuation=False, source="manual"),
        WordGlossToken(word="is", lemma="be", zh="是", is_punctuation=False, source="dict"),
        WordGlossToken(word="incoherent", lemma="incoherent", zh="", is_punctuation=False, source="dict"),
        WordGlossToken(word="and", lemma="and", zh="和", is_punctuation=False, source="dict"),
        WordGlossToken(word="reflected", lemma="reflect", zh="反射", is_punctuation=False, source="dict"),
        WordGlossToken(word="light", lemma="light", zh="光", is_punctuation=False, source="dict"),
        WordGlossToken(word="cannot", lemma="cannot", zh="", is_punctuation=False, source="dict"),
        WordGlossToken(word="be", lemma="be", zh="被", is_punctuation=False, source="dict"),
        WordGlossToken(word="simple", lemma="simple", zh="简单的", is_punctuation=False, source="dict"),
        WordGlossToken(word=".", lemma=".", zh="", is_punctuation=True, source="dict"),
    ]
    assert db.save_word_glosses(paper_id, "S001", stale_same_len)

    # 1. Offline self-heal preserves 1st "light" manual edit WITHOUT overwriting 2nd "light"!
    heal_off = client.post(f"/api/papers/{paper_id}/sentences/S001/gloss", json={})
    assert heal_off.status_code == 200
    light_toks = [t for t in heal_off.json()["tokens"] if t["word"].lower() == "light"]
    assert len(light_toks) == 2
    assert light_toks[0]["zh"] == "手工入射光"
    assert light_toks[0]["source"] == "manual"
    assert light_toks[1]["zh"] != "手工入射光"
    assert light_toks[1]["source"] != "manual"

    # 2. API self-heal (use_server_default_api=True, force_refresh=False) ALSO preserves manual edit
    # while refreshing non-manual tokens with new API glosses!
    assert db.save_word_glosses(paper_id, "S001", stale_same_len)

    async def fake_post(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        api_tokens = [
            {"word": "Natural", "lemma": "natural", "zh": "自然界", "is_punctuation": False},
            {"word": "light", "lemma": "light", "zh": "光线", "is_punctuation": False},
            {"word": "is", "lemma": "be", "zh": "为", "is_punctuation": False},
            {"word": "incoherent", "lemma": "incoherent", "zh": "非相干", "is_punctuation": False},
            {"word": "and", "lemma": "and", "zh": "且", "is_punctuation": False},
            {"word": "reflected", "lemma": "reflect", "zh": "反射的", "is_punctuation": False},
            {"word": "light", "lemma": "light", "zh": "光线", "is_punctuation": False},
            {"word": "cannot", "lemma": "cannot", "zh": "无法", "is_punctuation": False},
            {"word": "be", "lemma": "be", "zh": "被", "is_punctuation": False},
            {"word": "simple", "lemma": "simple", "zh": "简单", "is_punctuation": False},
            {"word": ".", "lemma": ".", "zh": "", "is_punctuation": True},
        ]
        return httpx.Response(
            200,
            request=httpx.Request("POST", url),
            json={"choices": [{"message": {"content": json.dumps(api_tokens, ensure_ascii=False)}}]},
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)

    heal_api = client.post(
        f"/api/papers/{paper_id}/sentences/S001/gloss",
        json={"use_server_default_api": True, "force_refresh": False},
    )
    assert heal_api.status_code == 200
    api_toks = heal_api.json()["tokens"]
    api_lights = [t for t in api_toks if t["word"].lower() == "light"]
    assert len(api_lights) == 2
    assert api_lights[0]["zh"] == "手工入射光"
    assert api_lights[0]["source"] == "manual"
    assert api_lights[1]["zh"] == "光线"
    assert api_lights[1]["source"] == "api"
    incoh = next(t for t in api_toks if t["word"].lower() == "incoherent")
    assert incoh["zh"] == "非相干"
    assert incoh["source"] == "api"


def test_pdf_soft_hyphens_and_ligatures_extracted_and_translated(tmp_path: Path) -> None:
    from app.dictionary.pdf_words import _expand_raw_pymupdf_words

    pdf_path = tmp_path / "soft_hyphen.pdf"
    doc = pymupdf.open()
    page = doc.new_page(width=595, height=842)
    # Soft hyphen (\u00ad) is in Latin-1 so Base-14 Helvetica embeds it natively like real PDFs
    page.insert_text(
        (72, 120),
        "near\u00adinfrared high\u00adrefractive\u00adindex high\u00adefficiency",
        fontsize=12,
    )
    doc.save(str(pdf_path))
    doc.close()

    glossary = [GlossaryTerm(en="near-infrared", zh="近红外", category="optics")]
    _, _, words, _ = extract_page_words(pdf_path, 1, glossary, {})
    by_text = {w.text.lower(): w for w in words}
    assert "near-infrared" in by_text and by_text["near-infrared"].zh == "近红外"
    assert "high-refractive-index" in by_text and by_text["high-refractive-index"].zh == "高折射率"
    assert "high-efficiency" in by_text and by_text["high-efficiency"].zh == "高效率"

    _, _, raw_tokens = extract_raw_page_tokens(pdf_path, 1)
    raw_texts = [t.text.lower() for t in raw_tokens]
    assert "near-infrared" in raw_texts
    assert "high-refractive-index" in raw_texts
    assert "high-efficiency" in raw_texts

    # Verify non-Latin-1 Unicode hyphens (\u2010/\u2011) and PDF ligatures (fi/fl/ff)
    expanded = _expand_raw_pymupdf_words(
        [
            (72.0, 100.0, 150.0, 112.0, "high\u2010efficiency", 0, 0, 0),
            (160.0, 100.0, 220.0, 112.0, "non\u2011linear", 0, 0, 1),
            (230.0, 100.0, 290.0, 112.0, "ef\ufb01cient", 0, 0, 2),
            (300.0, 100.0, 360.0, 112.0, "re\ufb02ection", 0, 0, 3),
        ],
        0.0,
        0.0,
    )
    assert [str(item["raw"]) for item in expanded] == [
        "high-efficiency",
        "non-linear",
        "efficient",
        "reflection",
    ]

    # Also verify interlinear offline glosser handles soft hyphens & ligatures cleanly
    gloss_tokens = gloss_sentence_offline(
        "The near\u00adinfrared ef\ufb01cient re\ufb02ection works.", glossary
    )
    gloss_map = {t.word.lower(): t.zh for t in gloss_tokens if not t.is_punctuation}
    assert gloss_map["near-infrared"] == "近红外"
    assert gloss_map["efficient"]
    assert gloss_map["reflection"]


