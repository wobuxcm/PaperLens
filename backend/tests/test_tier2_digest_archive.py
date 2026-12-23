"""Comprehensive offline tests for Tier-2 Feature D (Obsidian/Markdown Study Archive Export)
and Feature E (30-Second Structured Paper Digest Card + SQLite cache + AI hallucination guard).
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from urllib.parse import quote

import httpx
import pymupdf
import pytest
from fastapi.testclient import TestClient

from app.config import build_settings
from app.main import create_app
from app.storage import research as research_storage

MODEL = "digest-mock-model"
SERVER_KEY = "sk-test-only-digest-server-secret"
CUSTOM_KEY = "sk-test-only-digest-custom-secret"


def _build_optics_pdf() -> bytes:
    """Create a synthetic 3-page STEM PDF with sections, figures, equations, acronyms & references."""
    with pymupdf.open() as doc:
        doc.set_metadata({"title": "Multi-Wavelength Polarization 3D Imaging"})

        # Page 1: Title, Abstract & 1. Introduction
        p1 = doc.new_page(width=612, height=792)
        p1.insert_text((54, 42), "Optics Express Vol. 34, No. 10 (2026)", fontsize=8)
        p1.insert_text((54, 72), "Multi-Wavelength Polarization 3D Imaging", fontsize=17, fontname="hebo")
        p1.insert_text((54, 108), "1. Introduction", fontsize=13, fontname="hebo")
        p1.insert_text(
            (54, 134),
            "Conventional depth cameras inevitably suffer from severe specular reflections and struggle with dark surfaces.",
            fontsize=10.5,
        )
        p1.insert_text(
            (54, 158),
            "However, existing structured light systems cannot simultaneously preserve target color and geometry.",
            fontsize=10.5,
        )
        p1.insert_text(
            (54, 184),
            "We propose a synergistic multi-wavelength polarization framework with",
            fontsize=10.5,
        )
        p1.insert_text(
            (54, 198),
            "Degree of Linear Polarization (DoLP) for 3D imaging.",
            fontsize=10.5,
        )
        p1.insert_text(
            (54, 224),
            "Unlike prior methods, our novel architecture enables imperceptible",
            fontsize=10.5,
        )
        p1.insert_text(
            (54, 238),
            "fringe projection without sacrificing RGB color fidelity.",
            fontsize=10.5,
        )
        p1.insert_text((54, 760), "1", fontsize=8)

        # Page 2: 2. Method & Equations & Figure
        p2 = doc.new_page(width=612, height=792)
        p2.insert_text((54, 42), "Optics Express Vol. 34, No. 10 (2026)", fontsize=8)
        p2.insert_text((54, 76), "2. Method", fontsize=13, fontname="hebo")
        p2.insert_text(
            (54, 106),
            "We employ a four-element Stokes vector, denoted as S, and Time-of-Flight (ToF) calibration in our system.",
            fontsize=10.5,
        )
        p2.insert_text(
            (54, 132),
            "The phase retrieval algorithm integrates a polarization camera where M represents the Mueller matrix.",
            fontsize=10.5,
        )
        p2.insert_text((54, 168), "S_out = M * S_in + N_noise    (1)", fontsize=11)
        p2.insert_text(
            (54, 206),
            "Fig. 1. Schematic overview of the multi-wavelength polarization 3D imaging optical setup.",
            fontsize=10,
        )
        p2.insert_text((54, 760), "2", fontsize=8)

        # Page 3: 3. Experiments and Conclusion + References
        p3 = doc.new_page(width=612, height=792)
        p3.insert_text((54, 42), "Optics Express Vol. 34, No. 10 (2026)", fontsize=8)
        p3.insert_text((54, 76), "3. Experiments and Conclusion", fontsize=13, fontname="hebo")
        p3.insert_text(
            (54, 106),
            "Experimental results demonstrate that our method achieves an RMSE of 0.14 mm and improves accuracy by 38.5% at 60 fps.",
            fontsize=10.5,
        )
        p3.insert_text(
            (54, 132),
            "Measured PSNR reaches 41.2 dB across reflective metallic targets at 532 nm.",
            fontsize=10.5,
        )
        p3.insert_text(
            (54, 160),
            "Fig. 2. Quantitative depth RMSE comparison under high dynamic range illumination.",
            fontsize=10,
        )
        p3.insert_text(
            (54, 192),
            "One limitation of our current prototype is the calibration trade-off under extreme outdoor ambient light.",
            fontsize=10.5,
        )
        p3.insert_text(
            (54, 218),
            "Future work will focus on relaxing the single-bounce reflection assumption for real-time handheld scanning.",
            fontsize=10.5,
        )
        p3.insert_text((54, 260), "References", fontsize=13, fontname="hebo")
        p3.insert_text(
            (54, 286),
            "[1] J. Smith, ReferenceOnlyTitle with FakeMetric 99.9% and ReferenceAcronym (RFA), Opt. Lett. 48, 12 (2023).",
            fontsize=9.5,
        )
        p3.insert_text((54, 760), "3", fontsize=8)

        return doc.tobytes()


class _MockAiWire:
    def __init__(self) -> None:
        self.calls: list[httpx.Request] = []
        self.reply: str = ""
        self.failure: str | None = None

    def handle(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request)
        if self.failure == "timeout":
            raise httpx.ReadTimeout(f"upstream timeout {SERVER_KEY} {CUSTOM_KEY}", request=request)
        if self.failure == "http_500":
            return httpx.Response(500, json={"error": f"secret leak {SERVER_KEY} {CUSTOM_KEY}"})
        if self.failure == "malformed_json":
            return httpx.Response(
                200,
                json={"choices": [{"message": {"content": f"not json {SERVER_KEY}"}, "finish_reason": "stop"}]},
            )
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": self.reply}, "finish_reason": "stop"}]},
        )


@pytest.fixture()
def workspace(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    for key in list(os.environ):
        if key.startswith("PAPERLENS_") or key == "DASHSCOPE_API_KEY":
            monkeypatch.delenv(key)
    monkeypatch.setenv("PAPERLENS_LLM_API_KEY", SERVER_KEY)
    monkeypatch.setenv("PAPERLENS_LLM_BASE_URL", "https://digest-model.invalid/v1/")
    monkeypatch.setenv("PAPERLENS_LLM_MODEL", MODEL)

    wire = _MockAiWire()
    real_async_client = httpx.AsyncClient

    def mock_async_client(**kwargs):
        kwargs.update(transport=httpx.MockTransport(wire.handle), trust_env=False)
        return real_async_client(**kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", mock_async_client)

    settings = build_settings(
        project_root=tmp_path,
        data_dir=tmp_path / "data",
        exchange_dir=tmp_path / "exchange",
        db_path=tmp_path / "data" / "tier2_test.db",
        zotero_dir=tmp_path / "zotero_unused",
        env_file=tmp_path / "empty.env",
        host="127.0.0.1",
    )
    app = create_app(settings, enable_watcher=False)
    with TestClient(app) as client:
        upload = client.post(
            "/api/papers/upload",
            files={"file": ("multi_pol_3d.pdf", _build_optics_pdf(), "application/pdf")},
        )
        assert upload.status_code == 200, upload.text
        paper_id = upload.json()["paper"]["id"]
        assert wire.calls == []
        yield client, app.state.db, wire, paper_id


# ----------------------------------------------------------------------
# Feature E: 30-Second Local Digest + SQLite Cache Tests
# ----------------------------------------------------------------------
def test_local_digest_extraction_and_sqlite_caching(workspace) -> None:
    client, db, wire, paper_id = workspace

    # Add Chinese translation to a couple of body sentences to verify Chinese preference + English quote
    detail = client.get(f"/api/papers/{paper_id}").raise_for_status().json()
    sents = detail["sentences"]
    sent_method = next(s for s in sents if "synergistic multi-wavelength polarization" in s["source_text"])
    sent_metrics = next(s for s in sents if "0.14 mm" in s["source_text"])
    client.patch(
        f"/api/papers/{paper_id}/sentences/{sent_method['seq_id']}",
        json={"translated_text": "本文提出一种基于线偏振度（DoLP）的协同多波长偏振三维重建框架。"},
    ).raise_for_status()
    client.patch(
        f"/api/papers/{paper_id}/sentences/{sent_metrics['seq_id']}",
        json={"translated_text": "实验表明该方法在 60 fps 下实现 0.14 mm 的 RMSE，并将精度提升 38.5%。"},
    ).raise_for_status()

    # 1st GET -> computes local 0-token digest & persists to SQLite (cached=False)
    r1 = client.get(f"/api/papers/{paper_id}/digest")
    assert r1.status_code == 200, r1.text
    d1 = r1.json()
    assert wire.calls == []  # Strictly 0-token local!
    assert d1["paper_id"] == paper_id
    assert d1["mode"] == "local"
    assert d1["model"] == ""
    assert d1["cached"] is False
    assert d1["one_liner"]
    assert d1["updated_at"]

    # Stats populated cleanly
    assert d1["stats"]["pages"] == 3
    assert d1["stats"]["figures"] >= 2
    assert d1["stats"]["equations"] >= 1
    assert d1["stats"]["symbols"] >= 2

    # All 5 sections present in exact contract order
    section_keys = [s["key"] for s in d1["sections"]]
    assert section_keys == ["problem", "method", "innovation", "metrics", "limitations"]
    by_key = {s["key"]: s for s in d1["sections"]}
    assert by_key["problem"]["title"] == "痛点与背景"
    assert by_key["method"]["title"] == "核心方法"
    assert by_key["innovation"]["title"] == "主要创新"
    assert by_key["metrics"]["title"] == "关键指标与结果"
    assert by_key["limitations"]["title"] == "局限与展望"

    # Every section extracted grounded bullets, none from References or running headers, no repeated seq_id across sections
    seen_seqs: set[str] = set()
    real_sent_map = {s["seq_id"]: s for s in sents}
    for key in section_keys:
        bullets = by_key[key]["bullets"]
        assert len(bullets) >= 1, f"Section {key} unexpectedly empty"
        for b in bullets:
            assert b["seq_id"] in real_sent_map
            assert b["page_num"] == real_sent_map[b["seq_id"]]["page_num"]
            assert b["block_id"] == real_sent_map[b["seq_id"]]["block_id"]
            assert b["quote"]
            assert "ReferenceOnlyTitle" not in b["text"]
            assert "FakeMetric" not in b["text"]
            assert b["seq_id"] not in seen_seqs, f"Duplicate seq_id {b['seq_id']} across sections"
            seen_seqs.add(b["seq_id"])

    # Translated Chinese text preferred over raw English for translated sentences
    method_texts = " ".join(b["text"] for b in by_key["method"]["bullets"])
    metrics_texts = " ".join(b["text"] for b in by_key["metrics"]["bullets"])
    assert "协同多波长偏振" in method_texts or "协同多波长偏振" in d1["one_liner"]
    assert "0.14 mm" in metrics_texts and "38.5%" in metrics_texts

    # 2nd GET -> returns cached=True directly from SQLite
    r2 = client.get(f"/api/papers/{paper_id}/digest")
    assert r2.status_code == 200
    d2 = r2.json()
    assert d2["cached"] is True
    assert d2["one_liner"] == d1["one_liner"]
    assert d2["sections"] == d1["sections"]
    assert d2["updated_at"] == d1["updated_at"]
    assert wire.calls == []

    # POST without force_refresh and without use_ai -> returns cached=True
    r_post_cached = client.post(
        f"/api/papers/{paper_id}/digest",
        json={"use_ai": False, "force_refresh": False},
    )
    assert r_post_cached.status_code == 200
    assert r_post_cached.json()["cached"] is True

    # POST with force_refresh=True recomputes & overwrites SQLite cache (cached=False)
    r_post_refresh = client.post(
        f"/api/papers/{paper_id}/digest",
        json={"use_ai": False, "force_refresh": True},
    )
    assert r_post_refresh.status_code == 200
    assert r_post_refresh.json()["cached"] is False
    assert wire.calls == []

    # Corrupted payload_json in paper_digests is gracefully ignored (returns None -> recomputes cleanly)
    with db.connect() as conn:
        conn.execute(
            "UPDATE paper_digests SET payload_json = ? WHERE paper_id = ?",
            ("{not-valid-json", paper_id),
        )
    assert research_storage.get_paper_digest(db, paper_id) is None
    r_recover = client.get(f"/api/papers/{paper_id}/digest")
    assert r_recover.status_code == 200
    assert r_recover.json()["cached"] is False

    # Missing paper -> 404
    assert client.get("/api/papers/no-such-paper/digest").status_code == 404
    assert client.post("/api/papers/no-such-paper/digest", json={"use_ai": False}).status_code == 404


# ----------------------------------------------------------------------
# Feature E: Opt-in AI Refinement, Hallucination Guard & 0-Leakage Tests
# ----------------------------------------------------------------------
def test_ai_digest_grounding_hallucination_guard_and_error_safety(workspace, caplog) -> None:
    client, _db, wire, paper_id = workspace

    detail = client.get(f"/api/papers/{paper_id}").raise_for_status().json()
    sents = detail["sentences"]
    prob_sent = next(s for s in sents if "specular reflections" in s["source_text"])
    method_sent = next(s for s in sents if "synergistic multi-wavelength" in s["source_text"])
    metrics_sent = next(s for s in sents if "0.14 mm" in s["source_text"])

    # Mock AI returns:
    # - Valid seq_ids for problem/method/metrics
    # - A fabricated seq_id "S99999" (plus a spoofed page_num=99) in innovation -> MUST be stripped!
    # - Empty limitations list -> MUST fall back cleanly to local limitations bullets!
    wire.reply = json.dumps(
        {
            "one_liner": "本文提出多波长偏振三维重建框架，在抑制高光反射的同时保留目标彩色保真度。",
            "sections": {
                "problem": [
                    {"text": "传统深度相机易受镜面高光与暗表面干扰。", "seq_id": prob_sent["seq_id"]}
                ],
                "method": [
                    {"text": "构建基于线偏振度 DoLP 的协同多波长偏振重建框架。", "seq_id": method_sent["seq_id"]}
                ],
                "innovation": [
                    {
                        "text": "无感条纹投影兼顾彩色保真与几何精度（此条含伪造锚点）。",
                        "seq_id": "S99999",
                        "page_num": 99,
                    }
                ],
                "metrics": [
                    {"text": "60 fps 下深度 RMSE 为 0.14 mm，精度提升 38.5%。", "seq_id": metrics_sent["seq_id"]}
                ],
                "limitations": [],
            },
        },
        ensure_ascii=False,
    )

    r_ai = client.post(
        f"/api/papers/{paper_id}/digest",
        json={"use_ai": True, "force_refresh": True},
    )
    assert r_ai.status_code == 200, r_ai.text
    assert len(wire.calls) == 1

    # Verify prompt sent compact body candidates and excluded References
    sent_payload = json.loads(wire.calls[0].content)
    user_msg = sent_payload["messages"][1]["content"]
    assert f"[{prob_sent['seq_id']} | P.{prob_sent['page_num']}]" in user_msg
    assert "ReferenceOnlyTitle" not in user_msg
    assert SERVER_KEY.encode() not in wire.calls[0].content

    data = r_ai.json()
    assert data["mode"] == "ai"
    assert data["model"] == MODEL
    assert data["cached"] is False
    assert "多波长偏振三维重建框架" in data["one_liner"]

    by_key = {s["key"]: s for s in data["sections"]}

    # Real seq_id -> strictly bound to real page_num, seq_id, block_id, quote
    p_bullet = by_key["problem"]["bullets"][0]
    assert p_bullet["seq_id"] == prob_sent["seq_id"]
    assert p_bullet["page_num"] == prob_sent["page_num"]
    assert p_bullet["block_id"] == prob_sent["block_id"]
    assert "specular reflections" in p_bullet["quote"]

    m_bullet = by_key["metrics"]["bullets"][0]
    assert m_bullet["seq_id"] == metrics_sent["seq_id"]
    assert m_bullet["page_num"] == metrics_sent["page_num"]
    assert m_bullet["block_id"] == metrics_sent["block_id"]

    # Fabricated seq_id "S99999" -> MUST have seq_id/page_num/block_id cleared to None & quote=""
    innov_bullet = by_key["innovation"]["bullets"][0]
    assert "无感条纹投影" in innov_bullet["text"]
    assert innov_bullet["seq_id"] is None
    assert innov_bullet["page_num"] is None
    assert innov_bullet["block_id"] is None
    assert innov_bullet["quote"] == ""

    # Empty AI section -> cleanly falls back to local grounded bullets
    assert len(by_key["limitations"]["bullets"]) >= 1
    assert by_key["limitations"]["bullets"][0]["page_num"] == 3
    assert by_key["limitations"]["bullets"][0]["seq_id"] is not None

    # Subsequent GET returns cached AI digest directly (0 extra API calls!)
    r_cached = client.get(f"/api/papers/{paper_id}/digest")
    assert r_cached.status_code == 200
    assert r_cached.json()["cached"] is True
    assert r_cached.json()["mode"] == "ai"
    assert len(wire.calls) == 1

    # Upstream AI failures -> HTTP 502 with ZERO API key or upstream body leakage, and existing cache preserved!
    for failure_kind in ("timeout", "http_500", "malformed_json"):
        wire.failure = failure_kind
        err = client.post(
            f"/api/papers/{paper_id}/digest",
            json={
                "use_ai": True,
                "force_refresh": True,
                "use_server_default": False,
                "base_url": "https://custom-digest.invalid/v1",
                "api_key": CUSTOM_KEY,
                "model": "custom-digest",
            },
        )
        assert err.status_code == 502, f"{failure_kind}: {err.status_code} {err.text}"
        assert err.json()["detail"]
        for sentinel in (SERVER_KEY, CUSTOM_KEY, "secret leak", "upstream timeout"):
            assert sentinel not in err.text
            assert sentinel not in caplog.text

    # Existing valid AI digest remains intact in SQLite after failed refresh
    still_good = client.get(f"/api/papers/{paper_id}/digest").raise_for_status().json()
    assert still_good["cached"] is True
    assert still_good["mode"] == "ai"


# ----------------------------------------------------------------------
# Feature D: Obsidian / Markdown Study Archive Export Tests (0 Token)
# ----------------------------------------------------------------------
def test_obsidian_archive_export_full_sections_and_download_headers(workspace) -> None:
    client, _db, wire, paper_id = workspace

    # 1. Set paper library metadata (group, tags, reading_status)
    client.put(
        f"/api/papers/{paper_id}/library",
        json={"group_name": "偏振三维重建", "tags": ["Optics", "DoLP", "3D"], "reading_status": "reading"},
    ).raise_for_status()

    # 2. Translate sentences for highlight translation matching and Chinese symbol defs
    detail = client.get(f"/api/papers/{paper_id}").raise_for_status().json()
    sents = detail["sentences"]
    s_intro = next(s for s in sents if "synergistic multi-wavelength polarization" in s["source_text"])
    s_method = next(s for s in sents if "four-element Stokes vector" in s["source_text"])
    s_exp = next(s for s in sents if "0.14 mm" in s["source_text"])

    client.patch(
        f"/api/papers/{paper_id}/sentences/{s_intro['seq_id']}",
        json={"translated_text": "本文提出采用线偏振度（DoLP）的协同多波长偏振框架。"},
    ).raise_for_status()
    client.patch(
        f"/api/papers/{paper_id}/sentences/{s_method['seq_id']}",
        json={"translated_text": "我们采用四元素斯托克斯矢量（记为 S）和飞行时间（ToF）标定。"},
    ).raise_for_status()
    client.patch(
        f"/api/papers/{paper_id}/sentences/{s_exp['seq_id']}",
        json={"translated_text": "实验结果表明该方法实现 0.14 mm 的 RMSE，并在 60 fps 下提升精度 38.5%。"},
    ).raise_for_status()

    # 3. Create highlights across different sections and colors
    hl1 = client.post(
        f"/api/papers/{paper_id}/highlights",
        json={
            "page_num": 1,
            "color": "yellow",
            "rects": [[0.08, 0.22, 0.85, 0.26]],
            "block_id": s_intro["block_id"],
            "quote_text": "synergistic multi-wavelength polarization framework",
            "note_text": "核心思想：多波长偏振协同去高光",
        },
    ).raise_for_status().json()

    hl2 = client.post(
        f"/api/papers/{paper_id}/highlights",
        json={
            "page_num": 2,
            "color": "green",
            "rects": [[0.08, 0.13, 0.85, 0.16]],
            "block_id": s_method["block_id"],
            "quote_text": "four-element Stokes vector, denoted as S",
            "note_text": "注意这里 Stokes 矢量与 Mueller 矩阵的标定顺序",
        },
    ).raise_for_status().json()

    hl3 = client.post(
        f"/api/papers/{paper_id}/highlights",
        json={
            "page_num": 3,
            "color": "red",
            "rects": [[0.08, 0.13, 0.85, 0.16]],
            "block_id": s_exp["block_id"],
            "quote_text": "achieves an RMSE of 0.14 mm and improves accuracy by 38.5%",
            "note_text": "需核对强环境光下的退化幅度",
        },
    ).raise_for_status().json()

    # 4. Write personal study notes containing internal <!-- hl:... --> comments
    raw_note = (
        f"- **[创新点 · P.1]** 偏振多波长框架兼顾彩色与深度 <!-- hl:{hl1['id']} -->\n"
        "  > 适合后续复现对比实验\n\n"
        f"- **[疑问 · P.3]** 户外强光下的鲁棒性有待验证 <!-- hl:{hl3['id']} -->\n"
        "- 个人总结：可借鉴其 DoLP 加权融合思路。"
    )
    client.put(f"/api/papers/{paper_id}/note", json={"content_md": raw_note}).raise_for_status()

    # 5. Export JSON archive (0 Token)
    res = client.get(f"/api/papers/{paper_id}/export-archive")
    assert res.status_code == 200, res.text
    assert wire.calls == []  # 100% local 0-token!
    payload = res.json()

    assert payload["paper_id"] == paper_id
    assert payload["filename"].endswith("-PaperLens-精读归档.md")
    md = payload["markdown"]
    stats = payload["stats"]

    assert stats["highlights_count"] == 3
    assert stats["symbols_count"] >= 2
    assert stats["figures_count"] >= 2
    assert stats["equations_count"] >= 1
    assert stats["has_digest"] is True
    assert stats["has_notes"] is True

    # Verify YAML frontmatter fields
    assert md.startswith("---\n")
    fm_end = md.index("\n---\n", 4)
    frontmatter = md[4:fm_end]
    for field in (
        'title: "Multi-Wavelength Polarization 3D Imaging"',
        f'paper_id: "{paper_id}"',
        'source_file: "multi_pol_3d.pdf"',
        "pages: 3",
        'reading_status: "reading"',
        'group: "偏振三维重建"',
        "tags:",
        '  - "Optics"',
        '  - "DoLP"',
        "translated_sentences: 3",
        "total_sentences:",
        "exported_at:",
        "tool: PaperLens",
    ):
        assert field in frontmatter, f"Missing frontmatter line: {field}"

    # Verify all required top-level Markdown sections
    assert "# Multi-Wavelength Polarization 3D Imaging" in md
    assert "## 30 秒结构化速览" in md
    assert "## 荧光高亮摘录（按章节）" in md
    assert "## 研读速记与个人笔记" in md
    assert "## 关键图表与公式索引" in md
    assert "## 本文符号与缩写速查" in md

    # Verify highlights are grouped by outline sections with color tags, quotes, matched Chinese translations & notes
    assert "### 1. Introduction" in md
    assert "### 2. Method" in md
    assert "### 3. Experiments and Conclusion" in md
    assert "**[重点 · P.1]**" in md
    assert "**[方法 · P.2]**" in md
    assert "**[疑问 · P.3]**" in md
    assert "synergistic multi-wavelength polarization framework" in md
    assert "本文提出采用线偏振度（DoLP）的协同多波长偏振框架。" in md
    assert "核心思想：多波长偏振协同去高光" in md
    assert "注意这里 Stokes 矢量与 Mueller 矩阵的标定顺序" in md
    assert "需核对强环境光下的退化幅度" in md

    # Verify internal <!-- hl:... --> comments are stripped while user notes remain intact
    assert "<!-- hl:" not in md
    assert hl1["id"] not in md
    assert hl2["id"] not in md
    assert hl3["id"] not in md
    assert "偏振多波长框架兼顾彩色与深度" in md
    assert "可借鉴其 DoLP 加权融合思路。" in md

    # Verify figures, equations & symbol table
    assert "**Fig. 1**" in md
    assert "**Fig. 2**" in md
    assert "**Eq. (1)**" in md
    assert "| 符号/缩写 | 类型 | 英文定义 | 中文释义 | 首现页 | 频次 |" in md
    assert "| `DoLP` | 缩写 | Degree of Linear Polarization | 线偏振度 | P.1 |" in md
    assert "| `ToF` | 缩写 | Time-of-Flight | 飞行时间 | P.2 |" in md
    assert "RFA" not in md  # Reference-only acronym excluded

    # 6. Verify ?download=true returns UTF-8 text/markdown with attachment filename*=UTF-8''...
    dl = client.get(f"/api/papers/{paper_id}/export-archive?download=true")
    assert dl.status_code == 200
    assert dl.headers["content-type"].startswith("text/markdown")
    cd = dl.headers["content-disposition"]
    assert cd.startswith("attachment;")
    assert f"filename*=UTF-8''{quote(payload['filename'])}" in cd
    assert dl.text == md
    assert wire.calls == []

    # 7. Missing paper -> 404
    assert client.get("/api/papers/missing-paper/export-archive").status_code == 404
    assert client.get("/api/papers/missing-paper/export-archive?download=true").status_code == 404


def test_digest_cascade_delete_and_minimal_paper_archive_sanitization(workspace) -> None:
    client, db, wire, paper_id = workspace

    # Compute digest so a row exists in paper_digests, then delete paper -> cascade cleans up
    assert client.get(f"/api/papers/{paper_id}/digest").status_code == 200
    assert research_storage.get_paper_digest(db, paper_id) is not None
    assert client.delete(f"/api/papers/{paper_id}").status_code == 200
    assert research_storage.get_paper_digest(db, paper_id) is None

    # Upload minimal paper with special filename/YAML characters in title, no highlights, no notes
    with pymupdf.open() as doc:
        doc.set_metadata({"title": 'Optics: "Phase / Noise" | Test*Paper?'})
        p = doc.new_page(width=612, height=792)
        p.insert_text((54, 72), 'Optics: "Phase / Noise" | Test*Paper?', fontsize=16, fontname="hebo")
        p.insert_text((54, 120), "We propose a compact calibration system for low-light imaging.", fontsize=11)
        pdf_bytes = doc.tobytes()

    up = client.post(
        "/api/papers/upload",
        files={"file": ("special_chars.pdf", pdf_bytes, "application/pdf")},
    )
    assert up.status_code == 200
    min_id = up.json()["paper"]["id"]

    # Highlight WITHOUT block_id still exports cleanly under fallback section
    client.post(
        f"/api/papers/{min_id}/highlights",
        json={
            "page_num": 1,
            "color": "blue",
            "rects": [[0.08, 0.14, 0.70, 0.18]],
            "quote_text": "compact calibration system",
            "note_text": "",
        },
    ).raise_for_status()

    exp = client.get(f"/api/papers/{min_id}/export-archive")
    assert exp.status_code == 200
    data = exp.json()
    for illegal in ('<', '>', ':', '"', '/', '\\', '|', '?', '*'):
        assert illegal not in data["filename"], f"Unsafe char {illegal!r} in {data['filename']}"
    assert data["filename"].endswith("-PaperLens-精读归档.md")
    assert data["stats"]["highlights_count"] == 1
    assert data["stats"]["has_notes"] is False
    assert data["stats"]["has_digest"] is True
    assert "**[公式 · P.1]**" in data["markdown"]
    assert "暂无研读速记与个人笔记。" in data["markdown"]
    assert wire.calls == []
