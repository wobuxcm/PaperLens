"""Comprehensive end-to-end API, parser, exchange watcher, glossing, Phase 2, and Phase 3 tests."""

from __future__ import annotations

import hashlib
import sqlite3
import time
from pathlib import Path
from typing import Any

import httpx
import pymupdf
import pytest
from fastapi.testclient import TestClient

from app.config import Settings, build_settings
from app.main import create_app
from app.parser.pdf_parser import join_wrapped_lines, split_sentences


def _make_sample_pdf(path: Path, title: str, body: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    doc = pymupdf.open()
    page = doc.new_page(width=612, height=792)
    page.insert_textbox(pymupdf.Rect(50, 40, 560, 80), title, fontsize=16, fontname="hebo")
    page.insert_textbox(pymupdf.Rect(50, 110, 560, 260), body, fontsize=10, fontname="tiro")
    doc.save(str(path))
    doc.close()
    return path


def _build_mock_zotero_dir(root: Path) -> Path:
    """Create a realistic Zotero data directory with zotero.sqlite and 3 PDFs (1 deleted)."""
    storage = root / "storage"
    pdf1 = _make_sample_pdf(
        storage / "ATT00001" / "plasmonic_lens.pdf",
        "Plasmonic Lens Study",
        "Plasmonic nanostructures concentrate light below the diffraction limit.",
    )
    pdf2 = _make_sample_pdf(
        storage / "ATT00002" / "vortex_spiral.pdf",
        "Archimedes Spiral Vortex",
        "Multi-arm spiral slits generate high-efficiency optical vortices.",
    )
    _make_sample_pdf(
        storage / "ATT00003" / "trashed_draft.pdf",
        "Trashed Draft",
        "This attachment lives in Zotero trash and should not be imported.",
    )
    assert pdf1.exists() and pdf2.exists()

    db_path = root / "zotero.sqlite"
    conn = sqlite3.connect(str(db_path))
    conn.executescript(
        """
        CREATE TABLE items (itemID INTEGER PRIMARY KEY, key TEXT NOT NULL);
        CREATE TABLE itemAttachments (
            itemID INTEGER PRIMARY KEY,
            parentItemID INTEGER,
            contentType TEXT,
            path TEXT
        );
        CREATE TABLE fields (fieldID INTEGER PRIMARY KEY, fieldName TEXT NOT NULL);
        CREATE TABLE itemDataValues (valueID INTEGER PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE itemData (itemID INTEGER, fieldID INTEGER, valueID INTEGER);
        CREATE TABLE deletedItems (itemID INTEGER PRIMARY KEY);

        INSERT INTO fields VALUES (1, 'title');

        INSERT INTO items VALUES (10, 'PARNT001'), (11, 'ATT00001');
        INSERT INTO items VALUES (20, 'PARNT002'), (21, 'ATT00002');
        INSERT INTO items VALUES (30, 'PARNT003'), (31, 'ATT00003');

        INSERT INTO itemAttachments VALUES
            (11, 10, 'application/pdf', 'storage:plasmonic_lens.pdf'),
            (21, 20, 'application/pdf', 'storage:vortex_spiral.pdf'),
            (31, 30, 'application/pdf', 'storage:trashed_draft.pdf');

        INSERT INTO itemDataValues VALUES
            (100, 'Highly Efficient Plasmonic Lens from Zotero DB'),
            (200, 'Archimedes Spiral Optical Vortex from Zotero DB'),
            (300, 'Trashed Draft Title');

        INSERT INTO itemData VALUES (10, 1, 100), (20, 1, 200), (30, 1, 300);
        INSERT INTO deletedItems VALUES (31);
        """
    )
    conn.commit()
    conn.close()
    return root


MOCK_SECRET_KEY = "sk-ws-mocktokenvalue00009999"


@pytest.fixture()
def isolated_env(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[Settings, TestClient]:
    """Create an isolated FastAPI TestClient with temp data/exchange/zotero/env dirs."""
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

    mock_zotero = _build_mock_zotero_dir(tmp_path / "mock_zotero")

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
        "PAPERLENS_LLM_AVAILABLE_MODELS=qwen3.8-flash,qwen-plus,qwen3.8-max,qwen-flash\n"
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
        zotero_dir=mock_zotero,
        env_file=mock_env,
        host="127.0.0.1",
        port=8765,
    )
    app = create_app(settings=settings, enable_watcher=True)
    with TestClient(app) as client:
        yield settings, client


def test_health_lan_info_and_spa_fallback(isolated_env: tuple[Settings, TestClient]) -> None:
    settings, client = isolated_env

    resp = client.get("/api/health")
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "ok"
    assert data["version"] == "0.1.0"
    assert data["exchange_dir"] == str(settings.exchange_dir)
    assert data["lan_mode"] is False

    lan_resp = client.get("/api/network/lan-info")
    assert lan_resp.status_code == 200
    lan = lan_resp.json()
    assert lan["lan_mode"] is False
    assert lan["host"] == "127.0.0.1"
    assert lan["port"] == 8765
    assert lan["local_url"] == "http://127.0.0.1:8765"
    for url in lan["lan_urls"]:
        assert not url.startswith(("http://127.", "http://169.254.", "http://198.18.", "http://198.19."))
    assert lan["primary_lan_url"] == (lan["lan_urls"][0] if lan["lan_urls"] else None)

    spa_resp = client.get("/")
    assert spa_resp.status_code == 200
    assert "PaperLens SPA" in spa_resp.text

    missing_api = client.get("/api/does-not-exist")
    assert missing_api.status_code == 404


def test_glossary_seed_and_update(isolated_env: tuple[Settings, TestClient]) -> None:
    _, client = isolated_env

    resp = client.get("/api/glossary")
    assert resp.status_code == 200
    terms = resp.json()["terms"]
    assert len(terms) >= 35
    term_map = {t["en"].lower(): t["zh"] for t in terms}
    assert term_map["metasurface"] == "超表面"
    assert term_map["fdtd"] == "时域有限差分"
    assert term_map["bound state in the continuum"] == "连续域束缚态"
    assert term_map["mie resonance"] == "米氏共振"

    updated_terms = terms + [{"en": "photonic topological insulator", "zh": "光子拓扑绝缘体", "category": "topology"}]
    put_resp = client.put("/api/glossary", json={"terms": updated_terms})
    assert put_resp.status_code == 200
    assert put_resp.json()["ok"] is True
    assert put_resp.json()["count"] == len(updated_terms)


def test_hyphenation_and_sentence_splitting_rules() -> None:
    joined = join_wrapped_lines(["Subwavelength optimiza-", "tion of near-", "infrared lenses."])
    assert joined == "Subwavelength optimization of near-infrared lenses."

    prose = (
        "As shown in Fig. 1, Smith et al. measured n = 1.55 (e.g., fused silica, i.e., SiO2). "
        "See Eq. 2 and Dr. Li's Ref. 4 vs. prior work. The transmittance reached 92.4%!"
    )
    sents = split_sentences(prose)
    assert len(sents) == 3
    assert "Fig. 1" in sents[0] and "1.55" in sents[0]
    assert "Eq. 2" in sents[1] and "Dr. Li's Ref. 4 vs. prior work." in sents[1]
    assert sents[2] == "The transmittance reached 92.4%!"


def test_load_sample_page_sizes_pdf_url_and_sample_translation(
    isolated_env: tuple[Settings, TestClient],
) -> None:
    _, client = isolated_env

    load_resp = client.post("/api/papers/load-sample")
    assert load_resp.status_code == 200
    paper = load_resp.json()["paper"]
    assert paper["title"] == "Achromatic Dielectric Metalens for Broadband Near-Infrared Focusing"
    assert paper["page_count"] == 2
    assert paper["total_sentences"] == 26
    assert paper["source_origin"] == "sample"
    assert paper["pdf_url"].startswith("/data/pdfs/")
    assert paper["translated_pdf_url"] is None
    assert paper["zotero_item_key"] is None

    # Original PDF is served over HTTP for View A PDF.js rendering
    pdf_resp = client.get(paper["pdf_url"])
    assert pdf_resp.status_code == 200
    assert pdf_resp.content.startswith(b"%PDF-")

    # Idempotent reload returns same paper
    reload_resp = client.post("/api/papers/load-sample")
    assert reload_resp.status_code == 200
    assert reload_resp.json()["paper"]["id"] == paper["id"]

    # Detail includes exact page_sizes matching PDF points
    detail_resp = client.get(f"/api/papers/{paper['id']}")
    assert detail_resp.status_code == 200
    detail = detail_resp.json()
    assert detail["page_sizes"]["1"]["width"] == pytest.approx(612.0, abs=1.0)
    assert detail["page_sizes"]["1"]["height"] == pytest.approx(792.0, abs=1.0)
    assert "2" in detail["page_sizes"]

    blocks = detail["blocks"]
    sentences = detail["sentences"]
    assert len(sentences) == 26
    headings = [b["source_text"] for b in blocks if b["block_type"] == "heading"]
    assert headings.index("1. Introduction") < headings.index("2. Design Principle")
    assert headings.index("3. Results and Discussion") < headings.index("4. Conclusion")

    figures = [b for b in blocks if b["block_type"] == "figure"]
    assert len(figures) >= 1
    img_resp = client.get(figures[0]["image_url"])
    assert img_resp.status_code == 200
    assert img_resp.content.startswith(b"\x89PNG")

    trans_resp = client.post(f"/api/papers/{paper['id']}/apply-sample-translation")
    assert trans_resp.status_code == 200
    assert trans_resp.json()["updated_count"] == 26

    detail_after = client.get(f"/api/papers/{paper['id']}").json()
    assert detail_after["paper"]["translated_sentences"] == 26
    assert detail_after["sentences"][1]["translation_source"] == "external_ai"


def test_mount_and_unmount_translated_pdf(
    isolated_env: tuple[Settings, TestClient],
    tmp_path: Path,
) -> None:
    settings, client = isolated_env

    paper_id = client.post("/api/papers/load-sample").json()["paper"]["id"]
    zh_pdf = _make_sample_pdf(
        tmp_path / "translated_demo.pdf",
        "Translated Metalens Paper",
        "Placeholder PDF bytes for mounted translated under-layer.",
    )

    # Reject non-PDF mount
    bad = client.post(
        f"/api/papers/{paper_id}/mount-translated-pdf",
        files={"file": ("bad.txt", b"not pdf", "text/plain")},
    )
    assert bad.status_code == 400

    # Mount valid translated PDF
    mount_resp = client.post(
        f"/api/papers/{paper_id}/mount-translated-pdf",
        files={"file": ("metalens_zh.pdf", zh_pdf.read_bytes(), "application/pdf")},
    )
    assert mount_resp.status_code == 200
    mounted = mount_resp.json()
    url = mounted["translated_pdf_url"]
    assert url.startswith("/data/translated_pdfs/")
    assert mounted["paper"]["translated_pdf_url"] == url

    fetched = client.get(url)
    assert fetched.status_code == 200
    assert fetched.content.startswith(b"%PDF-")

    # Unmount clears DB field and deletes stored file
    unmount_resp = client.delete(f"/api/papers/{paper_id}/mount-translated-pdf")
    assert unmount_resp.status_code == 200
    assert unmount_resp.json()["ok"] is True
    assert unmount_resp.json()["paper"]["translated_pdf_url"] is None
    assert list(settings.translated_pdfs_dir.glob("*.pdf")) == []


def test_zotero_readonly_status_import_and_deduplication(
    isolated_env: tuple[Settings, TestClient],
) -> None:
    settings, client = isolated_env
    zotero_db = settings.zotero_dir / "zotero.sqlite"
    hash_before = hashlib.sha256(zotero_db.read_bytes()).hexdigest()

    # Status before import: 2 live PDFs (deleted trash attachment excluded)
    status_before = client.get("/api/zotero/status")
    assert status_before.status_code == 200
    sdata = status_before.json()
    assert sdata["installed"] is True
    assert sdata["pdf_count"] == 2
    assert sdata["imported_count"] == 0
    titles_preview = {item["title"] for item in sdata["pdf_preview"]}
    assert "Highly Efficient Plasmonic Lens from Zotero DB" in titles_preview
    assert "Archimedes Spiral Optical Vortex from Zotero DB" in titles_preview
    assert all(not item["already_imported"] for item in sdata["pdf_preview"])

    # One-click import from Zotero storage
    imp1 = client.post("/api/zotero/import-local", json={})
    assert imp1.status_code == 200
    body1 = imp1.json()
    assert body1["imported_count"] == 2
    assert body1["skipped_count"] == 0
    assert body1["failed"] == []
    assert len(body1["papers"]) == 2
    keys = {p["zotero_item_key"] for p in body1["papers"]}
    assert keys == {"PARNT001", "PARNT002"}
    assert all(p["source_origin"] == "zotero" for p in body1["papers"])

    # Status after import reflects already_imported == True
    status_after = client.get("/api/zotero/status").json()
    assert status_after["imported_count"] == 2
    assert all(item["already_imported"] for item in status_after["pdf_preview"])

    # Re-importing deduplicates cleanly
    imp2 = client.post("/api/zotero/import-local", json={})
    assert imp2.status_code == 200
    assert imp2.json()["imported_count"] == 0
    assert imp2.json()["skipped_count"] == 2

    # Zotero DB is byte-for-byte untouched and temporary DB copies were removed
    hash_after = hashlib.sha256(zotero_db.read_bytes()).hexdigest()
    assert hash_after == hash_before
    assert list(settings.tmp_dir.glob("zotero_ro_*")) == []


def test_open_local_path_bridge_and_zotero_detection(
    isolated_env: tuple[Settings, TestClient],
    tmp_path: Path,
) -> None:
    settings, client = isolated_env

    # Non-existent path -> 404
    assert client.post("/api/papers/open-local-path", json={"path": str(tmp_path / "missing.pdf")}).status_code == 404

    # Regular local PDF -> created=True, then deduplicated created=False
    local_pdf = _make_sample_pdf(
        tmp_path / "external_paper.pdf",
        "Waveguide Dispersion Analysis",
        "Integrated silicon waveguides exhibit strong group velocity dispersion.",
    )
    first = client.post("/api/papers/open-local-path", json={"path": str(local_pdf)})
    assert first.status_code == 200
    f_body = first.json()
    assert f_body["created"] is True
    assert f_body["paper"]["source_origin"] == "local_path"

    second = client.post("/api/papers/open-local-path", json={"path": str(local_pdf)})
    assert second.status_code == 200
    assert second.json()["created"] is False
    assert second.json()["paper"]["id"] == f_body["paper"]["id"]

    # Opening a PDF inside Zotero storage detects source_origin="zotero" and parent item key
    zotero_pdf = settings.zotero_dir / "storage" / "ATT00001" / "plasmonic_lens.pdf"
    z_open = client.post("/api/papers/open-local-path", json={"path": str(zotero_pdf)})
    assert z_open.status_code == 200
    z_paper = z_open.json()["paper"]
    assert z_paper["source_origin"] == "zotero"
    assert z_paper["zotero_item_key"] == "PARNT001"
    assert z_paper["title"] == "Highly Efficient Plasmonic Lens from Zotero DB"


def test_pdf_upload_two_column_and_invalid_file(
    isolated_env: tuple[Settings, TestClient],
    tmp_path: Path,
) -> None:
    _, client = isolated_env

    bad_resp = client.post(
        "/api/papers/upload",
        files={"file": ("notes.txt", b"not a pdf", "text/plain")},
    )
    assert bad_resp.status_code == 400

    custom_pdf = tmp_path / "custom_optics.pdf"
    doc = pymupdf.open()
    page = doc.new_page(width=612, height=792)
    page.insert_textbox(pymupdf.Rect(50, 40, 560, 80), "Compact Photonic Crystal Waveguide", fontsize=16, fontname="hebo")
    page.insert_textbox(
        pymupdf.Rect(50, 110, 290, 260),
        "Left column text demonstrates subwave-\nlength waveguide optimiza-\ntion at 1.55 um. Second left sentence.",
        fontsize=10,
        fontname="tiro",
    )
    page.insert_textbox(
        pymupdf.Rect(320, 110, 560, 260),
        "Right column text follows after the left column. It verifies two-column reading order.",
        fontsize=10,
        fontname="tiro",
    )
    doc.save(str(custom_pdf))
    doc.close()

    resp = client.post(
        "/api/papers/upload",
        files={"file": ("custom_optics.pdf", custom_pdf.read_bytes(), "application/pdf")},
    )
    assert resp.status_code == 200
    paper_id = resp.json()["paper"]["id"]

    detail = client.get(f"/api/papers/{paper_id}").json()
    sent_texts = [s["source_text"] for s in detail["sentences"]]
    assert len(sent_texts) == 4
    assert "subwavelength waveguide optimization at 1.55 um." in sent_texts[0]
    assert sent_texts[2].startswith("Right column text follows")


def test_universal_ai_export_import_missing_ids_and_auto_watcher(
    isolated_env: tuple[Settings, TestClient],
) -> None:
    settings, client = isolated_env

    paper_id = client.post("/api/papers/load-sample").json()["paper"]["id"]

    # 1. Export universal external-AI translation pack
    exp_resp = client.post(f"/api/papers/{paper_id}/export-translation-pack")
    assert exp_resp.status_code == 200
    exp_data = exp_resp.json()
    export_file = Path(exp_data["file_path"])
    assert export_file.exists()
    assert f"<!-- paper_id: {paper_id} -->" in exp_data["content"]
    assert "ChatGPT" in exp_data["ai_instruction"]
    assert "DeepSeek" in exp_data["ai_instruction"]
    assert exp_data["workbuddy_instruction"] == exp_data["ai_instruction"]
    assert "translated" in exp_data["expected_translated_path"]
    assert exp_data["sentence_count"] == 26

    # 2. Manual paste import with partial translations + unknown ID
    partial_md = (
        f"<!-- paper_id: {paper_id} -->\n"
        "[S001] 粘贴测试第一句译文。\n"
        "[S002] 粘贴测试第二句译文。\n"
        "[S999] 不存在的句号。\n"
    )
    imp_resp = client.post(
        f"/api/papers/{paper_id}/import-translation",
        json={"content": partial_md},
    )
    assert imp_resp.status_code == 200
    imp_data = imp_resp.json()
    assert imp_data["updated_count"] == 2
    assert len(imp_data["missing_seq_ids"]) == 24
    assert any("S999" in w for w in imp_data["warnings"])

    # 3. File upload import
    file_md = "[S003] 文件上传测试第三句译文。\n".encode("utf-8")
    file_resp = client.post(
        f"/api/papers/{paper_id}/import-translation-file",
        files={"file": ("batch.md", file_md, "text/markdown")},
    )
    assert file_resp.status_code == 200
    assert file_resp.json()["updated_count"] == 1

    # 4. Watchdog auto-ingestion from workspace_exchange/translated/
    short_id = paper_id.replace("-", "")[:8]
    watched_file = settings.translated_dir / f"sample_{short_id}.translated.md"
    watched_file.write_text(
        f"<!-- paper_id: {paper_id} -->\n"
        "[S004] 自动监听导入第四句译文。\n"
        "[S005] 自动监听导入第五句译文。\n",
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
    assert status_data["last_import_summary"]["updated_count"] == 2

    detail = client.get(f"/api/papers/{paper_id}").json()
    by_seq = {s["seq_id"]: s for s in detail["sentences"]}
    assert by_seq["S004"]["translated_text"] == "自动监听导入第四句译文。"
    assert by_seq["S004"]["translation_source"] == "external_ai"


def test_offline_html_export_and_zotero_note_sync(
    isolated_env: tuple[Settings, TestClient],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, client = isolated_env

    paper_id = client.post("/api/papers/load-sample").json()["paper"]["id"]
    client.post(f"/api/papers/{paper_id}/apply-sample-translation")

    # Empty note sync should fail cleanly with 400
    empty_sync = client.post(
        f"/api/papers/{paper_id}/sync-note-zotero",
        json={"user_id": "123456", "api_key": "runtime-secret", "parent_item_key": "PARNT001"},
    )
    assert empty_sync.status_code == 400

    # Save Markdown note
    note_resp = client.put(
        f"/api/papers/{paper_id}/note",
        json={"content_md": "## 核心公式\n- **群延迟** 决定宽带消色差范围\n- 效率 `74.2%`"},
    )
    assert note_resp.status_code == 200

    # Export standalone offline HTML for iPad
    html_resp = client.get(f"/api/papers/{paper_id}/export-offline-html")
    assert html_resp.status_code == 200
    assert "text/html" in html_resp.headers["content-type"]
    assert "attachment;" in html_resp.headers["content-disposition"]
    body = html_resp.text
    assert "<!DOCTYPE html>" in body
    assert "PaperLens 离线版" in body
    assert "data:image/png;base64," in body
    assert "由于固有的强相位色散效应" in body
    assert "<strong>群延迟</strong>" in body
    assert "paperlens_offline_revealed_" in body

    # Mock Zotero Web API v3 child note creation
    captured: dict[str, Any] = {}

    async def fake_post(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        captured["url"] = url
        captured["headers"] = kwargs["headers"]
        captured["json"] = kwargs["json"]
        return httpx.Response(
            200,
            request=httpx.Request("POST", url),
            json={"successful": {"0": {"key": "ZNOTE777"}}, "failed": {}},
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)

    sync_resp = client.post(
        f"/api/papers/{paper_id}/sync-note-zotero",
        json={"user_id": "123456", "api_key": "temp-zotero-key", "parent_item_key": "parnt001"},
    )
    assert sync_resp.status_code == 200
    assert sync_resp.json() == {"ok": True, "zotero_note_key": "ZNOTE777"}
    assert captured["url"] == "https://api.zotero.org/users/123456/items"
    assert captured["headers"]["Zotero-API-Key"] == "temp-zotero-key"
    assert captured["headers"]["Zotero-API-Version"] == "3"
    assert captured["json"][0]["parentItem"] == "PARNT001"
    assert "<strong>群延迟</strong>" in captured["json"][0]["note"]


def test_reveal_batch_patch_sentence_notes_and_delete(
    isolated_env: tuple[Settings, TestClient],
) -> None:
    settings, client = isolated_env

    paper_id = client.post("/api/papers/load-sample").json()["paper"]["id"]
    client.post(f"/api/papers/{paper_id}/apply-sample-translation")

    rev_resp = client.post(
        f"/api/papers/{paper_id}/reveal-batch",
        json={"seq_ids": ["S001", "S002", "S003"], "is_revealed": True},
    )
    assert rev_resp.status_code == 200
    assert rev_resp.json()["updated_count"] == 3
    assert client.get(f"/api/papers/{paper_id}").json()["paper"]["revealed_sentences"] == 3

    patch_resp = client.patch(
        f"/api/papers/{paper_id}/sentences/S002",
        json={"translated_text": "手动精校后的中文译文。"},
    )
    assert patch_resp.status_code == 200
    sent2 = patch_resp.json()["sentence"]
    assert sent2["translated_text"] == "手动精校后的中文译文。"
    assert sent2["translation_source"] == "manual"
    assert sent2["is_revealed"] is True

    patch_flag = client.patch(
        f"/api/papers/{paper_id}/sentences/S002",
        json={"is_revealed": False},
    )
    assert patch_flag.status_code == 200
    assert patch_flag.json()["sentence"]["translated_text"] == "手动精校后的中文译文。"
    assert patch_flag.json()["sentence"]["is_revealed"] is False

    reset_resp = client.post(
        f"/api/papers/{paper_id}/reveal-batch",
        json={"seq_ids": ["S001", "S002", "S003"], "is_revealed": False},
    )
    assert reset_resp.status_code == 200
    assert client.get(f"/api/papers/{paper_id}").json()["paper"]["revealed_sentences"] == 0

    fig_dir = settings.figures_dir / paper_id
    assert fig_dir.exists()
    del_resp = client.delete(f"/api/papers/{paper_id}")
    assert del_resp.status_code == 200
    assert not fig_dir.exists()
    assert client.get(f"/api/papers/{paper_id}").status_code == 404


def test_mode3_offline_word_gloss_and_manual_edit(
    isolated_env: tuple[Settings, TestClient],
) -> None:
    _, client = isolated_env

    paper_id = client.post("/api/papers/load-sample").json()["paper"]["id"]

    gloss_resp = client.post(f"/api/papers/{paper_id}/sentences/S004/gloss", json={})
    assert gloss_resp.status_code == 200
    tokens = gloss_resp.json()["tokens"]
    token_by_word = {t["word"].lower(): t for t in tokens}
    assert token_by_word["phase shift"]["zh"] == "相位偏移"
    assert token_by_word["phase shift"]["source"] == "glossary"
    assert token_by_word["group delay"]["zh"] == "群延迟"
    assert token_by_word["numerical aperture"]["zh"] == "数值孔径"
    assert token_by_word["achieves"]["lemma"] == "achieve"
    assert all(t["zh"] for t in tokens if not t["is_punctuation"])

    edited = list(tokens)
    edited[0] = {**edited[0], "zh": "自定义注释", "source": "manual"}
    assert client.put(f"/api/papers/{paper_id}/sentences/S004/gloss", json={"tokens": edited}).status_code == 200
    assert client.post(f"/api/papers/{paper_id}/sentences/S004/gloss", json={}).json()["tokens"][0]["zh"] == "自定义注释"
    assert client.post(f"/api/papers/{paper_id}/sentences/S004/gloss", json={"force_refresh": True}).json()["tokens"][0]["zh"] != "自定义注释"


def test_optional_openai_compatible_api_translation_mocked(
    isolated_env: tuple[Settings, TestClient],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, client = isolated_env
    paper_id = client.post("/api/papers/load-sample").json()["paper"]["id"]

    async def fake_post(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        assert url == "https://mock.llm.local/v1/chat/completions"
        assert kwargs["headers"]["Authorization"] == "Bearer test-runtime-key"
        user_content: str = kwargs["json"]["messages"][1]["content"]
        reply_lines = [f"[{line.split(']', 1)[0].lstrip('[')}] 模拟大模型译文" for line in user_content.splitlines()]
        return httpx.Response(
            200,
            request=httpx.Request("POST", url),
            json={"choices": [{"message": {"content": "\n".join(reply_lines)}}]},
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)

    resp = client.post(
        f"/api/papers/{paper_id}/translate-api",
        json={
            "base_url": "https://mock.llm.local/v1",
            "api_key": "test-runtime-key",
            "model": "mock-optics-llm",
            "only_missing": True,
        },
    )
    assert resp.status_code == 200
    assert resp.json()["updated_count"] == 26
    assert resp.json()["failed_seq_ids"] == []
    detail = client.get(f"/api/papers/{paper_id}").json()
    assert detail["sentences"][0]["translation_source"] == "api"


def test_server_llm_status_test_and_optional_key_translate_gloss(
    isolated_env: tuple[Settings, TestClient],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, client = isolated_env

    # 1. GET /api/llm/status resolves YAML key-ref and NEVER returns raw secret
    status_resp = client.get("/api/llm/status")
    assert status_resp.status_code == 200
    assert MOCK_SECRET_KEY not in status_resp.text
    status = status_resp.json()
    assert status["configured"] is True
    assert status["provider_label"] == "阿里云百炼 (DashScope)"
    assert status["base_url"] == "https://dashscope.aliyuncs.com/compatible-mode/v1"
    assert status["default_model"] == "qwen3.8-flash"
    assert status["available_models"] == ["qwen3.8-flash", "qwen-plus", "qwen3.8-max", "qwen-flash"]
    assert status["key_masked"] == "sk-ws-****9999"
    assert "DASHSCOPE_API_KEY" in (status["key_source"] or "")

    # 2. POST /api/llm/test verifies DashScope enable_thinking=False + 400 fallback
    calls: list[dict[str, Any]] = []

    async def fake_post(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        assert url == "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions"
        assert kwargs["headers"]["Authorization"] == f"Bearer {MOCK_SECRET_KEY}"
        payload = kwargs["json"]
        calls.append(payload)
        user_msg: str = payload["messages"][-1]["content"]

        # Simulate 400 rejection of enable_thinking on first ping to verify automatic fallback
        if user_msg == "Reply with OK only." and payload.get("enable_thinking") is False:
            return httpx.Response(
                400,
                request=httpx.Request("POST", url),
                json={"error": {"message": "enable_thinking not supported"}},
            )
        if user_msg == "Reply with OK only.":
            return httpx.Response(
                200,
                request=httpx.Request("POST", url),
                json={"choices": [{"message": {"content": "OK"}}]},
            )
        if "[S001]" in user_msg:
            lines = [
                f"[{line.split(']', 1)[0].lstrip('[')}] 百炼试翻译文"
                for line in user_msg.splitlines()
            ]
            return httpx.Response(
                200,
                request=httpx.Request("POST", url),
                json={"choices": [{"message": {"content": "\n".join(lines)}}]},
            )
        # Contextual Mode 3 gloss response
        return httpx.Response(
            200,
            request=httpx.Request("POST", url),
            json={
                "choices": [
                    {
                        "message": {
                            "content": '[{"word":"Broadband","lemma":"broadband","zh":"宽带","is_punctuation":false}]'
                        }
                    }
                ]
            },
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)

    ping_resp = client.post("/api/llm/test", json={"use_server_default": True})
    assert ping_resp.status_code == 200
    assert MOCK_SECRET_KEY not in ping_resp.text
    ping = ping_resp.json()
    assert ping["ok"] is True
    assert ping["model"] == "qwen3.8-flash"
    assert ping["reply"] == "OK"
    assert ping["error"] is None
    assert len(calls) == 2
    assert calls[0].get("enable_thinking") is False
    assert "enable_thinking" not in calls[1]

    # 3. Translate first 5 sentences only using server default (NO api_key sent by client!)
    paper_id = client.post("/api/papers/load-sample").json()["paper"]["id"]
    tr_resp = client.post(
        f"/api/papers/{paper_id}/translate-api",
        json={"use_server_default": True, "model": "qwen-plus", "only_missing": True, "max_sentences": 5},
    )
    assert tr_resp.status_code == 200
    tr = tr_resp.json()
    assert tr["updated_count"] == 5
    assert tr["total_sentences"] == 26
    assert tr["failed_seq_ids"] == []
    detail = client.get(f"/api/papers/{paper_id}").json()
    assert detail["paper"]["translated_sentences"] == 5
    assert detail["sentences"][0]["translated_text"] == "百炼试翻译文"
    assert detail["sentences"][5]["translated_text"] is None

    # 4. Mode 3 gloss with use_server_default_api=True overrides offline cache with contextual API gloss
    off_resp = client.post(f"/api/papers/{paper_id}/sentences/S002/gloss", json={})
    assert off_resp.status_code == 200
    assert off_resp.json()["tokens"][0]["source"] in ("dict", "glossary")

    ai_gloss_resp = client.post(
        f"/api/papers/{paper_id}/sentences/S002/gloss",
        json={"use_server_default_api": True, "model": "qwen3.8-flash"},
    )
    assert ai_gloss_resp.status_code == 200
    ai_tokens = ai_gloss_resp.json()["tokens"]
    assert ai_tokens[0]["source"] == "api"
    assert ai_tokens[0]["zh"] == "宽带"


def test_view_a_page_words_and_ai_word_enrichment_cache(
    isolated_env: tuple[Settings, TestClient],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, client = isolated_env
    paper_id = client.post("/api/papers/load-sample").json()["paper"]["id"]

    # 1. Extract word-level bboxes for Page 1
    words_resp = client.get(f"/api/papers/{paper_id}/page-words?page=1")
    assert words_resp.status_code == 200
    data = words_resp.json()
    assert data["paper_id"] == paper_id
    assert data["page_num"] == 1
    assert data["page_width"] > 500
    assert data["page_height"] > 700
    words = data["words"]
    assert len(words) > 60
    # All coordinates normalized to [0, 1] and no single-letter variable overrides
    for w in words:
        assert 0.0 <= w["x0"] < w["x1"] <= 1.0
        assert 0.0 <= w["y0"] < w["y1"] <= 1.0
        assert len(w["text"]) >= 2

    # Multi-word glossary phrases should be merged cleanly on the same line
    lookup_map = {w["lookup_key"]: w for w in words}
    assert "numerical aperture" in lookup_map
    assert lookup_map["numerical aperture"]["zh"] == "数值孔径"
    assert lookup_map["numerical aperture"]["source"] == "glossary"

    # Invalid page number returns 400
    bad_page = client.get(f"/api/papers/{paper_id}/page-words?page=99")
    assert bad_page.status_code == 400

    # 2. Enrich unknown words via mocked LLM and verify persistent SQLite word_cache
    llm_calls: list[list[str]] = []

    class FakeEnrichResponse:
        status_code = 200
        text = "ok"

        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict[str, object]:
            return {
                "choices": [
                    {
                        "message": {
                            "content": '{"plasmonics": "等离激元学", "zhangsan": ""}'
                        }
                    }
                ]
            }

    async def fake_post(self: httpx.AsyncClient, url: str, **kwargs: object) -> FakeEnrichResponse:
        payload = kwargs.get("json")
        assert isinstance(payload, dict)
        llm_calls.append([str(payload.get("model"))])
        return FakeEnrichResponse()

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)

    enrich1 = client.post(
        f"/api/papers/{paper_id}/enrich-words",
        json={
            "words": ["plasmonics", "zhangsan"],
            "use_server_default": False,
            "base_url": "https://mock.llm.local/v1",
            "api_key": "mock-key",
            "model": "mock-model",
        },
    )
    assert enrich1.status_code == 200
    body1 = enrich1.json()
    assert body1["resolved"] == {"plasmonics": "等离激元学"}
    assert body1["newly_cached"] == 2
    assert len(llm_calls) == 1

    # Second call for the same words hits SQLite word_cache with ZERO additional LLM calls
    enrich2 = client.post(
        f"/api/papers/{paper_id}/enrich-words",
        json={
            "words": ["plasmonics", "zhangsan"],
            "use_server_default": False,
            "base_url": "https://mock.llm.local/v1",
            "api_key": "mock-key",
            "model": "mock-model",
        },
    )
    assert enrich2.status_code == 200
    body2 = enrich2.json()
    assert body2["resolved"] == {"plasmonics": "等离激元学"}
    assert body2["newly_cached"] == 0
    assert len(llm_calls) == 1


def test_offline_page_words_filters_stopwords_and_keeps_glossary_phrases(
    isolated_env: tuple[Settings, TestClient],
    tmp_path: Path,
) -> None:
    _, client = isolated_env

    # Build a PDF containing noisy stopwords alongside multi-word glossary phrases containing stopwords
    pdf_path = _make_sample_pdf(
        tmp_path / "stopword_check.pdf",
        "Stopword Filtering Verification",
        (
            "The device relies on the bound state in the continuum rather than "
            "conventional mirrors for dispersion control from silicon."
        ),
    )
    upload = client.post(
        "/api/papers/upload",
        files={"file": ("stopword_check.pdf", pdf_path.read_bytes(), "application/pdf")},
    )
    assert upload.status_code == 200
    paper_id = upload.json()["paper"]["id"]

    resp = client.get(f"/api/papers/{paper_id}/page-words?page=1")
    assert resp.status_code == 200
    data = resp.json()
    assert data["alignment_mode"] == "offline"
    assert data["alignment_model"] is None

    words = data["words"]
    single_texts = {w["text"].lower() for w in words if " " not in w["text"]}
    for noisy in ("the", "on", "in", "than", "for", "from"):
        assert noisy not in single_texts, f"Standalone stopword '{noisy}' should be filtered in offline mode"

    # Multi-word glossary phrase containing stopwords ("in", "the") must still match intact
    lookup_map = {w["lookup_key"]: w for w in words}
    assert "bound state in the continuum" in lookup_map
    assert lookup_map["bound state in the continuum"]["zh"] == "连续域束缚态"
    assert lookup_map["bound state in the continuum"]["source"] == "glossary"


def test_align_page_words_sqlite_cache_and_force_refresh(
    isolated_env: tuple[Settings, TestClient],
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    _, client = isolated_env

    pdf_path = _make_sample_pdf(
        tmp_path / "align_contextual.pdf",
        "Optical Imaging Framework",
        (
            "Active imaging relies on coherent laser sources rather than ambient light.\n"
            "However, the monochromatic nature restricts Degree of Linear Polarization.\n"
            "This design improves numerical aperture efficiency."
        ),
    )
    upload = client.post(
        "/api/papers/upload",
        files={"file": ("align_contextual.pdf", pdf_path.read_bytes(), "application/pdf")},
    )
    assert upload.status_code == 200
    paper_id = upload.json()["paper"]["id"]

    # Confirm initial GET /page-words is offline
    initial = client.get(f"/api/papers/{paper_id}/page-words?page=1")
    assert initial.status_code == 200
    assert initial.json()["alignment_mode"] == "offline"

    llm_calls: list[dict[str, Any]] = []
    call_version = {"n": 0}

    async def fake_post(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        assert url == "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions"
        assert kwargs["headers"]["Authorization"] == f"Bearer {MOCK_SECRET_KEY}"
        payload = kwargs["json"]
        assert payload.get("enable_thinking") is False
        llm_calls.append(payload)
        call_version["n"] += 1

        # Parse per-line visual text (`L1: ...`) from prompt to build realistic phrase pairs
        user_msg = str(payload["messages"][-1]["content"])
        line_texts: dict[str, str] = {}
        for raw_line in user_msg.splitlines():
            if raw_line.startswith("L") and ":" in raw_line:
                label, rest = raw_line.split(":", 1)
                line_texts[label.strip()] = rest.strip()

        phrase_catalog = [
            ("relies on", "依赖于"),
            ("rather than", "而非"),
            ("monochromatic nature", "单色特性" if call_version["n"] == 1 else "单色本质"),
            ("Degree of Linear Polarization", "线偏振度"),
            ("numerical aperture", "数值孔径"),
            ("Imaging", "Imaging"),  # Non-CJK echo -> must be filtered out
            ("Optical", "期刊名"),   # Meta-label -> must be hard-filtered out
        ]

        line_payload: dict[str, list[list[str]]] = {}
        for label, line_body in line_texts.items():
            lower_body = line_body.lower()
            pairs: list[list[str]] = []
            for en_phrase, zh in phrase_catalog:
                if en_phrase.lower() in lower_body:
                    pairs.append([en_phrase, zh])
            line_payload[label] = pairs

        import json as _json

        return httpx.Response(
            200,
            request=httpx.Request("POST", url),
            json={
                "choices": [
                    {"message": {"content": _json.dumps(line_payload, ensure_ascii=False)}}
                ]
            },
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)

    # 1. First POST /align-page-words calls LLM once and persists to SQLite
    align1 = client.post(
        f"/api/papers/{paper_id}/align-page-words",
        json={"page_num": 1, "use_server_default": True},
    )
    assert align1.status_code == 200
    assert MOCK_SECRET_KEY not in align1.text
    body1 = align1.json()
    assert body1["alignment_mode"] == "ai_cached"
    assert body1["alignment_model"] == "qwen3.8-flash"
    assert body1["missing_words"] == []
    assert len(llm_calls) == 1

    by_text = {w["text"].lower(): w for w in body1["words"]}
    assert by_text["relies on"]["zh"] == "依赖于"
    assert by_text["relies on"]["source"] == "ai_align"
    assert by_text["rather than"]["zh"] == "而非"
    # Bare article "the" right before "monochromatic nature" is absorbed smoothly into its bbox
    mono_key = "the monochromatic nature" if "the monochromatic nature" in by_text else "monochromatic nature"
    assert by_text[mono_key]["zh"] == "单色特性"
    assert by_text["degree of linear polarization"]["zh"] == "线偏振度"
    assert by_text["numerical aperture"]["zh"] == "数值孔径"
    assert by_text["numerical aperture"]["source"] == "glossary"
    assert "imaging" not in by_text  # non-CJK echoed word filtered out
    assert "the" not in by_text      # bare "the" absorbed rather than emitted standalone
    assert "optical" not in by_text  # meta-label ("期刊名") hard-filtered out
    # Uncovered words on aligned prose lines are filled by the coverage backstop (e.g. "laser")
    assert "laser" in by_text and by_text["laser"]["zh"]

    # 2. Second POST /align-page-words hits SQLite cache -> ZERO extra LLM calls
    align2 = client.post(
        f"/api/papers/{paper_id}/align-page-words",
        json={"page_num": 1, "use_server_default": True},
    )
    assert align2.status_code == 200
    assert align2.json()["alignment_mode"] == "ai_cached"
    assert align2.json()["words"] == body1["words"]
    assert len(llm_calls) == 1

    # 3. GET /page-words?page=1 now serves cached AI alignment directly
    cached_get = client.get(f"/api/papers/{paper_id}/page-words?page=1")
    assert cached_get.status_code == 200
    c_data = cached_get.json()
    assert c_data["alignment_mode"] == "ai_cached"
    assert c_data["alignment_model"] == "qwen3.8-flash"
    assert c_data["missing_words"] == []
    assert c_data["words"] == body1["words"]
    assert len(llm_calls) == 1

    # 4. force_refresh=True calls LLM again and updates SQLite cache
    align3 = client.post(
        f"/api/papers/{paper_id}/align-page-words",
        json={"page_num": 1, "force_refresh": True, "use_server_default": True},
    )
    assert align3.status_code == 200
    assert len(llm_calls) == 2
    by_text_3 = {w["text"].lower(): w for w in align3.json()["words"]}
    mono_key_3 = "the monochromatic nature" if "the monochromatic nature" in by_text_3 else "monochromatic nature"
    assert by_text_3[mono_key_3]["zh"] == "单色本质"

    # Invalid page returns 400
    assert client.post(
        f"/api/papers/{paper_id}/align-page-words",
        json={"page_num": 99, "use_server_default": True},
    ).status_code == 400


def test_build_aligned_word_items_geometry_safety_and_chunking() -> None:
    from app.dictionary.pdf_words import RawPageToken, build_aligned_word_items
    from app.schemas import GlossaryTerm
    from app.translator.api_client import _chunk_page_tokens, _parse_alignment_spans

    # Tokens spanning: (a) a line break, (b) a wide two-column gutter on same line_no,
    # (c) normal same-line phrase, (d) stopword-only & meta-label spans, (e) 6-word clause
    tokens = [
        # Line 0 end: "surface"
        RawPageToken(idx=0, x0=0.80, y0=0.20, x1=0.92, y1=0.215, text="surface", block_no=1, line_no=0, word_no=8),
        # Line 1 start: "characteristics"
        RawPageToken(idx=1, x0=0.10, y0=0.22, x1=0.28, y1=0.235, text="characteristics", block_no=1, line_no=1, word_no=0),
        # Same block/line but huge horizontal column gutter (0.35 -> 0.55, gap=0.20 >> avg_h*2.2=0.033)
        RawPageToken(idx=2, x0=0.25, y0=0.30, x1=0.35, y1=0.315, text="left", block_no=2, line_no=0, word_no=0),
        RawPageToken(idx=3, x0=0.55, y0=0.30, x1=0.66, y1=0.315, text="right", block_no=2, line_no=0, word_no=1),
        # Normal contiguous same-line phrase
        RawPageToken(idx=4, x0=0.10, y0=0.40, x1=0.18, y1=0.415, text="rather", block_no=3, line_no=0, word_no=0),
        RawPageToken(idx=5, x0=0.19, y0=0.40, x1=0.25, y1=0.415, text="than", block_no=3, line_no=0, word_no=1),
        # Standalone stopwords ("of", "the") before "object" across a line break
        RawPageToken(idx=6, x0=0.75, y0=0.40, x1=0.80, y1=0.415, text="of", block_no=3, line_no=0, word_no=2),
        RawPageToken(idx=7, x0=0.81, y0=0.40, x1=0.87, y1=0.415, text="the", block_no=3, line_no=0, word_no=3),
        RawPageToken(idx=8, x0=0.10, y0=0.42, x1=0.20, y1=0.435, text="object", block_no=3, line_no=1, word_no=0),
        # Uncovered connector "and" + bare article "a" + uncovered noun "pattern" on an aligned prose line
        RawPageToken(idx=9, x0=0.22, y0=0.42, x1=0.26, y1=0.435, text="and", block_no=3, line_no=1, word_no=1),
        RawPageToken(idx=10, x0=0.27, y0=0.42, x1=0.29, y1=0.435, text="a", block_no=3, line_no=1, word_no=2),
        RawPageToken(idx=11, x0=0.30, y0=0.42, x1=0.38, y1=0.435, text="pattern", block_no=3, line_no=1, word_no=3),
        # Meta-label candidate on an unaligned header block (block 0)
        RawPageToken(idx=12, x0=0.10, y0=0.04, x1=0.22, y1=0.055, text="Express", block_no=0, line_no=0, word_no=0),
    ]

    raw_spans = [
        (0, 1, "表面特性"),        # Cross-line 2-word 4-char span -> cleanly splits 2+2 chars, zero 1-char tear
        (2, 3, "左右栏"),          # Cross-column 3-char span -> NEVER merges across gutter, NEVER tears 1-char!
        (4, 5, "而非…"),           # Same-line phrase with trailing ellipsis -> merged & cleaned
        (4, 4, "相当"),            # Overlapping shorter span -> MUST be dropped
        (6, 8, "对象"),            # Cross-line "of the" + "object" -> strips "of the" stray half, keeps "对象" on "object"
        (12, 12, "期刊名"),        # Meta-label -> MUST be filtered out (and header block 0 stays unbackfilled)
        (99, 100, "越界"),         # Out of bounds -> MUST be ignored
    ]

    items = build_aligned_word_items(
        page_num=1,
        tokens=tokens,
        raw_spans=raw_spans,
        glossary=[GlossaryTerm(en="rather than", zh="而非", category="general")],
    )

    # 1. Cross-line span produced two separate single-line boxes (never tall or full-width, >=2 chars each)
    line_split_items = [w for w in items if w.text in ("surface", "characteristics")]
    assert len(line_split_items) == 2
    for item in line_split_items:
        assert (item.y1 - item.y0) < 0.02
        assert (item.x1 - item.x0) < 0.25
        assert len(item.zh) >= 2
    assert "".join(w.zh for w in line_split_items) == "表面特性"

    # 2. Cross-column span NEVER bridged the 0.35..0.55 column gutter and did NOT tear into 1-char fragments
    col_split_items = [w for w in items if w.text in ("left", "right")]
    assert len(col_split_items) == 2
    for item in col_split_items:
        assert (item.x1 - item.x0) < 0.15
        assert len(item.zh) >= 2
    assert col_split_items[0].x1 <= 0.36
    assert col_split_items[1].x0 >= 0.54
    assert any(w.zh == "左右栏" and w.source == "ai_align" for w in col_split_items)

    # 3. Same-line phrase merged cleanly, stripped ellipsis, dropped overlap, marked glossary
    phrase_items = [w for w in items if "rather" in w.text]
    assert len(phrase_items) == 1
    assert phrase_items[0].text == "rather than"
    assert phrase_items[0].zh == "而非"
    assert phrase_items[0].source == "glossary"
    assert phrase_items[0].x0 == pytest.approx(0.10)
    assert phrase_items[0].x1 == pytest.approx(0.25)

    # 4. Cross-line "of the"+"object" keeps intact "对象" on "object"; uncovered connector "and"
    # and noun "pattern" on that aligned prose line get backstopped, with bare "a" absorbed!
    obj_items = [w for w in items if w.text == "object"]
    assert len(obj_items) == 1
    assert obj_items[0].zh == "对象"
    and_items = [w for w in items if w.text == "and"]
    assert len(and_items) == 1 and and_items[0].zh == "和"
    pattern_items = [w for w in items if "pattern" in w.text]
    assert len(pattern_items) == 1
    assert pattern_items[0].text == "a pattern"  # bare "a" absorbed smoothly into "pattern"
    assert pattern_items[0].zh == "图案"

    # 5. Meta-label ("期刊名") stripped cleanly and header block 0 is NOT backstopped
    assert all(w.text != "Express" for w in items)

    # 6. Per-line parser handles minor JSON truncation cleanly via key-anchor slicing
    truncated_json = '{"L1": [["surface", "表面"]], "L2": [["rather than", "而非"]'
    parsed_trunc = _parse_alignment_spans(
        truncated_json,
        {"L1": [tokens[0]], "L2": [tokens[4], tokens[5]]},
    )
    assert parsed_trunc == [(0, 0, "表面"), (4, 5, "而非")]

    # 6b. 6-token proper terms (with leading article + acronym) and 9-10 char Chinese phrases stay intact
    dolp_tokens = [
        RawPageToken(idx=i, x0=0.10 + i * 0.08, y0=0.50, x1=0.17 + i * 0.08, y1=0.515, text=w, block_no=4, line_no=0, word_no=i)
        for i, w in enumerate(["the", "Degree", "of", "Linear", "Polarization", "DoLP"])
    ]
    dolp_items = build_aligned_word_items(
        page_num=1,
        tokens=dolp_tokens,
        raw_spans=[(0, 5, "光源强度对比度不足")],
        glossary=[],
    )
    assert len(dolp_items) == 1
    assert dolp_items[0].zh == "光源强度对比度不足"

    # 7. Compact chunking splits dense pages (~72 tokens/chunk) cleanly on block/line boundaries
    dense_tokens = [
        RawPageToken(
            idx=i,
            x0=0.1,
            y0=0.1,
            x1=0.2,
            y1=0.115,
            text=f"word{i}",
            block_no=i // 60,
            line_no=(i % 60) // 10,
            word_no=i % 10,
        )
        for i in range(440)
    ]
    chunks = _chunk_page_tokens(dense_tokens)
    assert len(chunks) >= 5
    assert sum(len(c) for c in chunks) == 440
    assert [t.idx for c in chunks for t in c] == list(range(440))
    for c in chunks:
        assert len(c) <= 105


def test_offline_html_export_uses_misty_veil_spotlight_gradient(
    isolated_env: tuple[Settings, TestClient],
) -> None:
    _, client = isolated_env
    paper_id = client.post("/api/papers/load-sample").json()["paper"]["id"]
    html_resp = client.get(f"/api/papers/{paper_id}/export-offline-html")
    assert html_resp.status_code == 200
    assert (
        "transparent 0%, transparent 28%, rgba(0,0,0,0.14) 48%, "
        "rgba(0,0,0,0.48) 68%, rgba(0,0,0,0.82) 85%, #000 100%"
    ) in html_resp.text
    assert ">聚光灯</button>" in html_resp.text
    assert ">刮开</button>" in html_resp.text
    assert ">词注</button>" in html_resp.text
    assert "模式1·" not in html_resp.text
    assert "模式2·" not in html_resp.text
    assert "模式3·" not in html_resp.text


def test_glued_punctuation_splitting_and_math_variable_prose_coverage(
    tmp_path: Path,
) -> None:
    from app.dictionary.pdf_words import (
        build_aligned_word_items,
        extract_page_words,
        extract_raw_page_tokens,
    )

    pdf_path = _make_sample_pdf(
        tmp_path / "glued_and_math.pdf",
        "Glued Punctuation Check",
        (
            "We validate our method.This reveals surface,which affects transmittance/reflectance "
            "and height;however e.g. 3.14 Fig. 1 (a,f) user@lab.edu www.optica.org Refractiveindex.info stay intact.\n"
            "where f is the scattering coefficient for optics."
        ),
    )

    # 1. extract_raw_page_tokens splits glued prose tokens proportionally and preserves abbreviations/decimals/URLs/math var
    _, _, raw_tokens = extract_raw_page_tokens(pdf_path, 1)
    token_texts = [t.text for t in raw_tokens]
    assert "method" in token_texts and "This" in token_texts
    assert "surface" in token_texts and "which" in token_texts
    assert "transmittance" in token_texts and "reflectance" in token_texts
    assert "height" in token_texts and "however" in token_texts

    # Verify proportional non-overlapping horizontal bounds leaving separator gap between method and This
    method_tok = next(t for t in raw_tokens if t.text == "method")
    this_tok = next(t for t in raw_tokens if t.text == "This")
    assert method_tok.x0 < method_tok.x1 < this_tok.x0 < this_tok.x1

    # Preserved items must NOT be split or emitted as bogus words
    assert "e.g" not in token_texts and "e" not in token_texts and "g" not in token_texts
    assert "3.14" not in token_texts
    assert "f" not in token_texts  # single-letter math variable stays untouched!
    assert "Refractiveindex" not in token_texts and "info" not in token_texts
    assert "optica" not in token_texts and "user" not in token_texts

    # 2. Offline extract_page_words also splits glued tokens cleanly
    _, _, offline_words, _ = extract_page_words(pdf_path, 1, [], {})
    offline_texts = {w.text.lower() for w in offline_words}
    assert "method" in offline_texts
    assert "surface" in offline_texts
    assert "transmittance" in offline_texts and "reflectance" in offline_texts
    assert "height" in offline_texts and "however" in offline_texts

    # 3. On "where f is the scattering coefficient for optics", prose words "where" and "is"
    # are covered via backstop/alignment while math variable "f" remains completely uncovered
    scat_idx = next(t.idx for t in raw_tokens if t.text == "scattering")
    coeff_idx = next(t.idx for t in raw_tokens if t.text == "coefficient")
    aligned = build_aligned_word_items(
        page_num=1,
        tokens=raw_tokens,
        raw_spans=[(scat_idx, coeff_idx, "散射系数")],
        glossary=[],
    )
    by_lower = {w.text.lower(): w for w in aligned}
    assert by_lower["where"].zh == "其中"
    assert by_lower["is"].zh == "为"
    assert "f" not in by_lower
    assert any(w.zh == "散射系数" for w in aligned)


def test_ai_note_summary_excerpt_and_paper_scopes(
    isolated_env: tuple[Settings, TestClient],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, client = isolated_env
    paper_id = client.post("/api/papers/load-sample").json()["paper"]["id"]

    # Empty excerpt text returns 400
    bad_excerpt = client.post(
        f"/api/papers/{paper_id}/ai-note-summary",
        json={"scope": "excerpt", "text": "   "},
    )
    assert bad_excerpt.status_code == 400

    # Unknown paper returns 404
    assert (
        client.post(
            "/api/papers/nonexistent-id/ai-note-summary",
            json={"scope": "paper"},
        ).status_code
        == 404
    )

    calls: list[dict[str, Any]] = []

    async def fake_post(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        assert url == "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions"
        assert kwargs["headers"]["Authorization"] == f"Bearer {MOCK_SECRET_KEY}"
        payload = kwargs["json"]
        assert payload.get("enable_thinking") is False
        calls.append(payload)
        sys_msg = str(payload["messages"][0]["content"])
        if "## 核心创新点" in sys_msg:
            content = (
                "## 核心创新点\n"
                "- 提出宽带近红外消色差介质超透镜设计。\n"
                "- 通过色散工程同时匹配相位与群延迟。\n\n"
                "## 研究方法与关键参数\n"
                "- 采用硅纳米柱阵列与数值孔径优化。\n"
                "- 工作波段覆盖近红外宽带范围。\n\n"
                "## 主要实验结论\n"
                "- 实测聚焦效率达到 74.2%，焦点漂移显著抑制。\n"
                "- 宽带成像分辨率接近衍射极限。\n\n"
                "## 局限与待验证疑问\n"
                "- 更大口径下的加工误差鲁棒性仍需验证。\n"
                "- 偏振不敏感性与大视场扩展有待进一步评估。"
            )
        else:
            content = (
                "- 通过调控群延迟抑制宽带色散引起的焦点漂移。\n"
                "- 在近红外波段实现了 74.2% 的聚焦效率。"
            )
        return httpx.Response(
            200,
            request=httpx.Request("POST", url),
            json={"choices": [{"message": {"content": content}}]},
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)

    # 1. Excerpt scope
    ex_resp = client.post(
        f"/api/papers/{paper_id}/ai-note-summary",
        json={
            "scope": "excerpt",
            "text": "The dielectric metalens compensates group delay across the near-infrared band.",
            "translated_text": "该介质超透镜在近红外波段补偿了群延迟。",
            "page_num": 1,
            "use_server_default": True,
        },
    )
    assert ex_resp.status_code == 200
    assert MOCK_SECRET_KEY not in ex_resp.text
    ex_data = ex_resp.json()
    assert ex_data["model"] == "qwen3.8-flash"
    assert len(ex_data["bullets"]) == 2
    assert ex_data["markdown"].startswith("- 通过调控群延迟")
    assert "P.1" in calls[0]["messages"][1]["content"]

    # 2. Paper scope (automatically loads sentences from SQLite when text is omitted)
    paper_resp = client.post(
        f"/api/papers/{paper_id}/ai-note-summary",
        json={"scope": "paper", "use_server_default": True},
    )
    assert paper_resp.status_code == 200
    assert MOCK_SECRET_KEY not in paper_resp.text
    p_data = paper_resp.json()
    assert p_data["model"] == "qwen3.8-flash"
    assert "## 核心创新点" in p_data["markdown"]
    assert "## 研究方法与关键参数" in p_data["markdown"]
    assert "## 主要实验结论" in p_data["markdown"]
    assert "## 局限与待验证疑问" in p_data["markdown"]
    assert len(p_data["bullets"]) == 8
    assert "[P.1]" in calls[1]["messages"][1]["content"]
