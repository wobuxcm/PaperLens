"""Comprehensive tests for un-indexed pure-Chinese heuristic alignment, confidence scoring, DB migration, routes, and watcher."""

from __future__ import annotations

import sqlite3
import time
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.config import Settings, build_settings
from app.main import create_app
from app.parser.sample_paper import SAMPLE_TRANSLATIONS_BY_EN
from app.schemas import SentenceItem
from app.storage.db import Database
from app.translator.exchange import (
    align_translation_content,
    parse_translation_content,
    split_chinese_sentences,
)


@pytest.fixture()
def isolated_env(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[Settings, TestClient]:
    """Create an isolated FastAPI TestClient backed by a temp SQLite DB and exchange dir."""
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

    settings = build_settings(
        project_root=tmp_path,
        data_dir=tmp_path / "data",
        exchange_dir=tmp_path / "workspace_exchange",
        db_path=tmp_path / "data" / "paper_lens.db",
        frontend_dist_dir=dist_dir,
        zotero_dir=tmp_path / "empty_zotero",
        env_file=tmp_path / "empty.env",
        host="127.0.0.1",
        port=8765,
    )
    app = create_app(settings=settings, enable_watcher=True)
    with TestClient(app) as client:
        yield settings, client


def _build_sample_paragraph_chinese(detail: dict[str, Any]) -> tuple[list[str], dict[str, str]]:
    """Build exact ground-truth Chinese paragraphs aligned to the sample paper's text blocks."""
    norm_map = {k.strip().lower(): v for k, v in SAMPLE_TRANSLATIONS_BY_EN.items()}
    sentences = detail["sentences"]

    expected_by_seq: dict[str, str] = {}
    para_groups: list[tuple[str, list[str]]] = []
    for sent in sentences:
        zh = norm_map[sent["source_text"].strip().lower()]
        expected_by_seq[sent["seq_id"]] = zh
        if para_groups and para_groups[-1][0] == sent["block_id"]:
            para_groups[-1][1].append(zh)
        else:
            para_groups.append((sent["block_id"], [zh]))

    paragraphs = ["".join(sents) for _, sents in para_groups]
    return paragraphs, expected_by_seq


def test_chinese_sentence_splitter_protects_parens_quotes_decimals_and_abbrevs() -> None:
    prose = (
        "图 1. 如图 1 所示（详见 Fig. 1 与 Eq. 2；版本 e.g. 1.55），平均效率达到 74.2%！"
        "这是如何实现的？！作者指出：“宽带消色差极具挑战性。”随后团队提出新方法……"
        "传统方案存在损耗；本文提出的全介质结构克服了该限制。"
    )
    hard_only = split_chinese_sentences(prose, split_semicolon=False)
    assert len(hard_only) == 5
    assert hard_only[0].startswith("图 1. 如图 1 所示（详见 Fig. 1 与 Eq. 2；版本 e.g. 1.55）")
    assert hard_only[1] == "这是如何实现的？！"
    assert hard_only[2] == "作者指出：“宽带消色差极具挑战性。”"
    assert hard_only[3] == "随后团队提出新方法……"
    assert "；" in hard_only[4]

    with_semi = split_chinese_sentences(prose, split_semicolon=True)
    assert len(with_semi) == 6
    assert with_semi[4] == "传统方案存在损耗；"
    assert with_semi[5] == "本文提出的全介质结构克服了该限制。"

    # Mid-sentence quoted exclamation followed by "的" must NOT split.
    mid_quote = "文中称为“超表面！”的结构在 1.55 μm 处表现优异。"
    assert split_chinese_sentences(mid_quote) == [mid_quote]


def test_sqlite_idempotent_sentence_migration_preserves_legacy_rows(tmp_path: Path) -> None:
    db_path = tmp_path / "legacy_paper_lens.db"
    conn = sqlite3.connect(str(db_path))
    conn.executescript(
        """
        CREATE TABLE papers (
            id TEXT PRIMARY KEY,
            file_hash TEXT NOT NULL,
            title TEXT NOT NULL,
            filename TEXT NOT NULL,
            file_path TEXT NOT NULL,
            page_count INTEGER NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE blocks (
            id TEXT PRIMARY KEY,
            paper_id TEXT NOT NULL,
            page_num INTEGER NOT NULL,
            block_index INTEGER NOT NULL,
            block_type TEXT NOT NULL,
            bbox_json TEXT NOT NULL,
            image_path TEXT,
            source_text TEXT NOT NULL
        );
        CREATE TABLE sentences (
            id TEXT PRIMARY KEY,
            paper_id TEXT NOT NULL,
            block_id TEXT NOT NULL,
            seq_id TEXT NOT NULL,
            page_num INTEGER NOT NULL,
            source_text TEXT NOT NULL,
            translated_text TEXT,
            translation_source TEXT NOT NULL DEFAULT 'none',
            is_revealed INTEGER NOT NULL DEFAULT 0,
            word_glosses_json TEXT
        );
        INSERT INTO papers VALUES (
            'p1', 'hash1', 'Legacy Paper', 'legacy.pdf', '/tmp/legacy.pdf', 1, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'
        );
        INSERT INTO blocks VALUES (
            'b1', 'p1', 1, 0, 'text', '[0,0,100,20]', NULL, 'Legacy sentence.'
        );
        INSERT INTO sentences VALUES (
            's1', 'p1', 'b1', 'S001', 1, 'Legacy sentence.', '旧译文。', 'external_ai', 0, NULL
        );
        """
    )
    conn.commit()
    conn.close()

    # Initializing Database applies idempotent migrations without data loss.
    db = Database(db_path)
    db.init_schema()  # Second call remains idempotent.

    sents = db.list_sentences("p1")
    assert len(sents) == 1
    assert sents[0].translated_text == "旧译文。"
    assert sents[0].alignment_confidence is None
    assert sents[0].low_confidence is False


def test_indexed_import_keeps_indexed_mode_and_full_confidence(
    isolated_env: tuple[Settings, TestClient],
) -> None:
    _, client = isolated_env
    paper_id = client.post("/api/papers/load-sample").json()["paper"]["id"]

    indexed_md = (
        f"<!-- paper_id: {paper_id} -->\n"
        "[S001] PaperLens 研究团队，微纳光学与电子信息工程系。\n"
        "[S002] 宽带消色差聚焦仍然是平面超表面光学的核心挑战。\n"
    )
    resp = client.post(
        f"/api/papers/{paper_id}/import-translation",
        json={"content": indexed_md},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["alignment_mode"] == "indexed"
    assert body["updated_count"] == 2
    assert body["low_confidence_seq_ids"] == []
    assert len(body["missing_seq_ids"]) == 24

    detail = client.get(f"/api/papers/{paper_id}").json()
    by_seq = {s["seq_id"]: s for s in detail["sentences"]}
    assert by_seq["S001"]["alignment_confidence"] == pytest.approx(1.0)
    assert by_seq["S001"]["low_confidence"] is False
    assert by_seq["S002"]["alignment_confidence"] == pytest.approx(1.0)
    assert by_seq["S002"]["low_confidence"] is False
    assert by_seq["S003"]["alignment_confidence"] is None
    assert by_seq["S003"]["low_confidence"] is False

    # Existing parse_translation_content API remains strictly backward-compatible.
    parsed, missing, warnings = parse_translation_content(indexed_md, ["S001", "S002", "S003"])
    assert set(parsed.keys()) == {"S001", "S002"}
    assert missing == ["S003"]
    assert len(warnings) == 1


def test_unindexed_multiparagraph_chinese_aligns_cleanly_with_noise_stripping(
    isolated_env: tuple[Settings, TestClient],
) -> None:
    _, client = isolated_env
    paper_id = client.post("/api/papers/load-sample").json()["paper"]["id"]
    detail_before = client.get(f"/api/papers/{paper_id}").json()
    paragraphs, expected_by_seq = _build_sample_paragraph_chinese(detail_before)
    assert len(paragraphs) == 12

    # Realistic messy LLM output: HTML comment, metadata, code fence, chit-chat, section headings, dividers.
    pasted_content = (
        f"<!-- paper_id: {paper_id} -->\n"
        "好的，以下是为您整理的全文学术中文翻译：\n\n"
        "```markdown\n"
        "# 宽带近红外聚焦消色差介质超透镜\n"
        "- 论文标题：Achromatic Dielectric Metalens\n"
        "- 句子总数：26\n"
        "---\n"
        "## 专业术语表\n"
        "- metasurface => 超表面\n"
        "- group delay => 群延迟\n\n"
        "## 待翻译正文\n"
        f"{paragraphs[0]}\n\n"
        "## 摘要\n"
        f"{paragraphs[1]}\n\n"
        "## 1. 引言\n"
        f"{paragraphs[2]}\n\n"
        f"{paragraphs[3]}\n\n"
        "## 2. 设计原理\n"
        f"{paragraphs[4]}\n\n"
        "φ(r, λ) = -(2π / λ) · (√(r² + f²) - f) + C(λ) (1)\n\n"
        f"{paragraphs[5]}\n\n"
        f"{paragraphs[6]}\n\n"
        f"{paragraphs[7]}\n\n"
        "## 3. 结果与讨论\n"
        f"{paragraphs[8]}\n\n"
        f"{paragraphs[9]}\n\n"
        f"{paragraphs[10]}\n\n"
        "## 4. 结论\n"
        f"{paragraphs[11]}\n"
        "```\n\n"
        "希望这对您有帮助，如有需要请随时告诉我！"
    )

    resp = client.post(
        f"/api/papers/{paper_id}/import-translation",
        json={"content": pasted_content},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["alignment_mode"] == "heuristic"
    assert body["updated_count"] == 26
    assert body["total_sentences"] == 26
    assert body["missing_seq_ids"] == []
    assert body["low_confidence_seq_ids"] == []
    assert any("启发式对齐" in w for w in body["warnings"])

    detail_after = client.get(f"/api/papers/{paper_id}").json()
    for sent in detail_after["sentences"]:
        sid = sent["seq_id"]
        assert sent["translated_text"] == expected_by_seq[sid]
        assert sent["low_confidence"] is False
        assert sent["alignment_confidence"] is not None
        assert sent["alignment_confidence"] >= 0.85


def test_mismatched_sentence_counts_align_and_flag_low_confidence_then_patch_clears(
    isolated_env: tuple[Settings, TestClient],
) -> None:
    _, client = isolated_env
    paper_id = client.post("/api/papers/load-sample").json()["paper"]["id"]
    detail_before = client.get(f"/api/papers/{paper_id}").json()
    paragraphs, expected_by_seq = _build_sample_paragraph_chinese(detail_before)

    # Modify two paragraphs realistically:
    # 1) Paragraph 2 (S005, S006, S007): AI merges S005 + S006 into ONE Chinese sentence (3 en vs 2 zh).
    merged_s5_s6 = (
        expected_by_seq["S005"].rstrip("。")
        + "，而"
        + expected_by_seq["S006"]
    )
    paragraphs_mod = list(paragraphs)
    paragraphs_mod[2] = merged_s5_s6 + expected_by_seq["S007"]

    # 2) Paragraph 8 (S017, S018, S019): AI splits S017 into TWO Chinese sentences (3 en vs 4 zh).
    split_s17 = (
        "如图 1 所示，在整个 400 nm 近红外带宽内仿真得到的焦距紧密稳定在 48.0 μm 附近。"
        "同时其相对焦移始终低于 1.8%。"
    )
    paragraphs_mod[8] = split_s17 + expected_by_seq["S018"] + expected_by_seq["S019"]

    resp = client.post(
        f"/api/papers/{paper_id}/import-translation",
        json={"content": "\n\n".join(paragraphs_mod)},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["alignment_mode"] == "heuristic"
    assert body["updated_count"] == 26
    assert body["missing_seq_ids"] == []

    low_ids = body["low_confidence_seq_ids"]
    # Merged pair S005 & S006 and split sentence S017 MUST be flagged low_confidence.
    assert "S005" in low_ids
    assert "S006" in low_ids
    assert "S017" in low_ids
    # Must be sorted in paper sentence order.
    seq_order = [s["seq_id"] for s in detail_before["sentences"]]
    assert low_ids == sorted(low_ids, key=lambda sid: seq_order.index(sid))
    assert any("置信度较低" in w and "标黄" in w for w in body["warnings"])

    detail_after = client.get(f"/api/papers/{paper_id}").json()
    by_seq = {s["seq_id"]: s for s in detail_after["sentences"]}

    # No avalanche drift: surrounding sentences stay accurately aligned & high confidence!
    assert by_seq["S007"]["translated_text"] == expected_by_seq["S007"]
    assert by_seq["S007"]["low_confidence"] is False
    assert by_seq["S018"]["translated_text"] == expected_by_seq["S018"]
    assert by_seq["S018"]["low_confidence"] is False
    assert by_seq["S019"]["translated_text"] == expected_by_seq["S019"]
    assert by_seq["S019"]["low_confidence"] is False
    assert by_seq["S026"]["translated_text"] == expected_by_seq["S026"]
    assert by_seq["S026"]["low_confidence"] is False

    # S017 absorbed both split Chinese sentences cleanly.
    assert "48.0 μm" in by_seq["S017"]["translated_text"]
    assert "1.8%" in by_seq["S017"]["translated_text"]
    assert by_seq["S017"]["low_confidence"] is True
    assert by_seq["S017"]["alignment_confidence"] < 0.65

    # Patching ONLY is_revealed must preserve low_confidence flag.
    reveal_patch = client.patch(
        f"/api/papers/{paper_id}/sentences/S005",
        json={"is_revealed": True},
    )
    assert reveal_patch.status_code == 200
    assert reveal_patch.json()["sentence"]["low_confidence"] is True

    # User manual edit on translated_text automatically clears low_confidence -> 1.0 / False.
    manual_patch = client.patch(
        f"/api/papers/{paper_id}/sentences/S005",
        json={"translated_text": expected_by_seq["S005"]},
    )
    assert manual_patch.status_code == 200
    patched = manual_patch.json()["sentence"]
    assert patched["translated_text"] == expected_by_seq["S005"]
    assert patched["translation_source"] == "manual"
    assert patched["alignment_confidence"] == pytest.approx(1.0)
    assert patched["low_confidence"] is False

    # Re-importing exact [S001] translation for S006 also resets confidence to 1.0 / False.
    fix_indexed = client.post(
        f"/api/papers/{paper_id}/import-translation",
        json={"content": f"[S006] {expected_by_seq['S006']}\n"},
    )
    assert fix_indexed.status_code == 200
    assert fix_indexed.json()["alignment_mode"] == "indexed"
    detail_fixed = client.get(f"/api/papers/{paper_id}").json()
    by_seq_fixed = {s["seq_id"]: s for s in detail_fixed["sentences"]}
    assert by_seq_fixed["S006"]["alignment_confidence"] == pytest.approx(1.0)
    assert by_seq_fixed["S006"]["low_confidence"] is False
    # Untouched S017 still stays low_confidence.
    assert by_seq_fixed["S017"]["low_confidence"] is True


def test_single_giant_paragraph_degrades_to_global_sequence_alignment_with_anchors(
    isolated_env: tuple[Settings, TestClient],
) -> None:
    _, client = isolated_env
    paper_id = client.post("/api/papers/load-sample").json()["paper"]["id"]
    detail_before = client.get(f"/api/papers/{paper_id}").json()
    paragraphs, expected_by_seq = _build_sample_paragraph_chinese(detail_before)

    # Concatenate ALL 26 Chinese sentences into one giant single-line block with ZERO newlines.
    giant_block = "".join(paragraphs)
    assert "\n" not in giant_block

    resp = client.post(
        f"/api/papers/{paper_id}/import-translation",
        json={"content": giant_block},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["alignment_mode"] == "heuristic"
    assert body["updated_count"] == 26
    assert body["missing_seq_ids"] == []
    assert any("全文序列" in w for w in body["warnings"])

    detail_after = client.get(f"/api/papers/{paper_id}").json()
    by_seq = {s["seq_id"]: s for s in detail_after["sentences"]}
    for sid, expected_zh in expected_by_seq.items():
        assert by_seq[sid]["translated_text"] == expected_zh

    # Key numeric/figure anchor sentences stay high confidence.
    for anchor_sid in ("S003", "S004", "S016", "S017", "S018", "S021"):
        assert by_seq[anchor_sid]["low_confidence"] is False
        assert by_seq[anchor_sid]["alignment_confidence"] >= 0.80


def test_fuzzy_paragraph_count_and_partial_unindexed_alignment() -> None:
    # Build synthetic 4-paragraph (6-sentence) paper to verify fuzzy paragraph DP (merged para) & partial paste.
    sentences = [
        SentenceItem(
            id="1", paper_id="p", block_id="b1", seq_id="S001", page_num=1,
            source_text="Optical metasurfaces manipulate light at subwavelength scales across 1200 nm to 1600 nm.",
        ),
        SentenceItem(
            id="2", paper_id="p", block_id="b1", seq_id="S002", page_num=1,
            source_text="The focusing efficiency reaches 74.2% at a numerical aperture of 0.45.",
        ),
        SentenceItem(
            id="3", paper_id="p", block_id="b2", seq_id="S003", page_num=1,
            source_text="Full-wave FDTD simulations validate the wideband dispersion profile.",
        ),
        SentenceItem(
            id="4", paper_id="p", block_id="b3", seq_id="S004", page_num=1,
            source_text="As shown in Fig. 1, the focal length remains stable at 48.0 um with shift below 1.8%.",
        ),
        SentenceItem(
            id="5", paper_id="p", block_id="b4", seq_id="S005", page_num=1,
            source_text="In summary, the compact silicon metalens suppresses chromatic aberration.",
        ),
        SentenceItem(
            id="6", paper_id="p", block_id="b4", seq_id="S006", page_num=1,
            source_text="This design enables practical near-infrared imaging cameras with 88% transmittance.",
        ),
    ]

    # Case 1: AI merged English paragraphs b2 + b3 into one Chinese paragraph (4 en paras vs 3 zh paras).
    fuzzy_zh = (
        "光学超表面可在 1200 nm 至 1600 nm 的亚波长尺度上调控光场。"
        "在数值孔径 0.45 下，聚焦效率达到 74.2%。\n\n"
        "全波 FDTD 仿真验证了宽带色散分布。"
        "如图 1 所示，焦距稳定在 48.0 μm 且焦移低于 1.8%。\n\n"
        "综上所述，紧凑型硅超透镜抑制了色差。"
        "该设计使透射率达 88% 的实用化近红外成像相机成为可能。"
    )
    res_fuzzy = align_translation_content(fuzzy_zh, sentences)
    assert res_fuzzy.alignment_mode == "heuristic"
    assert len(res_fuzzy.translations) == 6
    assert "1200 nm" in res_fuzzy.translations["S001"]
    assert "74.2%" in res_fuzzy.translations["S002"]
    assert "FDTD" in res_fuzzy.translations["S003"]
    assert "48.0 μm" in res_fuzzy.translations["S004"]
    assert "色差" in res_fuzzy.translations["S005"]
    assert "88%" in res_fuzzy.translations["S006"]

    # Case 2: Partial un-indexed paste (only first 2 sentences translated).
    partial_zh = (
        "光学超表面可在 1200 nm 至 1600 nm 的亚波长尺度上调控光场。"
        "在数值孔径 0.45 下，聚焦效率达到 74.2%。"
    )
    res_partial = align_translation_content(partial_zh, sentences)
    assert res_partial.alignment_mode == "heuristic"
    assert set(res_partial.translations.keys()) == {"S001", "S002"}
    assert res_partial.missing_seq_ids == ["S003", "S004", "S005", "S006"]

    # Case 3: Severe length imbalance triggers low_confidence even in 1-to-1 alignment.
    imbalanced_zh = (
        "超表面。\n"  # Way too short (< 0.55 ratio)
        "在数值孔径 0.45 下，聚焦效率达到 74.2%。\n\n"
        "全波 FDTD 仿真验证了宽带色散分布。\n\n"
        "如图 1 所示，焦距稳定在 48.0 μm 且焦移低于 1.8%。\n\n"
        "综上所述，紧凑型硅超透镜抑制了色差。"
        "该设计使透射率达 88% 的实用化近红外成像相机成为可能。"
    )
    res_imb = align_translation_content(imbalanced_zh, sentences)
    assert res_imb.alignment_mode == "heuristic"
    assert "S001" in res_imb.low_confidence_seq_ids
    assert res_imb.confidences["S001"] < 0.65


def test_file_upload_and_watcher_auto_import_unindexed_chinese(
    isolated_env: tuple[Settings, TestClient],
) -> None:
    settings, client = isolated_env
    paper_id = client.post("/api/papers/load-sample").json()["paper"]["id"]
    detail_before = client.get(f"/api/papers/{paper_id}").json()
    paragraphs, expected_by_seq = _build_sample_paragraph_chinese(detail_before)

    # 1. File upload endpoint (import-translation-file) with un-indexed pure Chinese .txt file
    raw_file_bytes = "\n\n".join(paragraphs).encode("utf-8")
    upload_resp = client.post(
        f"/api/papers/{paper_id}/import-translation-file",
        files={"file": ("pure_chinese_translation.txt", raw_file_bytes, "text/plain")},
    )
    assert upload_resp.status_code == 200
    up_body = upload_resp.json()
    assert up_body["alignment_mode"] == "heuristic"
    assert up_body["updated_count"] == 26
    assert up_body["missing_seq_ids"] == []
    assert up_body["low_confidence_seq_ids"] == []

    # 2. Watchdog auto-import from workspace_exchange/translated/ with un-indexed pure Chinese + merged sentence
    paragraphs_watch = list(paragraphs)
    paragraphs_watch[11] = expected_by_seq["S025"].rstrip("。") + "，" + expected_by_seq["S026"]

    short_id = paper_id.replace("-", "")[:8]
    watched_file = settings.translated_dir / f"sample_{short_id}_plain_zh.md"
    watched_file.write_text(
        f"<!-- paper_id: {paper_id} -->\n\n" + "\n\n".join(paragraphs_watch),
        encoding="utf-8",
    )

    status_data: dict[str, Any] = {}
    deadline = time.time() + 4.0
    while time.time() < deadline:
        status_resp = client.get(f"/api/papers/{paper_id}/exchange-status")
        assert status_resp.status_code == 200
        status_data = status_resp.json()
        if status_data["last_auto_imported_at"] is not None:
            break
        time.sleep(0.15)

    assert status_data["last_auto_imported_at"] is not None
    summary = status_data["last_import_summary"]
    assert summary["alignment_mode"] == "heuristic"
    assert summary["updated_count"] == 26
    assert "S025" in summary["low_confidence_seq_ids"]
    assert "S026" in summary["low_confidence_seq_ids"]

    detail_after = client.get(f"/api/papers/{paper_id}").json()
    by_seq = {s["seq_id"]: s for s in detail_after["sentences"]}
    assert by_seq["S025"]["low_confidence"] is True
    assert by_seq["S026"]["low_confidence"] is True
    assert by_seq["S001"]["low_confidence"] is False


def test_empty_non_chinese_and_wrong_indexed_content_do_not_corrupt_translations(
    isolated_env: tuple[Settings, TestClient],
) -> None:
    _, client = isolated_env
    paper_id = client.post("/api/papers/load-sample").json()["paper"]["id"]

    # 1. Empty / whitespace input
    r_empty = client.post(
        f"/api/papers/{paper_id}/import-translation",
        json={"content": "   \n\n  "},
    )
    assert r_empty.status_code == 200
    assert r_empty.json()["updated_count"] == 0
    assert r_empty.json()["alignment_mode"] == "indexed"
    assert len(r_empty.json()["warnings"]) >= 1

    # 2. Pure English gibberish (no [S001], no CJK)
    r_en = client.post(
        f"/api/papers/{paper_id}/import-translation",
        json={"content": "Just some random English sentences without any Chinese translation."},
    )
    assert r_en.status_code == 200
    assert r_en.json()["updated_count"] == 0
    assert r_en.json()["alignment_mode"] == "indexed"
    assert any("有效中文" in w for w in r_en.json()["warnings"])

    # 3. Wrong paper [S999] indexed line must NOT accidentally fall back to heuristic alignment
    r_wrong_idx = client.post(
        f"/api/papers/{paper_id}/import-translation",
        json={"content": "[S999] 这是另一篇论文的译文句子。"},
    )
    assert r_wrong_idx.status_code == 200
    assert r_wrong_idx.json()["updated_count"] == 0
    assert r_wrong_idx.json()["alignment_mode"] == "indexed"
    assert any("S999" in w for w in r_wrong_idx.json()["warnings"])


def test_half_paper_unindexed_alignment_does_not_stretch_across_full_paper(
    isolated_env: tuple[Settings, TestClient],
) -> None:
    _, client = isolated_env
    paper_id = client.post("/api/papers/load-sample").json()["paper"]["id"]
    detail = client.get(f"/api/papers/{paper_id}").json()
    paragraphs, expected_by_seq = _build_sample_paragraph_chinese(detail)

    # Paste ONLY the first 6 of 12 paragraphs (exact 50% = 13 of 26 sentences).
    half_content = "\n\n".join(paragraphs[:6])
    resp = client.post(
        f"/api/papers/{paper_id}/import-translation",
        json={"content": half_content},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["alignment_mode"] == "heuristic"
    assert body["updated_count"] == 13
    assert len(body["missing_seq_ids"]) == 13
    assert body["low_confidence_seq_ids"] == []

    detail_after = client.get(f"/api/papers/{paper_id}").json()
    by_seq = {s["seq_id"]: s for s in detail_after["sentences"]}
    for idx in range(1, 14):
        sid = f"S{idx:03d}"
        assert by_seq[sid]["translated_text"] == expected_by_seq[sid]
        assert by_seq[sid]["low_confidence"] is False
    for idx in range(14, 27):
        sid = f"S{idx:03d}"
        assert by_seq[sid]["translated_text"] is None

    # Also test single-block half-paper paste (first 12 sentences with zero paragraph breaks).
    first_12_giant = "".join(expected_by_seq[f"S{idx:03d}"] for idx in range(1, 13))
    resp_12 = client.post(
        f"/api/papers/{paper_id}/import-translation",
        json={"content": first_12_giant},
    )
    assert resp_12.status_code == 200
    body_12 = resp_12.json()
    assert body_12["alignment_mode"] == "heuristic"
    assert body_12["updated_count"] == 12
    assert len(body_12["missing_seq_ids"]) == 14
    assert body_12["low_confidence_seq_ids"] == []


def test_large_scale_half_paper_and_extreme_comma_only_performance_and_no_recursion_error() -> None:
    # Build a synthetic 400-sentence (80-paragraph x 5 sentences) academic paper.
    sentences_400: list[SentenceItem] = []
    zh_paras_80: list[str] = []
    for p_idx in range(80):
        para_zh_sents: list[str] = []
        for s_offset in range(5):
            idx = p_idx * 5 + s_offset + 1
            wl = 1000 + idx * 2
            eff = 50.0 + (idx % 45) + 0.2
            sentences_400.append(
                SentenceItem(
                    id=f"id-{idx}",
                    paper_id="perf-paper",
                    block_id=f"blk-{p_idx}",
                    seq_id=f"S{idx:03d}",
                    page_num=(p_idx // 10) + 1,
                    source_text=(
                        f"The resonant dielectric waveguide mode at {wl} nm achieves a transmission "
                        f"efficiency of {eff:.1f}% across the measured optical bandwidth in Fig. {idx}."
                    ),
                )
            )
            para_zh_sents.append(
                f"如图 {idx} 所示，在 {wl} nm 处的谐振电介质波导模式在实测光学带宽内实现了 {eff:.1f}% 的透射效率。"
            )
        zh_paras_80.append("".join(para_zh_sents))

    # 1. Half-paper (40/80 paragraphs = 200/400 sentences) paragraphed paste: fast, exact 200 aligned, 0 low_conf.
    t0 = time.perf_counter()
    res_half_para = align_translation_content("\n\n".join(zh_paras_80[:40]), sentences_400)
    elapsed_half_para_ms = (time.perf_counter() - t0) * 1000.0
    assert res_half_para.alignment_mode == "heuristic"
    assert len(res_half_para.translations) == 200
    assert len(res_half_para.missing_seq_ids) == 200
    assert res_half_para.low_confidence_seq_ids == []
    assert elapsed_half_para_ms < 250.0

    # 2. Half-paper (200/400 sentences) as ONE giant un-paragraphed block: banded partial DP stays fast & accurate.
    t1 = time.perf_counter()
    res_half_giant = align_translation_content("".join(zh_paras_80[:40]), sentences_400)
    elapsed_half_giant_ms = (time.perf_counter() - t1) * 1000.0
    assert res_half_giant.alignment_mode == "heuristic"
    assert len(res_half_giant.translations) == 200
    assert len(res_half_giant.missing_seq_ids) == 200
    assert res_half_giant.low_confidence_seq_ids == []
    assert elapsed_half_giant_ms < 500.0

    # 3. Extreme 350-sentence comma-only input (ZERO periods -> forces iterative splitter on k=350): < 100ms!
    sentences_350 = sentences_400[:350]
    comma_only_350 = "，".join(
        f"如图 {i} 所示，在 {1000 + i * 2} nm 处的谐振波导模式在实测带宽内实现了 {50.0 + (i % 45) + 0.2:.1f}% 的透射效率"
        for i in range(1, 351)
    )
    t2 = time.perf_counter()
    res_comma_350 = align_translation_content(comma_only_350, sentences_350)
    elapsed_comma_350_ms = (time.perf_counter() - t2) * 1000.0
    assert res_comma_350.alignment_mode == "heuristic"
    assert len(res_comma_350.translations) == 350
    assert len(res_comma_350.low_confidence_seq_ids) == 350
    assert elapsed_comma_350_ms < 100.0

    # 4. 1100-sentence comma-only input (> default Python recursion limit 1000): ZERO RecursionError!
    sentences_1100 = [
        SentenceItem(
            id=f"rec-{i}",
            paper_id="rec-paper",
            block_id="blk-0",
            seq_id=f"S{i:04d}",
            page_num=1,
            source_text=f"Mode {i} exhibits low insertion loss at {1100 + i} nm.",
        )
        for i in range(1, 1101)
    ]
    comma_only_1100 = "，".join(
        f"模式 {i} 在 {1100 + i} nm 处表现出较低的插入损耗"
        for i in range(1, 1101)
    )
    t3 = time.perf_counter()
    res_1100 = align_translation_content(comma_only_1100, sentences_1100)
    elapsed_1100_ms = (time.perf_counter() - t3) * 1000.0
    assert res_1100.alignment_mode == "heuristic"
    assert len(res_1100.translations) == 1100
    assert elapsed_1100_ms < 350.0

