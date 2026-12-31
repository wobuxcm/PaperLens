"""Unit and FastAPI TestClient tests for PaperLens companion chat."""
from __future__ import annotations

import asyncio
import base64
import copy
import json
from pathlib import Path

import httpx
import pymupdf
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.api import research_chat as research_api
from app.config import build_settings
from app.main import create_app
from app.research_models import (
    MAX_CHAT_CONTEXT_PAPERS,
    MAX_CHAT_LOCAL_FILE_CHARS,
    MAX_CHAT_LOCAL_FILES_TOTAL_CHARS,
    READER_PROFILE_MAX_CHARS,
    ChatAttachmentInput,
    ChatAttachmentStored,
    ChatLocalFileInput,
    ChatMessageItem,
    ChatSendRequest,
    LibraryFields,
)
from app.schemas import ApiConfig, PaperSummary, SentenceItem
from app.services import paper_chat
from app.services.paper_chat_tools import (
    LIBRARY_READONLY_TOOLS,
    MAX_TOOL_OUTPUT_CHARS,
    MAX_TOOL_ROUNDS,
    LibraryReadOnlyToolExecutor,
)
from app.services.reading_assistant import ResearchModelError
from app.storage import research as research_storage
from app.storage.db import Database


def _make_png_data_url(width: int = 1200, height: int = 900) -> str:
    pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, width, height), True)
    pix.set_rect(pymupdf.IRect(0, 0, width, height), (0, 0, 0, 0))
    pix.set_rect(
        pymupdf.IRect(width // 4, height // 4, width // 2, height // 2),
        (16, 72, 196, 255),
    )
    b64 = base64.b64encode(pix.tobytes("png")).decode("ascii")
    return f"data:image/png;base64,{b64}"


def _sample_paper(page_count: int = 3) -> PaperSummary:
    return PaperSummary(
        id="paper_chat_01",
        title="Photonic Crystal Waveguide Analysis",
        filename="waveguide.pdf",
        page_count=page_count,
        total_sentences=page_count * 2,
        translated_sentences=0,
        revealed_sentences=0,
        created_at="2026-12-30T10:00:00Z",
        updated_at="2026-12-30T10:00:00Z",
        pdf_url="/data/waveguide.pdf",
    )


def _sample_sentence(
    page_num: int,
    seq_id: str,
    text: str,
    *,
    paper_id: str = "paper_chat_01",
) -> SentenceItem:
    return SentenceItem(
        id=f"sent_{seq_id}",
        paper_id=paper_id,
        block_id=f"blk_{seq_id}",
        seq_id=seq_id,
        page_num=page_num,
        source_text=text,
    )


def _parse_sse_events(body_text: str) -> list[dict[str, object]]:
    events: list[dict[str, object]] = []
    for raw_block in body_text.split("\n\n"):
        block = raw_block.strip()
        if not block:
            continue
        data_lines = [
            line[5:].strip()
            for line in block.splitlines()
            if line.startswith("data:")
        ]
        if not data_lines:
            continue
        events.append(json.loads("\n".join(data_lines)))
    return events


@pytest.fixture()
def chat_workspace(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    for key in [
        "PAPERLENS_DB_PATH",
        "PAPERLENS_LLM_API_KEY",
        "DASHSCOPE_API_KEY",
        "PAPERLENS_LLM_KEY_FILE",
        "PAPERLENS_LLM_BASE_URL",
        "PAPERLENS_LLM_MODEL",
        "PAPERLENS_HOST",
        "PAPERLENS_SERVER_PASSWORD",
    ]:
        monkeypatch.delenv(key, raising=False)
    settings = build_settings(
        project_root=tmp_path,
        data_dir=tmp_path / "data",
        exchange_dir=tmp_path / "exchange",
        zotero_dir=tmp_path / "zotero",
        env_file=tmp_path / "unused.env",
        host="127.0.0.1",
        db_path=tmp_path / "db" / "paper_chat.db",
    )
    app = create_app(settings, enable_watcher=False)
    with TestClient(app) as client:
        with pymupdf.open() as doc1:
            p1 = doc1.new_page()
            p1.insert_text((50, 60), "Nanophotonic Metasurface Lens", fontsize=16, fontname="hebo")
            p1.insert_text(
                (50, 100),
                "The coupling coefficient kappa governs the mode dispersion relation.",
                fontsize=11,
            )
            p2 = doc1.new_page()
            p2.insert_text((50, 60), "2. Experimental Setup", fontsize=14, fontname="hebo")
            p2.insert_text(
                (50, 100),
                "Measured transmission efficiency reaches 94.2% at 1550 nm wavelength.",
                fontsize=11,
            )
            r1 = client.post(
                "/api/papers/upload",
                files={"file": ("metasurface.pdf", doc1.tobytes(), "application/pdf")},
            )
            paper_id = r1.raise_for_status().json()["paper"]["id"]

        with pymupdf.open() as doc2:
            p = doc2.new_page()
            p.insert_text((50, 60), "Unrelated Control Paper", fontsize=16, fontname="hebo")
            r2 = client.post(
                "/api/papers/upload",
                files={"file": ("control.pdf", doc2.tobytes(), "application/pdf")},
            )
            other_paper_id = r2.raise_for_status().json()["paper"]["id"]

        yield client, app.state.db, paper_id, other_paper_id


# ---------------------------------------------------------------------------
# 1. build_paper_context
# ---------------------------------------------------------------------------


def test_build_paper_context_full_mode_includes_all_pages_and_markers():
    paper = _sample_paper(page_count=3)
    sentences = [
        _sample_sentence(1, "S001", "Abstract introduces the dielectric resonator."),
        _sample_sentence(2, "S002", "Section two derives the Maxwell boundary equation."),
        _sample_sentence(3, "S003", "Conclusion summarizes the 95% Q-factor gain."),
    ]
    context, mode, total_chars = paper_chat.build_paper_context(
        paper, sentences, char_limit=10_000
    )

    assert mode == "full"
    assert total_chars > 0
    assert "【论文全文】" in context
    assert "=== Page 1 ===" in context
    assert "=== Page 2 ===" in context
    assert "=== Page 3 ===" in context
    assert "[P.1 · S001] Abstract introduces the dielectric resonator." in context
    assert "[P.2 · S002] Section two derives the Maxwell boundary equation." in context
    assert "[P.3 · S003] Conclusion summarizes the 95% Q-factor gain." in context


def test_build_paper_context_focused_mode_keeps_key_pages_keyword_hits_and_stays_bounded():
    paper = _sample_paper(page_count=12)
    sentences: list[SentenceItem] = []
    for p in range(1, 13):
        if p == 8:
            text = (
                "Page 8 discusses plasmonic dispersion anomaly and Fano resonance peaks. "
                + ("filler analysis " * 35)
            )
        else:
            text = f"Page {p} standard background description. " + ("detail " * 80)
        sentences.append(_sample_sentence(p, f"S{p:03d}", text))

    char_limit = 6000
    context, mode, total_chars = paper_chat.build_paper_context(
        paper,
        sentences,
        focus_pages=[5],
        query="plasmonic dispersion anomaly",
        char_limit=char_limit,
    )

    assert mode == "focused"
    assert total_chars > char_limit
    assert len(context) <= char_limit
    # Intro (P.1, P.2), focus +/- 1 (P.4, P.5, P.6), and conclusion (P.12)
    assert "=== Page 1 ===" in context
    assert "=== Page 2 ===" in context
    assert "=== Page 5 ===" in context
    assert "=== Page 12 ===" in context
    # Keyword hit from non-focus page 8 is supplemented
    assert "=== 全文检索补充片段 ===" in context
    assert "[P.8 · S008]" in context
    assert "plasmonic dispersion anomaly" in context


# ---------------------------------------------------------------------------
# 2. resolve_chat_model
# ---------------------------------------------------------------------------


def test_resolve_chat_model_routing_rules():
    text_cfg = ApiConfig(
        base_url="https://api.example.invalid/v1",
        api_key="sk-test",
        model="qwen-plus",
    )
    vision_cfg = ApiConfig(
        base_url="https://api.example.invalid/v1",
        api_key="sk-test",
        model="qwen-vl-max",
    )
    available = ["qwen-plus", "qwen-vl-max", "gpt-4o"]

    # Text-only turn keeps base model with no notice
    routed_text, notice_text = paper_chat.resolve_chat_model(
        text_cfg, available, has_images=False
    )
    assert routed_text is text_cfg
    assert routed_text.model == "qwen-plus"
    assert notice_text is None

    # Image turn on vision-capable model keeps it without notice
    routed_vis, notice_vis = paper_chat.resolve_chat_model(
        vision_cfg, available, has_images=True
    )
    assert routed_vis is vision_cfg
    assert routed_vis.model == "qwen-vl-max"
    assert notice_vis is None

    # Image turn on text-only model auto-routes to first vision model with non-empty notice
    routed_auto, notice_auto = paper_chat.resolve_chat_model(
        text_cfg, available, has_images=True
    )
    assert routed_auto.model == "qwen-vl-max"
    assert routed_auto.base_url == text_cfg.base_url
    assert routed_auto.api_key == text_cfg.api_key
    assert isinstance(notice_auto, str) and len(notice_auto.strip()) > 0
    assert "qwen-vl-max" in notice_auto

    # Image turn on text-only model with no vision candidate falls back cleanly
    routed_none, notice_none = paper_chat.resolve_chat_model(
        text_cfg, ["qwen-plus", "deepseek-chat"], has_images=True
    )
    assert routed_none is text_cfg
    assert notice_none is None

    # Native multimodal Qwen3.5 / 3.6 / 3.8 models are kept without rerouting
    for model_name in ("qwen3.5-flash", "qwen3.6-plus", "qwen3.8-flash"):
        assert paper_chat.is_likely_vision_model(model_name) is True
        qcfg = text_cfg.model_copy(update={"model": model_name})
        routed_q, notice_q = paper_chat.resolve_chat_model(
            qcfg, [model_name, "qwen-vl-max"], has_images=True
        )
        assert routed_q is qcfg
        assert notice_q is None


# ---------------------------------------------------------------------------
# 3. select_active_history & build_chat_messages
# ---------------------------------------------------------------------------


def _make_msg(
    msg_id: str,
    role: str,
    content: str,
    *,
    attachments: list[ChatAttachmentStored] | None = None,
) -> ChatMessageItem:
    return ChatMessageItem(
        id=msg_id,
        session_id="chat_s1",
        paper_id="paper_chat_01",
        role=role,  # type: ignore[arg-type]
        content=content,
        attachments=attachments or [],
        created_at="2026-12-30T10:00:00Z",
    )


def test_select_active_history_skips_compacted_and_summary_messages():
    history = [
        _make_msg("m1", "user", "First question"),
        _make_msg("m2", "assistant", "First answer"),
        _make_msg("csum_1", "summary", "Summary of turn 1"),
        _make_msg("m3", "user", "Second question"),
        _make_msg("m4", "assistant", "Second answer"),
    ]

    active = paper_chat.select_active_history(history, compacted_until_msg_id="m2")
    assert [m.id for m in active] == ["m3", "m4"]

    # Without compaction watermark, summary messages are still filtered out
    all_active = paper_chat.select_active_history(history, compacted_until_msg_id=None)
    assert [m.id for m in all_active] == ["m1", "m2", "m3", "m4"]


def test_build_chat_messages_injects_summary_and_attaches_images_only_to_current_turn():
    old_att = ChatAttachmentStored(
        page_num=1,
        quote_text="Old equation E = hf",
        image_thumb_data_url="data:image/jpeg;base64,/9j/oldthumb",
    )
    history = [
        _make_msg("m1", "user", "Explain old eq", attachments=[old_att]),
        _make_msg("m2", "assistant", "Old explanation"),
        _make_msg("csum_1", "summary", "Compressed old summary"),
        _make_msg("m3", "user", "Recent prior turn", attachments=[old_att]),
        _make_msg("m4", "assistant", "Recent prior answer"),
    ]
    current_att = ChatAttachmentInput(
        page_num=2,
        quote_text="Current selected derivation",
    )
    current_img = "data:image/png;base64,AAAA"

    messages = paper_chat.build_chat_messages(
        paper_context="论文标题：Demo\n【论文全文】\n[P.1 · S001] Body",
        compacted_summary="此前讨论了 $E = hf$ 与模式色散。",
        history_messages=history,
        compacted_until_msg_id="m2",
        user_content="请推导当前圈选的公式",
        current_attachments=[current_att],
        current_images=[current_img],
        include_images=True,
    )

    # System paper prefix + compacted summary system msg + m3 + m4 + current user turn
    assert len(messages) == 5
    assert messages[0]["role"] == "system"
    assert "PaperLens" in messages[0]["content"]
    assert messages[1]["role"] == "system"
    assert "此前讨论了 $E = hf$" in messages[1]["content"]

    # Prior user turn m3 stays text-only (no image_url blocks)
    assert messages[2]["role"] == "user"
    assert isinstance(messages[2]["content"], str)
    assert "Old equation E = hf" in messages[2]["content"]
    assert "Recent prior turn" in messages[2]["content"]

    assert messages[3] == {"role": "assistant", "content": "Recent prior answer"}

    # Current user turn carries image_url blocks
    cur_msg = messages[4]
    assert cur_msg["role"] == "user"
    assert isinstance(cur_msg["content"], list)
    assert cur_msg["content"][0]["type"] == "text"
    assert "Current selected derivation" in cur_msg["content"][0]["text"]
    assert "请推导当前圈选的公式" in cur_msg["content"][0]["text"]
    assert cur_msg["content"][1] == {
        "type": "image_url",
        "image_url": {"url": current_img},
    }


# ---------------------------------------------------------------------------
# 4. REST CRUD via FastAPI TestClient
# ---------------------------------------------------------------------------


def test_chat_session_rest_crud_ordering_and_404(chat_workspace):
    client, db, paper_id, other_paper_id = chat_workspace

    # Missing paper -> 404
    assert client.get("/api/papers/no-such-paper/chat/sessions").status_code == 404
    assert client.post("/api/papers/no-such-paper/chat/sessions", json={}).status_code == 404

    # Empty initially
    assert client.get(f"/api/papers/{paper_id}/chat/sessions").json() == []

    # Create two sessions
    s1 = (
        client.post(
            f"/api/papers/{paper_id}/chat/sessions",
            json={"title": "First Session"},
        )
        .raise_for_status()
        .json()
    )
    s2 = (
        client.post(
            f"/api/papers/{paper_id}/chat/sessions",
            json={"title": "Second Session"},
        )
        .raise_for_status()
        .json()
    )
    assert s1["title"] == "First Session"
    assert s2["title"] == "Second Session"
    assert s1["message_count"] == 0
    assert s1["has_compaction"] is False

    # Force distinct timestamps and append a message to s1 so s1 becomes most recently updated
    with db.connect() as conn:
        conn.execute(
            "UPDATE paper_chat_sessions SET updated_at = ? WHERE id = ?",
            ("2026-12-30T10:00:00Z", s1["id"]),
        )
        conn.execute(
            "UPDATE paper_chat_sessions SET updated_at = ? WHERE id = ?",
            ("2026-12-30T10:05:00Z", s2["id"]),
        )

    listed_initial = client.get(f"/api/papers/{paper_id}/chat/sessions").raise_for_status().json()
    assert [s["id"] for s in listed_initial] == [s2["id"], s1["id"]]

    # Updating s1 via a new message moves s1 ahead of s2 (updated_at DESC)
    research_storage.append_chat_message(
        db,
        paper_id=paper_id,
        session_id=s1["id"],
        role="user",
        content="Bump s1",
    )
    listed_reordered = client.get(f"/api/papers/{paper_id}/chat/sessions").raise_for_status().json()
    assert [s["id"] for s in listed_reordered] == [s1["id"], s2["id"]]

    # Detail endpoint returns context_mode and paper_char_count
    detail = (
        client.get(f"/api/papers/{paper_id}/chat/sessions/{s1['id']}")
        .raise_for_status()
        .json()
    )
    assert detail["session"]["id"] == s1["id"]
    assert detail["session"]["message_count"] == 1
    assert detail["context_mode"] == "full"
    assert detail["paper_char_count"] > 0
    assert len(detail["messages"]) == 1

    # Cross-paper access returns 404 and leaves session intact
    assert (
        client.get(f"/api/papers/{other_paper_id}/chat/sessions/{s1['id']}").status_code
        == 404
    )
    assert (
        client.delete(f"/api/papers/{other_paper_id}/chat/sessions/{s1['id']}").status_code
        == 404
    )

    # Delete s1 -> 200, subsequent GET/DELETE -> 404
    assert (
        client.delete(f"/api/papers/{paper_id}/chat/sessions/{s1['id']}")
        .raise_for_status()
        .json()
        == {"ok": True}
    )
    assert client.get(f"/api/papers/{paper_id}/chat/sessions/{s1['id']}").status_code == 404
    assert client.delete(f"/api/papers/{paper_id}/chat/sessions/{s1['id']}").status_code == 404
    assert client.delete(f"/api/papers/{paper_id}/chat/sessions/chat_missing").status_code == 404

    # Remaining session stays listed
    assert [
        s["id"] for s in client.get(f"/api/papers/{paper_id}/chat/sessions").json()
    ] == [s2["id"]]


# ---------------------------------------------------------------------------
# 5. SSE streaming endpoint
# ---------------------------------------------------------------------------


def test_stream_message_emits_sse_events_derives_title_and_persists_thumbnail(
    chat_workspace, monkeypatch: pytest.MonkeyPatch
):
    client, db, paper_id, _ = chat_workspace
    session = (
        client.post(f"/api/papers/{paper_id}/chat/sessions", json={})
        .raise_for_status()
        .json()
    )
    session_id = session["id"]
    assert session["title"] == "新对话"

    captured_kwargs: dict[str, object] = {}

    async def fake_stream_reply(**kwargs):
        captured_kwargs.update(kwargs)
        yield {"type": "notice", "message": "已自动启用多模态识图分支。"}
        yield {"type": "delta", "delta": "公式推导显示 "}
        yield {"type": "delta", "delta": "$\\kappa = 0.42$，与 [P.1] 一致。"}

    monkeypatch.setattr(research_api, "stream_paper_chat_reply", fake_stream_reply)

    png_data_url = _make_png_data_url(1200, 900)
    resp = client.post(
        f"/api/papers/{paper_id}/chat/sessions/{session_id}/messages/stream",
        json={
            "use_server_default": False,
            "base_url": "https://vision.invalid/v1",
            "api_key": "test-key",
            "model": "gpt-4o",
            "content": "请解释圈选处耦合系数 kappa 的物理意义",
            "current_page": 1,
            "attachments": [
                {
                    "page_num": 1,
                    "quote_text": "The coupling coefficient kappa governs the mode dispersion relation.",
                    "bbox": [0.1, 0.2, 0.8, 0.35],
                    "image_data_url": png_data_url,
                }
            ],
        },
    )

    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("text/event-stream")

    events = _parse_sse_events(resp.text)
    event_types = [ev["type"] for ev in events]
    assert event_types == ["meta", "notice", "delta", "delta", "done"]

    meta_ev = events[0]
    assert meta_ev["context_mode"] == "full"
    assert int(meta_ev["paper_char_count"]) > 0  # type: ignore[arg-type]
    assert meta_ev["model"] == "gpt-4o"
    assert meta_ev["session"]["title"] == "请解释圈选处耦合系数 kappa 的物理意义"
    assert meta_ev["user_message"]["role"] == "user"

    assert events[1] == {"type": "notice", "message": "已自动启用多模态识图分支。"}
    assert events[2] == {"type": "delta", "delta": "公式推导显示 "}
    assert events[3] == {"type": "delta", "delta": "$\\kappa = 0.42$，与 [P.1] 一致。"}

    done_ev = events[4]
    assert done_ev["assistant_message"]["role"] == "assistant"
    assert done_ev["assistant_message"]["content"] == "公式推导显示 $\\kappa = 0.42$，与 [P.1] 一致。"
    assert done_ev["assistant_message"]["model"] == "gpt-4o"
    assert done_ev["session"]["message_count"] == 2
    assert captured_kwargs["current_images"] == [png_data_url]

    # Verify SQLite persistence and compressed thumbnail
    record = research_storage.get_chat_session_record(db, paper_id, session_id)
    assert record is not None
    stored_session, stored_messages, _, _ = record
    assert stored_session.title == "请解释圈选处耦合系数 kappa 的物理意义"
    assert stored_session.message_count == 2
    assert [m.role for m in stored_messages] == ["user", "assistant"]
    user_att = stored_messages[0].attachments[0]
    assert user_att.page_num == 1
    assert user_att.image_thumb_data_url is not None
    assert user_att.image_thumb_data_url.startswith("data:image/jpeg;base64,")
    assert len(user_att.image_thumb_data_url) < len(png_data_url)
    assert stored_messages[1].content == "公式推导显示 $\\kappa = 0.42$，与 [P.1] 一致。"


def test_stream_message_handles_midstream_research_model_error_safely(
    chat_workspace, monkeypatch: pytest.MonkeyPatch
):
    client, db, paper_id, _ = chat_workspace
    session_id = (
        client.post(f"/api/papers/{paper_id}/chat/sessions", json={})
        .raise_for_status()
        .json()["id"]
    )

    async def failing_stream(**kwargs):
        yield {"type": "delta", "delta": "先给出前半段结论"}
        raise ResearchModelError("上游模型连接中断（502）")

    monkeypatch.setattr(research_api, "stream_paper_chat_reply", failing_stream)

    resp = client.post(
        f"/api/papers/{paper_id}/chat/sessions/{session_id}/messages/stream",
        json={
            "use_server_default": False,
            "base_url": "https://api.invalid/v1",
            "api_key": "test-key",
            "model": "qwen-plus",
            "content": "分析实验结果",
            "current_page": 2,
        },
    )

    assert resp.status_code == 200
    events = _parse_sse_events(resp.text)
    assert [ev["type"] for ev in events] == ["meta", "delta", "done", "error"]
    assert events[-1] == {"type": "error", "message": "上游模型连接中断（502）"}
    assert "先给出前半段结论" in events[2]["assistant_message"]["content"]
    assert "提前结束" in events[2]["assistant_message"]["content"]

    record = research_storage.get_chat_session_record(db, paper_id, session_id)
    assert record is not None
    _, stored_messages, _, _ = record
    assert [m.role for m in stored_messages] == ["user", "assistant"]


def test_stream_message_handles_immediate_research_model_error_without_assistant_msg(
    chat_workspace, monkeypatch: pytest.MonkeyPatch
):
    client, db, paper_id, _ = chat_workspace
    session_id = (
        client.post(f"/api/papers/{paper_id}/chat/sessions", json={})
        .raise_for_status()
        .json()["id"]
    )

    async def immediate_fail(**kwargs):
        if False:
            yield {}
        raise ResearchModelError("API 密钥无效或额度不足")

    monkeypatch.setattr(research_api, "stream_paper_chat_reply", immediate_fail)

    resp = client.post(
        f"/api/papers/{paper_id}/chat/sessions/{session_id}/messages/stream",
        json={
            "use_server_default": False,
            "base_url": "https://api.invalid/v1",
            "api_key": "bad-key",
            "model": "qwen-plus",
            "content": "测试即时失败",
            "current_page": 1,
        },
    )

    assert resp.status_code == 200
    events = _parse_sse_events(resp.text)
    assert [ev["type"] for ev in events] == ["meta", "error"]
    assert events[1] == {"type": "error", "message": "API 密钥无效或额度不足"}

    record = research_storage.get_chat_session_record(db, paper_id, session_id)
    assert record is not None
    _, stored_messages, _, _ = record
    assert [m.role for m in stored_messages] == ["user"]


# ---------------------------------------------------------------------------
# 6. Compaction endpoint
# ---------------------------------------------------------------------------


def test_compact_endpoint_requires_min_messages_and_updates_watermark(
    chat_workspace, monkeypatch: pytest.MonkeyPatch
):
    client, db, paper_id, _ = chat_workspace
    session_id = (
        client.post(f"/api/papers/{paper_id}/chat/sessions", json={"title": "Compact Test"})
        .raise_for_status()
        .json()["id"]
    )

    compact_payload = {
        "use_server_default": False,
        "base_url": "https://api.invalid/v1",
        "api_key": "test-key",
        "model": "qwen-plus",
    }

    # 0 active messages -> 400
    assert (
        client.post(
            f"/api/papers/{paper_id}/chat/sessions/{session_id}/compact",
            json=compact_payload,
        ).status_code
        == 400
    )

    # 1 active message -> still 400
    research_storage.append_chat_message(
        db,
        paper_id=paper_id,
        session_id=session_id,
        role="user",
        content="Only one message",
    )
    assert (
        client.post(
            f"/api/papers/{paper_id}/chat/sessions/{session_id}/compact",
            json=compact_payload,
        ).status_code
        == 400
    )

    # Add assistant reply + second user/assistant round (4 active messages total)
    research_storage.append_chat_message(
        db,
        paper_id=paper_id,
        session_id=session_id,
        role="assistant",
        content="Answer one [P.1]",
        model="qwen-plus",
    )
    research_storage.append_chat_message(
        db,
        paper_id=paper_id,
        session_id=session_id,
        role="user",
        content="Question two about efficiency",
    )
    m4, _ = research_storage.append_chat_message(
        db,
        paper_id=paper_id,
        session_id=session_id,
        role="assistant",
        content="Efficiency is 94.2% at 1550 nm [P.2].",
        model="qwen-plus",
    )

    captured: dict[str, object] = {}

    async def fake_compact(*, paper, prior_summary, active_messages, config):
        captured["count"] = len(active_messages)
        captured["prior_summary"] = prior_summary
        return "- [P.1] 讨论了耦合系数 kappa\n- [P.2] 1550 nm 透过率 94.2%"

    monkeypatch.setattr(research_api, "compact_chat_history", fake_compact)

    resp = client.post(
        f"/api/papers/{paper_id}/chat/sessions/{session_id}/compact",
        json=compact_payload,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert captured["count"] == 4
    assert captured["prior_summary"] == ""
    assert body["compacted_count"] == 4
    assert body["summary_message"]["role"] == "summary"
    assert "94.2%" in body["summary_message"]["content"]
    assert body["session"]["has_compaction"] is True
    assert body["session"]["message_count"] == 4

    # Subsequent select_active_history skips all 4 compacted messages
    record = research_storage.get_chat_session_record(db, paper_id, session_id)
    assert record is not None
    _, all_msgs, stored_summary, watermark = record
    assert watermark == m4.id
    assert "94.2%" in stored_summary
    assert paper_chat.select_active_history(all_msgs, watermark) == []

    # A follow-up turn after compaction becomes the sole active message
    m5, _ = research_storage.append_chat_message(
        db,
        paper_id=paper_id,
        session_id=session_id,
        role="user",
        content="Follow-up after compact",
    )
    record_after = research_storage.get_chat_session_record(db, paper_id, session_id)
    assert record_after is not None
    _, all_msgs_after, _, watermark_after = record_after
    active_after = paper_chat.select_active_history(all_msgs_after, watermark_after)
    assert [m.id for m in active_after] == [m5.id]


# ---------------------------------------------------------------------------
# 7. LibraryReadOnlyToolExecutor (3 cross-library read-only tools)
# ---------------------------------------------------------------------------


def _seed_paper_for_tools(
    db: Database,
    *,
    paper_id: str,
    title: str,
    filename: str,
    page_texts: dict[int, list[tuple[str, str | None]]],
    group_name: str = "",
    tags: list[str] | None = None,
    reading_status: str = "unread",
    note_md: str = "",
) -> None:
    blocks: list[dict[str, object]] = []
    sentences: list[dict[str, object]] = []
    seq_counter = 1
    for page_num in sorted(page_texts.keys()):
        for idx, (src_text, tr_text) in enumerate(page_texts[page_num]):
            blk_id = f"{paper_id}_blk_{page_num}_{idx}"
            blocks.append(
                {
                    "id": blk_id,
                    "page_num": page_num,
                    "block_index": idx,
                    "block_type": "text",
                    "bbox": [0.1, 0.1, 0.9, 0.2],
                    "source_text": src_text,
                }
            )
            sentences.append(
                {
                    "id": f"{paper_id}_sent_{seq_counter}",
                    "block_id": blk_id,
                    "seq_id": f"S{seq_counter:03d}",
                    "page_num": page_num,
                    "source_text": src_text,
                    "translated_text": tr_text,
                    "translation_source": "api" if tr_text else "none",
                    "is_revealed": bool(tr_text),
                }
            )
            seq_counter += 1

    db.create_paper(
        paper_id=paper_id,
        file_hash=f"hash_{paper_id}",
        title=title,
        filename=filename,
        file_path=f"/tmp/{filename}",
        page_count=max(page_texts.keys()),
        blocks=blocks,
        sentences=sentences,
    )
    if group_name or tags or reading_status != "unread":
        research_storage.update_library(
            db,
            paper_id,
            LibraryFields(
                group_name=group_name,
                tags=tags or [],
                reading_status=reading_status,  # type: ignore[arg-type]
            ),
        )
    if note_md:
        db.upsert_note(paper_id, note_md)


@pytest.fixture()
def tool_db(tmp_path: Path) -> Database:
    db = Database(tmp_path / "tools.db", data_dir=tmp_path / "data")
    db.init_schema()

    _seed_paper_for_tools(
        db,
        paper_id="paper_curr",
        title="Dielectric Metasurface Beam Steering",
        filename="metasurface_beam.pdf",
        page_texts={
            1: [
                ("Current paper introduces Pancharatnam-Berry phase modulation.", "当前论文介绍 PB 相位调控。"),
            ],
            2: [
                ("Deflection angle reaches 42 degrees at 1550 nm.", None),
            ],
        },
        group_name="Metasurface",
        tags=["beam", "phase"],
        reading_status="reading",
        note_md="当前论文笔记：重点关注相位梯度。",
    )

    _seed_paper_for_tools(
        db,
        paper_id="paper_other",
        title="Plasmonic Biosensor Cavity Review",
        filename="plasmonic_cavity.pdf",
        page_texts={
            1: [("Plasmonic cavity achieves ultrahigh Q-factor in biosensing.", "等离激元微腔在生物传感中实现超高 Q 因子。")],
            2: [("Sensitivity reaches 450 nm/RIU for analyte detection.", None)],
            3: [("Gold nanodisk array fabrication uses electron-beam lithography.", None)],
            4: [("Thermal drift compensation suppresses baseline noise.", None)],
            5: [("Comparison with dielectric waveguide resonators shows 3x confinement.", None)],
            6: [("Long-term stability was verified over 72 hours.", None)],
            7: [("Conclusion summarizes plasmonic sensor integration.", None)],
        },
        group_name="Plasmonics",
        tags=["sensor", "Q-factor"],
        reading_status="read",
        note_md="个人笔记：这篇综述的 450 nm/RIU 灵敏度可以作为对比基准。",
    )

    long_page_sentences = [
        (
            f"FDTD mesh convergence benchmark segment {i:02d} verifies dispersive boundary stability "
            + ("with sub-nanometer Yee cell refinement " * 4),
            None,
        )
        for i in range(1, 45)
    ]
    _seed_paper_for_tools(
        db,
        paper_id="paper_long",
        title="Ultra-Dense FDTD Dispersion Benchmark",
        filename="fdtd_benchmark.pdf",
        page_texts={
            1: long_page_sentences,
            2: [("Benchmark appendix notes Courant factor 0.5.", None)],
        },
        group_name="Simulation",
        tags=["FDTD"],
    )
    return db


def test_tool_list_library_papers_all_and_keyword_filters(tool_db: Database):
    executor = LibraryReadOnlyToolExecutor(tool_db, current_paper_id="paper_curr")

    res_all = executor.execute("list_library_papers", "{}")
    assert res_all.status == "done"
    assert "共匹配 3 篇" in res_all.output
    assert "[当前论文] 《Dielectric Metasurface Beam Steering》" in res_all.output
    assert "paper_id: paper_curr" in res_all.output
    assert "paper_id: paper_other" in res_all.output
    assert "paper_id: paper_long" in res_all.output

    res_hit = executor.execute(
        "list_library_papers", json.dumps({"query": "Plasmonic sensor"})
    )
    assert res_hit.status == "done"
    assert "共匹配 1 篇" in res_hit.output
    assert "paper_other" in res_hit.output
    assert "paper_curr" not in res_hit.output
    assert "paper_long" not in res_hit.output

    res_miss = executor.execute(
        "list_library_papers", json.dumps({"query": "quantum_teleportation_xyz"})
    )
    assert res_miss.status == "done"
    assert "未找到与「quantum_teleportation_xyz」匹配的论文" in res_miss.output


def test_tool_search_library_hits_body_title_note_empty_and_miss(tool_db: Database):
    executor = LibraryReadOnlyToolExecutor(tool_db, current_paper_id="paper_curr")

    res_body = executor.execute("search_library", json.dumps({"query": "450 nm/RIU"}))
    assert res_body.status == "done"
    assert "paper_other" in res_body.output
    assert "原文" in res_body.output
    assert "P.2" in res_body.output

    res_title = executor.execute(
        "search_library", json.dumps({"query": "Metasurface", "scope": "papers"})
    )
    assert res_title.status == "done"
    assert "paper_curr" in res_title.output
    assert "[当前论文]" in res_title.output
    assert "标题" in res_title.output

    res_note = executor.execute(
        "search_library", json.dumps({"query": "对比基准", "scope": "notes"})
    )
    assert res_note.status == "done"
    assert "paper_other" in res_note.output
    assert "笔记" in res_note.output
    assert "450 nm/RIU" in res_note.output

    res_empty = executor.execute("search_library", json.dumps({"query": "   "}))
    assert res_empty.status == "error"
    assert "不能为空" in res_empty.output

    res_miss = executor.execute(
        "search_library", json.dumps({"query": "nonexistent_keyword_999"})
    )
    assert res_miss.status == "done"
    assert "未找到匹配片段" in res_miss.output


def test_tool_read_paper_pages_range_clamp_title_fallback_error_and_truncation(
    tool_db: Database,
):
    executor = LibraryReadOnlyToolExecutor(tool_db, current_paper_id="paper_curr")

    # Read specific page range of another paper
    res_range = executor.execute(
        "read_paper_pages",
        json.dumps({"paper_id": "paper_other", "start_page": 2, "end_page": 3}),
    )
    assert res_range.status == "done"
    assert "=== Page 2 ===" in res_range.output
    assert "=== Page 3 ===" in res_range.output
    assert "450 nm/RIU" in res_range.output
    assert "electron-beam lithography" in res_range.output
    assert "=== Page 1 ===" not in res_range.output
    assert "=== Page 4 ===" not in res_range.output

    # Exceeding 4 pages clamps to 4 pages with explicit notice
    res_clamped = executor.execute(
        "read_paper_pages",
        json.dumps({"paper_id": "paper_other", "start_page": 1, "end_page": 6}),
    )
    assert res_clamped.status == "done"
    assert "单次最多读取 4 页，已自动截取 P.1–P.4" in res_clamped.output
    assert "=== Page 4 ===" in res_clamped.output
    assert "=== Page 5 ===" not in res_clamped.output

    # Unique title substring fallback resolves safely
    res_title = executor.execute(
        "read_paper_pages",
        json.dumps({"paper_id": "Biosensor Cavity", "start_page": 1}),
    )
    assert res_title.status == "done"
    assert "paper_id: paper_other" in res_title.output
    assert "ultrahigh Q-factor" in res_title.output

    # Missing paper ID returns error
    res_missing = executor.execute(
        "read_paper_pages",
        json.dumps({"paper_id": "missing_paper_xyz", "start_page": 1}),
    )
    assert res_missing.status == "error"
    assert "未找到" in res_missing.output

    # Overlong page (>6000 chars) triggers truncation
    res_trunc = executor.execute(
        "read_paper_pages",
        json.dumps({"paper_id": "paper_long", "start_page": 1}),
    )
    assert res_trunc.status == "done"
    assert len(res_trunc.output) <= MAX_TOOL_OUTPUT_CHARS
    assert "已截断" in res_trunc.output


# ---------------------------------------------------------------------------
# 8. stream_paper_chat_reply ReAct loop & graceful fallbacks
# ---------------------------------------------------------------------------


def _collect_stream_events(**kwargs) -> list[dict[str, object]]:
    async def _runner() -> list[dict[str, object]]:
        items: list[dict[str, object]] = []
        async for ev in paper_chat.stream_paper_chat_reply(**kwargs):
            items.append(ev)
        return items

    return asyncio.run(_runner())


def test_stream_paper_chat_reply_react_loop_executes_tool_and_injects_history(
    tool_db: Database, monkeypatch: pytest.MonkeyPatch
):
    executor = LibraryReadOnlyToolExecutor(tool_db, current_paper_id="paper_curr")
    config = ApiConfig(
        base_url="https://api.example.invalid/v1",
        api_key="sk-test",
        model="qwen-plus",
    )
    recorded_calls: list[dict[str, object]] = []

    async def fake_stream_once(
        cfg, messages, *, max_tokens=2400, tools=None, thinking_effort="medium"
    ):
        recorded_calls.append(
            {"messages": copy.deepcopy(messages), "tools": tools}
        )
        if len(recorded_calls) == 1:
            yield {
                "type": "tool_calls",
                "tool_calls": [
                    {
                        "id": "call_search_1",
                        "type": "function",
                        "function": {
                            "name": "search_library",
                            "arguments": '{"query": "450 nm/RIU"}',
                        },
                    }
                ],
            }
            return
        yield {"type": "delta", "delta": "对比显示灵敏度为 450 nm/RIU。"}

    monkeypatch.setattr(paper_chat, "_stream_once", fake_stream_once)

    events = _collect_stream_events(
        config=config,
        paper_context="论文标题：Dielectric Metasurface Beam Steering\n【论文全文】\n[P.1 · S001] PB phase.",
        compacted_summary="",
        history_messages=[],
        compacted_until_msg_id=None,
        user_content="文库里哪篇论文提到了 450 nm/RIU？",
        current_attachments=[],
        current_images=[],
        tool_executor=executor,
    )

    assert len(recorded_calls) == 2
    assert recorded_calls[0]["tools"] == LIBRARY_READONLY_TOOLS
    assert recorded_calls[1]["tools"] == LIBRARY_READONLY_TOOLS

    assert [ev["type"] for ev in events] == ["tool_status", "tool_status", "delta"]
    assert events[0]["status"] == "running"
    assert events[0]["tool"] == "search_library"
    assert events[0]["round"] == 1
    assert events[1]["status"] == "done"
    assert events[1]["tool"] == "search_library"
    assert events[1]["round"] == 1
    assert events[2] == {"type": "delta", "delta": "对比显示灵敏度为 450 nm/RIU。"}

    round2_msgs = recorded_calls[1]["messages"]
    assert isinstance(round2_msgs, list)
    assistant_msgs = [m for m in round2_msgs if m.get("role") == "assistant"]
    tool_msgs = [m for m in round2_msgs if m.get("role") == "tool"]
    assert len(assistant_msgs) == 1
    assert assistant_msgs[0]["tool_calls"][0]["id"] == "call_search_1"
    assert len(tool_msgs) == 1
    assert tool_msgs[0]["tool_call_id"] == "call_search_1"
    assert tool_msgs[0]["name"] == "search_library"
    assert "450 nm/RIU" in tool_msgs[0]["content"]


def test_stream_paper_chat_reply_enforces_max_tool_rounds_convergence(
    tool_db: Database, monkeypatch: pytest.MonkeyPatch
):
    executor = LibraryReadOnlyToolExecutor(tool_db, current_paper_id="paper_curr")
    config = ApiConfig(
        base_url="https://api.example.invalid/v1",
        api_key="sk-test",
        model="qwen-plus",
    )
    recorded_calls: list[dict[str, object]] = []

    async def fake_stream_once(
        cfg, messages, *, max_tokens=2400, tools=None, thinking_effort="medium"
    ):
        call_idx = len(recorded_calls) + 1
        recorded_calls.append(
            {"messages": copy.deepcopy(messages), "tools": tools}
        )
        if call_idx <= MAX_TOOL_ROUNDS:
            yield {
                "type": "tool_calls",
                "tool_calls": [
                    {
                        "id": f"call_loop_{call_idx}",
                        "type": "function",
                        "function": {
                            "name": "list_library_papers",
                            "arguments": "{}",
                        },
                    }
                ],
            }
            return
        yield {"type": "delta", "delta": "已达到工具上限，这是收敛后的最终总结。"}

    monkeypatch.setattr(paper_chat, "_stream_once", fake_stream_once)

    events = _collect_stream_events(
        config=config,
        paper_context="论文标题：Demo\n【论文全文】\n[P.1 · S001] Body.",
        compacted_summary="",
        history_messages=[],
        compacted_until_msg_id=None,
        user_content="请持续检索并总结",
        current_attachments=[],
        current_images=[],
        tool_executor=executor,
    )

    assert len(recorded_calls) == MAX_TOOL_ROUNDS + 1
    for i in range(MAX_TOOL_ROUNDS):
        assert recorded_calls[i]["tools"] == LIBRARY_READONLY_TOOLS
    final_call = recorded_calls[-1]
    assert final_call["tools"] is None
    final_msgs = final_call["messages"]
    assert isinstance(final_msgs, list)
    assert final_msgs[-1]["role"] == "system"
    assert f"{MAX_TOOL_ROUNDS} 轮" in final_msgs[-1]["content"]
    assert "停止继续检索" in final_msgs[-1]["content"]

    tool_events = [ev for ev in events if ev["type"] == "tool_status"]
    delta_events = [ev for ev in events if ev["type"] == "delta"]
    assert len(tool_events) == MAX_TOOL_ROUNDS * 2
    assert [ev["round"] for ev in tool_events] == [1, 1, 2, 2, 3, 3, 4, 4]
    assert delta_events == [
        {"type": "delta", "delta": "已达到工具上限，这是收敛后的最终总结。"}
    ]


def test_stream_paper_chat_reply_downgrades_tools_on_http_400(
    tool_db: Database, monkeypatch: pytest.MonkeyPatch
):
    executor = LibraryReadOnlyToolExecutor(tool_db, current_paper_id="paper_curr")
    config = ApiConfig(
        base_url="https://api.example.invalid/v1",
        api_key="sk-test",
        model="legacy-text-model",
    )
    recorded_calls: list[dict[str, object]] = []

    async def fake_stream_once(
        cfg, messages, *, max_tokens=2400, tools=None, thinking_effort="medium"
    ):
        recorded_calls.append(
            {"messages": copy.deepcopy(messages), "tools": tools}
        )
        if len(recorded_calls) == 1:
            raise paper_chat._UpstreamHttpError(400, "tools not supported")
        yield {"type": "delta", "delta": "已切换纯对话模式并回答完成。"}

    monkeypatch.setattr(paper_chat, "_stream_once", fake_stream_once)

    events = _collect_stream_events(
        config=config,
        paper_context="论文标题：Demo\n【论文全文】\n[P.1 · S001] Body.",
        compacted_summary="",
        history_messages=[],
        compacted_until_msg_id=None,
        user_content="解释第一页公式",
        current_attachments=[],
        current_images=[],
        tool_executor=executor,
    )

    assert len(recorded_calls) == 2
    assert recorded_calls[0]["tools"] == LIBRARY_READONLY_TOOLS
    assert recorded_calls[1]["tools"] is None
    assert "list_library_papers" not in recorded_calls[1]["messages"][0]["content"]

    assert len(events) == 2
    assert events[0]["type"] == "notice"
    assert "不支持跨库工具调用" in str(events[0]["message"])
    assert events[1] == {"type": "delta", "delta": "已切换纯对话模式并回答完成。"}


def test_stream_paper_chat_reply_double_downgrade_tools_and_images_on_http_400(
    tool_db: Database, monkeypatch: pytest.MonkeyPatch
):
    executor = LibraryReadOnlyToolExecutor(tool_db, current_paper_id="paper_curr")
    config = ApiConfig(
        base_url="https://api.example.invalid/v1",
        api_key="sk-test",
        model="strict-plain-model",
    )
    recorded_calls: list[dict[str, object]] = []

    async def fake_stream_once(
        cfg, messages, *, max_tokens=2400, tools=None, thinking_effort="medium"
    ):
        recorded_calls.append(
            {"messages": copy.deepcopy(messages), "tools": tools}
        )
        if len(recorded_calls) == 1:
            raise paper_chat._UpstreamHttpError(400, "tools not supported")
        if len(recorded_calls) == 2:
            raise paper_chat._UpstreamHttpError(400, "image_url not supported")
        yield {"type": "delta", "delta": "纯文本无工具降级回答成功。"}

    monkeypatch.setattr(paper_chat, "_stream_once", fake_stream_once)

    events = _collect_stream_events(
        config=config,
        paper_context="论文标题：Demo\n【论文全文】\n[P.1 · S001] Body.",
        compacted_summary="",
        history_messages=[],
        compacted_until_msg_id=None,
        user_content="解释圈选图片里的表达式",
        current_attachments=[ChatAttachmentInput(page_num=1, quote_text="E = h nu")],
        current_images=[_make_png_data_url(64, 64)],
        tool_executor=executor,
    )

    assert len(recorded_calls) == 3
    # Attempt 1: tools + images
    assert recorded_calls[0]["tools"] == LIBRARY_READONLY_TOOLS
    assert isinstance(recorded_calls[0]["messages"][-1]["content"], list)
    # Attempt 2: no tools + images
    assert recorded_calls[1]["tools"] is None
    assert isinstance(recorded_calls[1]["messages"][-1]["content"], list)
    # Attempt 3: no tools + text only
    assert recorded_calls[2]["tools"] is None
    assert isinstance(recorded_calls[2]["messages"][-1]["content"], str)
    assert "E = h nu" in recorded_calls[2]["messages"][-1]["content"]

    assert [ev["type"] for ev in events] == ["notice", "notice", "delta"]
    assert "跨库工具" in str(events[0]["message"])
    assert "图片输入" in str(events[1]["message"])
    assert events[2] == {"type": "delta", "delta": "纯文本无工具降级回答成功。"}


# ---------------------------------------------------------------------------
# 9. End-to-end SSE with tool_status & clean persistence
# ---------------------------------------------------------------------------


def test_stream_message_emits_tool_status_and_persists_clean_assistant_text(
    chat_workspace, monkeypatch: pytest.MonkeyPatch
):
    client, db, paper_id, _ = chat_workspace
    session_id = (
        client.post(f"/api/papers/{paper_id}/chat/sessions", json={})
        .raise_for_status()
        .json()["id"]
    )

    async def fake_stream_reply(**kwargs):
        assert isinstance(kwargs.get("tool_executor"), LibraryReadOnlyToolExecutor)
        yield {
            "type": "tool_status",
            "tool": "search_library",
            "label": "正在跨库检索「dispersion」…",
            "status": "running",
            "round": 1,
        }
        yield {
            "type": "tool_status",
            "tool": "search_library",
            "label": "跨库检索「dispersion」命中 1 篇共 1 处",
            "status": "done",
            "round": 1,
        }
        yield {"type": "delta", "delta": "结合文库检索，"}
        yield {"type": "delta", "delta": "色散结论见 [P.1]。"}

    monkeypatch.setattr(research_api, "stream_paper_chat_reply", fake_stream_reply)

    resp = client.post(
        f"/api/papers/{paper_id}/chat/sessions/{session_id}/messages/stream",
        json={
            "use_server_default": False,
            "base_url": "https://api.invalid/v1",
            "api_key": "test-key",
            "model": "qwen-plus",
            "content": "对比文库中关于 dispersion 的论述",
            "current_page": 1,
        },
    )

    assert resp.status_code == 200
    events = _parse_sse_events(resp.text)
    assert [ev["type"] for ev in events] == [
        "meta",
        "tool_status",
        "tool_status",
        "delta",
        "delta",
        "done",
    ]
    assert events[1] == {
        "type": "tool_status",
        "tool": "search_library",
        "label": "正在跨库检索「dispersion」…",
        "status": "running",
        "round": 1,
    }
    assert events[2] == {
        "type": "tool_status",
        "tool": "search_library",
        "label": "跨库检索「dispersion」命中 1 篇共 1 处",
        "status": "done",
        "round": 1,
    }

    expected_clean_text = "结合文库检索，色散结论见 [P.1]。"
    assert events[-1]["assistant_message"]["content"] == expected_clean_text

    record = research_storage.get_chat_session_record(db, paper_id, session_id)
    assert record is not None
    _, stored_messages, _, _ = record
    assert [m.role for m in stored_messages] == ["user", "assistant"]
    assert stored_messages[1].content == expected_clean_text
    assert "正在跨库检索" not in stored_messages[1].content
    assert "search_library" not in stored_messages[1].content


# ---------------------------------------------------------------------------
# 10. Tool call delta merging helpers
# ---------------------------------------------------------------------------


def test_merge_and_finalize_tool_call_deltas_concatenates_split_arguments():
    acc: dict[int, dict[str, object]] = {}

    chunk_list = [
        [
            {
                "index": 1,
                "id": "call_b",
                "type": "function",
                "function": {"name": "list_library_papers", "arguments": '{"qu'},
            },
            {
                "index": 0,
                "id": "call_a",
                "type": "function",
                "function": {"name": "search_library", "arguments": '{"query": '},
            },
        ],
        [
            {
                "index": 0,
                "function": {"name": "search_library", "arguments": '"metasurface", '},
            },
            {
                "index": 1,
                "function": {"arguments": 'ery": "lens"}'},
            },
        ],
        [
            {
                "index": 0,
                "function": {"arguments": '"scope": "all"}'},
            },
        ],
    ]

    for raw_calls in chunk_list:
        paper_chat._merge_tool_call_deltas(acc, raw_calls)

    finalized = paper_chat._finalize_tool_calls(acc)
    assert len(finalized) == 2

    assert finalized[0]["id"] == "call_a"
    assert finalized[0]["type"] == "function"
    assert finalized[0]["function"]["name"] == "search_library"
    assert json.loads(finalized[0]["function"]["arguments"]) == {
        "query": "metasurface",
        "scope": "all",
    }

    assert finalized[1]["id"] == "call_b"
    assert finalized[1]["type"] == "function"
    assert finalized[1]["function"]["name"] == "list_library_papers"
    assert json.loads(finalized[1]["function"]["arguments"]) == {"query": "lens"}


# ---------------------------------------------------------------------------
# 11. Tool 4: read_paper_notes (strictly read-only & sanitizes comments/images)
# ---------------------------------------------------------------------------


def test_tool_read_paper_notes_sanitizes_and_never_writes_empty_note(tool_db: Database):
    from app.research_models import HighlightCreate

    # Seed note with HTML comment and both markdown and bare base64 images
    b64_img = _make_png_data_url(32, 32)
    raw_note = (
        "<!-- paperlens:meta hidden -->\n"
        "关键结论：PB 相位调控效率较高。\n\n"
        f"![公式截图]({b64_img})\n\n"
        f"补充原图：{b64_img}\n"
    )
    tool_db.upsert_note("paper_curr", raw_note)
    research_storage.create_highlight(
        tool_db,
        "paper_curr",
        HighlightCreate(
            page_num=1,
            color="yellow",
            rects=[(0.1, 0.1, 0.5, 0.2)],
            quote_text="Pancharatnam-Berry phase modulation.",
            note_text="核心机制",
        ),
    )

    # Ensure paper_long has ZERO rows in notes table before reading (create_paper may seed one)
    with tool_db.connect() as conn:
        conn.execute("DELETE FROM notes WHERE paper_id = ?", ("paper_long",))
        before_count = conn.execute(
            "SELECT COUNT(*) FROM notes WHERE paper_id = ?", ("paper_long",)
        ).fetchone()[0]
    assert before_count == 0

    executor = LibraryReadOnlyToolExecutor(tool_db, current_paper_id="paper_curr")

    assert (
        executor.running_label("read_paper_notes", {"paper_id": "current"})
        == "正在查阅当前论文的个人笔记与高亮…"
    )
    res_curr = executor.execute("read_paper_notes", json.dumps({"paper_id": "current"}))
    assert res_curr.status == "done"
    assert res_curr.done_label == "已读取个人笔记与 1 条高亮"
    assert "关键结论：PB 相位调控效率较高。" in res_curr.output
    assert "paperlens:meta" not in res_curr.output
    assert "data:image/" not in res_curr.output
    assert res_curr.output.count("[附带截图]") == 2
    assert "Pancharatnam-Berry phase modulation." in res_curr.output
    assert "核心机制" in res_curr.output

    # include_highlights=False omits highlight section
    res_no_hl = executor.execute(
        "read_paper_notes",
        json.dumps({"paper_id": "current", "include_highlights": False}),
    )
    assert res_no_hl.status == "done"
    assert res_no_hl.done_label == "已读取个人笔记"
    assert "高亮摘录与批注" not in res_no_hl.output

    # Reading empty paper MUST NOT insert into notes table
    res_empty = executor.execute(
        "read_paper_notes", json.dumps({"paper_id": "paper_long"})
    )
    assert res_empty.status == "done"
    assert res_empty.done_label == "该论文暂无个人笔记与高亮"
    with tool_db.connect() as conn:
        after_count = conn.execute(
            "SELECT COUNT(*) FROM notes WHERE paper_id = ?", ("paper_long",)
        ).fetchone()[0]
    assert after_count == 0


# ---------------------------------------------------------------------------
# 12. Tool 5: search_academic_web & academic_search.py safety guardrails
# ---------------------------------------------------------------------------


_SAMPLE_ARXIV_ATOM = """<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/abs/2401.12345v1</id>
    <published>2024-01-22T18:00:00Z</published>
    <title>Metalens Dispersion Engineering\n  for Broadband Imaging</title>
    <summary>We present an achromatic metalens using coupled resonators.</summary>
    <author><name>Alice Zhang</name></author>
    <author><name>Bob Li</name></author>
    <link rel="alternate" type="text/html" href="http://arxiv.org/abs/2401.12345v1"/>
  </entry>
  <entry>
    <id>http://arxiv.org/abs/2402.54321v2</id>
    <published>2024-02-10T10:00:00Z</published>
    <title>Inverse Design of Dielectric Metasurfaces</title>
    <summary>Gradient-based topology optimization accelerates nanophotonic design.</summary>
    <author><name>Carol Wang</name></author>
  </entry>
</feed>
"""


def test_academic_search_openalex_abstract_doi_and_auto_dedupe():
    from app.services import academic_search

    abstract = academic_search.reconstruct_openalex_abstract(
        {"High": [0], "efficiency": [1], "metasurface": [2, 5], "lens": [3], "for": [4]}
    )
    assert abstract == "High efficiency metasurface lens for metasurface"
    assert academic_search.reconstruct_openalex_abstract(None) == ""

    requested_urls: list[tuple[str, dict[str, str]]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requested_urls.append((str(request.url), dict(request.url.params)))
        if request.url.host == "api.openalex.org":
            if "filter" in request.url.params:
                return httpx.Response(
                    200,
                    json={
                        "results": [
                            {
                                "display_name": "Broadband Metalens DOI Paper",
                                "publication_year": 2023,
                                "cited_by_count": 42,
                                "doi": "https://doi.org/10.1038/s41566-023-00001-x",
                                "authorships": [{"author": {"display_name": "Jane Doe"}}],
                                "primary_location": {"source": {"display_name": "Nature Photonics"}},
                                "abstract_inverted_index": {"Achromatic": [0], "focusing": [1], "achieved.": [2]},
                            }
                        ]
                    },
                )
            # Keyword search returns only 2 items, one duplicating the first arXiv title
            return httpx.Response(
                200,
                json={
                    "results": [
                        {
                            "display_name": "Metalens Dispersion Engineering for Broadband Imaging",
                            "publication_year": 2024,
                            "cited_by_count": 10,
                            "doi": "https://doi.org/10.1109/example.1",
                            "authorships": [{"author": {"display_name": "Alice Zhang"}}],
                            "primary_location": {"source": {"display_name": "Optica"}},
                            "abstract_inverted_index": {"OpenAlex": [0], "abstract.": [1]},
                        },
                        {
                            "display_name": "Plasmonic Lattice Resonance Review",
                            "publication_year": 2022,
                            "cited_by_count": 88,
                            "doi": "https://doi.org/10.1021/example.2",
                            "authorships": [{"author": {"display_name": "Dan Wu"}}],
                            "primary_location": {"source": {"display_name": "ACS Nano"}},
                            "abstract_inverted_index": {"Review": [0], "paper.": [1]},
                        },
                    ]
                },
            )
        if request.url.host == "export.arxiv.org":
            return httpx.Response(200, text=_SAMPLE_ARXIV_ATOM)
        return httpx.Response(404)

    async def _run():
        transport = httpx.MockTransport(handler)
        async with httpx.AsyncClient(transport=transport, follow_redirects=False) as client:
            res_doi = await academic_search.search_academic_literature(
                "https://doi.org/10.1038/s41566-023-00001-x",
                source="openalex",
                client=client,
            )
            res_auto_arxiv = await academic_search.search_academic_literature(
                "arXiv:2401.12345",
                source="auto",
                client=client,
            )
            res_auto_merge = await academic_search.search_academic_literature(
                "broadband metalens",
                source="auto",
                limit=5,
                client=client,
            )
        return res_doi, res_auto_arxiv, res_auto_merge

    res_doi, res_auto_arxiv, res_auto_merge = asyncio.run(_run())

    # DOI exact lookup uses filter=doi:https://doi.org/...
    assert requested_urls[0][1]["filter"] == "doi:https://doi.org/10.1038/s41566-023-00001-x"
    assert len(res_doi.papers) == 1
    assert res_doi.papers[0].abstract == "Achromatic focusing achieved."
    assert res_doi.papers[0].cited_by_count == 42
    assert res_doi.papers[0].venue == "Nature Photonics"

    # auto mode with arXiv ID goes straight to arXiv with id_list
    assert res_auto_arxiv.sources_used == ["arXiv"]
    assert requested_urls[1][1]["id_list"] == "2401.12345"
    assert res_auto_arxiv.papers[0].arxiv_id == "2401.12345v1"
    assert res_auto_arxiv.papers[0].year == 2024
    assert res_auto_arxiv.papers[0].authors == ["Alice Zhang", "Bob Li"]
    assert res_auto_arxiv.papers[0].link == "https://arxiv.org/abs/2401.12345v1"

    # auto mode with <3 OpenAlex results supplements from arXiv and deduplicates normalized title
    assert res_auto_merge.sources_used == ["OpenAlex", "arXiv"]
    titles = [p.title for p in res_auto_merge.papers]
    assert titles == [
        "Metalens Dispersion Engineering for Broadband Imaging",
        "Plasmonic Lattice Resonance Review",
        "Inverse Design of Dielectric Metasurfaces",
    ]


def test_academic_search_timeout_and_ssrf_redirect_protection():
    from app.services import academic_search

    def timeout_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out", request=request)

    def ssrf_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(302, headers={"Location": "https://evil.example.invalid/secret"})

    def http_downgrade_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(301, headers={"Location": "http://export.arxiv.org/api/query"})

    async def _run():
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(timeout_handler), follow_redirects=False
        ) as c1:
            r_timeout = await academic_search.search_academic_literature(
                "metasurface", source="openalex", client=c1
            )
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(ssrf_handler), follow_redirects=False
        ) as c2:
            r_ssrf = await academic_search.search_academic_literature(
                "metasurface", source="openalex", client=c2
            )
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(http_downgrade_handler), follow_redirects=False
        ) as c3:
            r_downgrade = await academic_search.search_academic_literature(
                "metasurface", source="arxiv", client=c3
            )
        return r_timeout, r_ssrf, r_downgrade

    r_timeout, r_ssrf, r_downgrade = asyncio.run(_run())

    assert not r_timeout.papers
    assert any("超时" in e for e in r_timeout.errors)
    assert "超时" in academic_search.format_academic_results(r_timeout)

    assert not r_ssrf.papers
    assert any("非白名单" in e for e in r_ssrf.errors)

    assert not r_downgrade.papers
    assert any("非白名单或非 HTTPS" in e for e in r_downgrade.errors)


def test_tool_execute_async_runs_academic_search(
    tool_db: Database, monkeypatch: pytest.MonkeyPatch
):
    from app.services import academic_search

    async def fake_search(query, *, source="auto", limit=5, client=None):
        return academic_search.AcademicSearchResult(
            query=query,
            source_mode=source,
            sources_used=["OpenAlex"],
            papers=[
                academic_search.AcademicPaper(
                    title="Mocked Optical Paper",
                    authors=["Alice"],
                    year=2025,
                    venue="Optica",
                    abstract="A" * 500,
                    link="https://doi.org/10.1364/mock",
                    source="openalex",
                    cited_by_count=7,
                )
            ],
        )

    monkeypatch.setattr(
        "app.services.paper_chat_tools.search_academic_literature", fake_search
    )
    executor = LibraryReadOnlyToolExecutor(tool_db, current_paper_id="paper_curr")
    sync_res = executor.execute("search_academic_web", json.dumps({"query": "optical"}))
    assert sync_res.status == "error"

    async_res = asyncio.run(
        executor.execute_async("search_academic_web", json.dumps({"query": "optical"}))
    )
    assert async_res.status == "done"
    assert async_res.done_label == "已检索到 1 篇外部学术文献"
    assert "Mocked Optical Paper" in async_res.output
    assert "https://doi.org/10.1364/mock" in async_res.output


# ---------------------------------------------------------------------------
# 13. Thinking effort mapping, 400 strip-and-retry, reasoning_content SSE
# ---------------------------------------------------------------------------


def test_apply_thinking_params_vendor_mapping():
    dash_url = "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions"

    expected_dash = {
        "off": {"enable_thinking": False},
        "low": {"enable_thinking": True, "thinking_budget": 2048},
        "medium": {"enable_thinking": True, "thinking_budget": 6144},
        "high": {"enable_thinking": True, "thinking_budget": 16384},
    }
    for effort, expected in expected_dash.items():
        p: dict[str, object] = {}
        paper_chat._apply_thinking_params(p, dash_url, "qwen3.5-plus", effort)  # type: ignore[arg-type]
        assert p == expected

    # DeepSeek
    p_ds_off: dict[str, object] = {}
    paper_chat._apply_thinking_params(p_ds_off, "https://api.deepseek.com/v1/chat/completions", "deepseek-reasoner", "off")
    assert p_ds_off == {}

    p_ds_med: dict[str, object] = {}
    paper_chat._apply_thinking_params(p_ds_med, "https://api.deepseek.com/v1/chat/completions", "deepseek-chat", "medium")
    assert p_ds_med == {"thinking": {"type": "enabled"}}

    # Reasoning models (o1/o3/o4/gpt-5/gemini-2.5/gemini-3)
    for model_name in ("o3-mini", "o4-mini", "gpt-5", "gemini-2.5-pro", "gemini-3-flash"):
        p_off: dict[str, object] = {}
        paper_chat._apply_thinking_params(p_off, "https://api.example.invalid/v1/chat/completions", model_name, "off")
        assert p_off == {}
        p_high: dict[str, object] = {}
        paper_chat._apply_thinking_params(p_high, "https://api.example.invalid/v1/chat/completions", model_name, "high")
        assert p_high == {"reasoning_effort": "high"}


def test_stream_once_strips_all_thinking_params_on_400_and_emits_reasoning_content(
    monkeypatch: pytest.MonkeyPatch,
):
    captured_payloads: list[dict[str, object]] = []

    class FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return None

        def stream(self, method, url, headers=None, json=None):
            captured_payloads.append(copy.deepcopy(json))
            payload = json or {}
            reject_thinking = any(
                k in payload for k in ("enable_thinking", "thinking_budget")
            )

            class FakeStreamResp:
                def __init__(self):
                    self.status_code = 400 if reject_thinking else 200
                    self.headers = {"content-type": "text/event-stream"}

                async def __aenter__(self):
                    return self

                async def __aexit__(self, *args):
                    return None

                async def aread(self):
                    return b'{"error": "thinking params unsupported"}'

                async def aiter_lines(self):
                    lines = [
                        'data: {"choices":[{"delta":{"reasoning_content":"先推导边界条件"}}]}',
                        'data: {"choices":[{"delta":{"reasoning":"再验证量纲"}}]}',
                        'data: {"choices":[{"delta":{"content":"最终答案如下。"}}]}',
                        "data: [DONE]",
                    ]
                    for line in lines:
                        yield line

            return FakeStreamResp()

    monkeypatch.setattr(paper_chat.httpx, "AsyncClient", FakeAsyncClient)

    cfg = ApiConfig(
        base_url="https://dashscope.aliyuncs.com/compatible-mode/v1",
        api_key="sk-test",
        model="qwen3.5-plus",
    )

    async def _run():
        items = []
        async for ev in paper_chat._stream_once(
            cfg,
            [{"role": "user", "content": "推导"}],
            thinking_effort="high",
        ):
            items.append(ev)
        return items

    events = asyncio.run(_run())
    assert len(captured_payloads) == 3
    assert captured_payloads[0]["enable_thinking"] is True
    assert captured_payloads[0]["thinking_budget"] == 16384
    assert "stream_options" not in captured_payloads[1]
    assert "enable_thinking" not in captured_payloads[2]
    assert "thinking_budget" not in captured_payloads[2]
    assert events == [
        {"type": "thinking", "delta": "先推导边界条件"},
        {"type": "thinking", "delta": "再验证量纲"},
        {"type": "delta", "delta": "最终答案如下。"},
    ]


def test_stream_message_forwards_thinking_sse_without_persisting_it(
    chat_workspace, monkeypatch: pytest.MonkeyPatch
):
    client, db, paper_id, _ = chat_workspace
    session_id = (
        client.post(f"/api/papers/{paper_id}/chat/sessions", json={})
        .raise_for_status()
        .json()["id"]
    )
    captured: dict[str, object] = {}

    async def fake_stream_reply(**kwargs):
        captured.update(kwargs)
        yield {"type": "thinking", "delta": "正在检查 P.1 耦合定义…"}
        yield {"type": "delta", "delta": "结论见 [P.1]。"}

    monkeypatch.setattr(research_api, "stream_paper_chat_reply", fake_stream_reply)

    resp = client.post(
        f"/api/papers/{paper_id}/chat/sessions/{session_id}/messages/stream",
        json={
            "use_server_default": False,
            "base_url": "https://api.invalid/v1",
            "api_key": "test-key",
            "model": "qwen3.5-plus",
            "content": "分析耦合定义",
            "current_page": 1,
            "thinking_effort": "high",
        },
    )

    assert resp.status_code == 200
    assert captured["thinking_effort"] == "high"
    assert captured["current_page"] == 1
    events = _parse_sse_events(resp.text)
    assert [ev["type"] for ev in events] == ["meta", "thinking", "delta", "done"]
    assert events[1] == {"type": "thinking", "delta": "正在检查 P.1 耦合定义…"}
    assert events[3]["assistant_message"]["content"] == "结论见 [P.1]。"

    record = research_storage.get_chat_session_record(db, paper_id, session_id)
    assert record is not None
    _, stored_messages, _, _ = record
    assert stored_messages[1].content == "结论见 [P.1]。"
    assert "正在检查 P.1 耦合定义" not in stored_messages[1].content


def test_build_chat_messages_upgraded_prompt_and_cache_safe_env_context():
    history = [
        _make_msg("m1", "user", "第 1 页摘要讲什么？"),
        _make_msg("m2", "assistant", "总结见 [P.1]。"),
    ]
    msgs_p3 = paper_chat.build_chat_messages(
        paper_context="论文标题：Demo\n总页数：12 页\n【论文全文】\n[P.1 · S001] Body",
        compacted_summary="",
        history_messages=history,
        compacted_until_msg_id=None,
        user_content="这一页的公式怎么来的？",
        current_attachments=[],
        current_images=[],
        include_images=False,
        enable_tools=True,
        current_page=3,
        current_year_month="2026-12",
    )
    msgs_p6 = paper_chat.build_chat_messages(
        paper_context="论文标题：Demo\n总页数：12 页\n【论文全文】\n[P.1 · S001] Body",
        compacted_summary="",
        history_messages=history,
        compacted_until_msg_id=None,
        user_content="这一页的实验参数合理吗？",
        current_attachments=[],
        current_images=[],
        include_images=False,
        enable_tools=True,
        current_page=6,
        current_year_month="2026-12",
    )

    sys_prompt = msgs_p3[0]["content"]
    # Static system prefix stays byte-identical across page turns for prompt caching
    assert sys_prompt == msgs_p6[0]["content"]
    assert "当前时间：2026-12" in sys_prompt
    assert "【当前阅读位置：" not in sys_prompt
    assert "严格区分「论文原文表述」与「你的补充推导/背景解释」" in sys_prompt
    assert "推导公式时先明确关键变量的物理/数学含义再分步展开" in sys_prompt
    assert "上方正文默认略去了末尾参考文献列表以省上下文" in sys_prompt
    assert 'read_paper_pages(paper_id="current", ...)' in sys_prompt
    assert "不要给外部摘要乱加 [P.x]" in sys_prompt

    # Prior history user message is untouched; current turn carries current_page
    assert "【当前阅读位置：" not in msgs_p6[1]["content"]
    assert msgs_p6[-1]["content"].startswith("【当前阅读位置：P.6】")
    assert "用户问题：这一页的实验参数合理吗？" in msgs_p6[-1]["content"]


# ---------------------------------------------------------------------------
# 13. Reader profile & search_chat_history
# ---------------------------------------------------------------------------


def test_reader_profile_storage_readonly_and_persistence(tmp_path: Path):
    fresh_db = Database(tmp_path / "fresh_profile.db", data_dir=tmp_path / "data")

    # On an initialized DB, reading never inserts a default row
    initial = research_storage.get_reader_profile(fresh_db)
    assert initial.content == ""
    assert initial.updated_at is None
    with fresh_db.connect() as conn:
        count = conn.execute("SELECT COUNT(*) FROM reader_profile").fetchone()[0]
        assert count == 0

    # On a legacy DB without the table, reading never implicitly creates the table
    with fresh_db.connect() as conn:
        conn.execute("DROP TABLE IF EXISTS reader_profile")
    legacy_read = research_storage.get_reader_profile(fresh_db)
    assert legacy_read.content == ""
    assert legacy_read.updated_at is None
    with fresh_db.connect() as conn:
        row = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='reader_profile'"
        ).fetchone()
    assert row is None

    saved = research_storage.save_reader_profile(
        fresh_db, "  方向：超表面光学\r\n偏好：先物理图像后推导\r保留中间步骤  "
    )
    assert saved.content == "方向：超表面光学\n偏好：先物理图像后推导\n保留中间步骤"
    assert saved.updated_at is not None

    loaded = research_storage.get_reader_profile(fresh_db)
    assert loaded.content == saved.content
    assert loaded.updated_at == saved.updated_at

    cleared = research_storage.save_reader_profile(fresh_db, "  \r\n ")
    assert cleared.content == ""
    assert research_storage.get_reader_profile(fresh_db).content == ""


def test_reader_profile_rest_api_crud_and_validation(chat_workspace):
    client, _, _, _ = chat_workspace

    r0 = client.get("/api/reader-profile")
    assert r0.status_code == 200
    assert r0.json() == {"content": "", "updated_at": None}

    r1 = client.put(
        "/api/reader-profile",
        json={"content": "研究方向：微纳光学\r\n偏好：推导尽量详细"},
    )
    assert r1.status_code == 200
    body1 = r1.json()
    assert body1["content"] == "研究方向：微纳光学\n偏好：推导尽量详细"
    assert body1["updated_at"] is not None

    r2 = client.get("/api/reader-profile")
    assert r2.status_code == 200
    assert r2.json() == body1

    r_too_long = client.put(
        "/api/reader-profile",
        json={"content": "a" * (READER_PROFILE_MAX_CHARS + 1)},
    )
    assert r_too_long.status_code == 422
    assert client.get("/api/reader-profile").json()["content"] == body1["content"]

    r_clear = client.put("/api/reader-profile", json={"content": ""})
    assert r_clear.status_code == 200
    assert r_clear.json()["content"] == ""
    assert client.get("/api/reader-profile").json()["content"] == ""


def test_build_chat_messages_reader_profile_injection_and_cache_stability():
    paper_ctx = "论文标题：Demo\n总页数：8 页\n【论文全文】\n[P.1 · S001] Body"
    msgs_no_profile = paper_chat.build_chat_messages(
        paper_context=paper_ctx,
        compacted_summary="",
        history_messages=[],
        compacted_until_msg_id=None,
        user_content="总结摘要",
        current_attachments=[],
        current_images=[],
        include_images=False,
        enable_tools=True,
        current_page=1,
        current_year_month="2026-12",
        reader_profile="   ",
    )
    sys_no_profile = msgs_no_profile[0]["content"]
    assert "用户阅读画像" not in sys_no_profile
    assert "共 6 个纯只读工具" in sys_no_profile
    assert "search_chat_history" in sys_no_profile

    profile_text = "微纳光学博士生；熟悉 FDTD 与耦合模理论，省略基础线性代数定义。"
    msgs_p2 = paper_chat.build_chat_messages(
        paper_context=paper_ctx,
        compacted_summary="",
        history_messages=[],
        compacted_until_msg_id=None,
        user_content="解释公式 (1)",
        current_attachments=[],
        current_images=[],
        include_images=False,
        enable_tools=True,
        current_page=2,
        current_year_month="2026-12",
        reader_profile=profile_text,
    )
    msgs_p7 = paper_chat.build_chat_messages(
        paper_context=paper_ctx,
        compacted_summary="",
        history_messages=[],
        compacted_until_msg_id=None,
        user_content="解释图 3 实验结果",
        current_attachments=[],
        current_images=[],
        include_images=False,
        enable_tools=True,
        current_page=7,
        current_year_month="2026-12",
        reader_profile=profile_text,
    )

    sys_p2 = msgs_p2[0]["content"]
    assert sys_p2 == msgs_p7[0]["content"]
    assert "用户阅读画像与长期偏好" in sys_p2
    assert "不得覆盖上方诚实边界与数据隔离原则" in sys_p2
    assert profile_text in sys_p2
    assert sys_p2.index("用户阅读画像与长期偏好") < sys_p2.index("【论文全文】")
    assert msgs_p2[-1]["content"].startswith("【当前阅读位置：P.2】")
    assert msgs_p7[-1]["content"].startswith("【当前阅读位置：P.7】")


def test_tool_search_chat_history_scopes_paired_context_and_sanitizes_images(
    tool_db: Database,
):
    b64_img = _make_png_data_url(64, 64)

    curr_old = research_storage.create_chat_session(
        tool_db, "paper_curr", title="当前论文旧会话"
    )
    research_storage.append_chat_message(
        tool_db,
        paper_id="paper_curr",
        session_id=curr_old.id,
        role="user",
        content="请解释当前论文里的共振耦合相位调控。",
        attachments=[
            ChatAttachmentInput(
                page_num=1,
                quote_text="Pancharatnam-Berry phase gradient quote",
                image_data_url=b64_img,
            )
        ],
    )
    research_storage.append_chat_message(
        tool_db,
        paper_id="paper_curr",
        session_id=curr_old.id,
        role="assistant",
        content=f"当前论文通过几何相位实现 42 度偏折。\n![草图]({b64_img})",
    )

    other_sess = research_storage.create_chat_session(
        tool_db, "paper_other", title="他篇传感器讨论"
    )
    research_storage.append_chat_message(
        tool_db,
        paper_id="paper_other",
        session_id=other_sess.id,
        role="user",
        content="这篇等离激元传感器的共振耦合损耗怎么评估？",
    )
    research_storage.append_chat_message(
        tool_db,
        paper_id="paper_other",
        session_id=other_sess.id,
        role="assistant",
        content="该器件灵敏度达到 450 nm/RIU，并对比了介质波导约束。",
    )

    executor = LibraryReadOnlyToolExecutor(tool_db, current_paper_id="paper_curr")

    res_all = executor.execute(
        "search_chat_history",
        json.dumps({"query": "共振耦合", "scope": "all"}),
    )
    assert res_all.status == "done"
    assert "《Dielectric Metasurface Beam Steering》（当前论文）" in res_all.output
    assert "《Plasmonic Biosensor Cavity Review》（文库他篇）" in res_all.output
    assert "[用户提问]" in res_all.output
    assert "[当时回答摘要]" in res_all.output
    assert "42 度偏折" in res_all.output
    assert "data:image/" not in res_all.output
    assert "base64," not in res_all.output

    res_curr = executor.execute(
        "search_chat_history",
        json.dumps({"query": "共振耦合", "scope": "current_paper"}),
    )
    assert res_curr.status == "done"
    assert "paper_id=paper_curr" in res_curr.output
    assert "paper_id=paper_other" not in res_curr.output

    res_other = executor.execute(
        "search_chat_history",
        json.dumps({"query": "共振耦合", "scope": "other_papers"}),
    )
    assert res_other.status == "done"
    assert "paper_id=paper_other" in res_other.output
    assert "paper_id=paper_curr" not in res_other.output

    # Hitting an assistant answer attaches the preceding user question
    res_asst = executor.execute(
        "search_chat_history",
        json.dumps({"query": "450 nm/RIU", "scope": "other_papers"}),
    )
    assert res_asst.status == "done"
    assert "[AI 回答]" in res_asst.output
    assert "[对应提问]" in res_asst.output
    assert "共振耦合损耗怎么评估" in res_asst.output

    # Attachment quote_text remains searchable while image payload is stripped
    res_quote = executor.execute(
        "search_chat_history",
        json.dumps({"query": "gradient quote", "scope": "current_paper"}),
    )
    assert res_quote.status == "done"
    assert "[附带圈选摘录：Pancharatnam-Berry phase gradient quote]" in res_quote.output
    assert "data:image/" not in res_quote.output
    assert "base64," not in res_quote.output


def test_tool_search_chat_history_excludes_active_turns_and_recalls_pre_compact(
    tool_db: Database,
):
    sess = research_storage.create_chat_session(
        tool_db, "paper_curr", title="长对话压缩测试"
    )
    m1, _ = research_storage.append_chat_message(
        tool_db,
        paper_id="paper_curr",
        session_id=sess.id,
        role="user",
        content="早期问题：超表面色散补偿的群延迟公式是什么？",
    )
    m2, _ = research_storage.append_chat_message(
        tool_db,
        paper_id="paper_curr",
        session_id=sess.id,
        role="assistant",
        content="早期回答：群延迟需要与波长平方成反比以消除色散。",
    )
    research_storage.save_chat_compaction(
        tool_db,
        paper_id="paper_curr",
        session_id=sess.id,
        summary_text="压缩摘要：已讨论色散补偿基础。",
        until_msg_id=m2.id,
    )
    m3, _ = research_storage.append_chat_message(
        tool_db,
        paper_id="paper_curr",
        session_id=sess.id,
        role="user",
        content="当前活跃提问：色散补偿在 1550 nm 的带宽上限是多少？",
    )
    m4, _ = research_storage.append_chat_message(
        tool_db,
        paper_id="paper_curr",
        session_id=sess.id,
        role="assistant",
        content="当前活跃回答：在 1550 nm 下色散补偿带宽可达 120 nm。",
    )

    record = research_storage.get_chat_session_record(tool_db, "paper_curr", sess.id)
    assert record is not None
    _, all_msgs, _, until_id = record
    active_ids = {
        m.id for m in paper_chat.select_active_history(all_msgs, until_id)
    }
    assert active_ids == {m3.id, m4.id}

    executor = LibraryReadOnlyToolExecutor(
        tool_db,
        current_paper_id="paper_curr",
        current_session_id=sess.id,
        active_message_ids=active_ids,
    )

    # Pre-compact messages in the SAME session are recalled
    res_pre = executor.execute(
        "search_chat_history",
        json.dumps({"query": "色散补偿", "scope": "current_paper"}),
    )
    assert res_pre.status == "done"
    assert "群延迟公式" in res_pre.output or "波长平方成反比" in res_pre.output
    assert "带宽上限" not in res_pre.output
    assert "120 nm" not in res_pre.output
    assert "压缩摘要" not in res_pre.output

    # Active-only keywords are excluded (no self-search recursion)
    res_active = executor.execute(
        "search_chat_history",
        json.dumps({"query": "120 nm", "scope": "current_paper"}),
    )
    assert res_active.status == "done"
    assert "未找到" in res_active.output


def test_tool_search_chat_history_zero_write_and_edge_cases(
    tmp_path: Path, tool_db: Database
):
    # Legacy DB without chat tables: returns friendly message and never creates tables
    fresh_db = Database(tmp_path / "no_chat.db", data_dir=tmp_path / "no_chat_data")
    with fresh_db.connect() as conn:
        conn.execute("DROP TABLE IF EXISTS paper_chat_messages")
        conn.execute("DROP TABLE IF EXISTS paper_chat_sessions")
    fresh_exec = LibraryReadOnlyToolExecutor(fresh_db, current_paper_id="paper_x")

    res_missing_tbl = fresh_exec.execute(
        "search_chat_history", json.dumps({"query": "耦合模"})
    )
    assert res_missing_tbl.status == "done"
    assert res_missing_tbl.output == "当前论文库尚未记录任何历史对话。"
    with fresh_db.connect() as conn:
        tbls = {
            r[0]
            for r in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            ).fetchall()
        }
    assert "paper_chat_sessions" not in tbls
    assert "paper_chat_messages" not in tbls

    executor = LibraryReadOnlyToolExecutor(tool_db, current_paper_id="paper_curr")
    res_empty_query = executor.execute(
        "search_chat_history", json.dumps({"query": "   "})
    )
    assert res_empty_query.status == "error"
    assert "不能为空" in res_empty_query.output

    # Ensure tables exist before counting rows
    research_storage.list_chat_sessions(tool_db, "paper_curr")
    with tool_db.connect() as conn:
        before_sessions = conn.execute(
            "SELECT COUNT(*) FROM paper_chat_sessions"
        ).fetchone()[0]
        before_msgs = conn.execute(
            "SELECT COUNT(*) FROM paper_chat_messages"
        ).fetchone()[0]

    res_miss = executor.execute(
        "search_chat_history", json.dumps({"query": "完全不存在的冷门词xyz"})
    )
    assert res_miss.status == "done"
    assert "未找到" in res_miss.output

    with tool_db.connect() as conn:
        after_sessions = conn.execute(
            "SELECT COUNT(*) FROM paper_chat_sessions"
        ).fetchone()[0]
        after_msgs = conn.execute(
            "SELECT COUNT(*) FROM paper_chat_messages"
        ).fetchone()[0]
    assert after_sessions == before_sessions
    assert after_msgs == before_msgs


def test_stream_message_e2e_injects_reader_profile_and_executes_search_chat_history(
    chat_workspace, monkeypatch: pytest.MonkeyPatch
):
    client, db, paper_id, other_paper_id = chat_workspace

    profile_content = "光学工程方向博士，偏好物理机制先行的推导方式。"
    put_resp = client.put("/api/reader-profile", json={"content": profile_content})
    assert put_resp.status_code == 200

    other_sess = research_storage.create_chat_session(
        db, other_paper_id, title="对照组增强因子"
    )
    research_storage.append_chat_message(
        db,
        paper_id=other_paper_id,
        session_id=other_sess.id,
        role="user",
        content="对照组论文的局域场增强因子是多少？",
    )
    research_storage.append_chat_message(
        db,
        paper_id=other_paper_id,
        session_id=other_sess.id,
        role="assistant",
        content="对照组在共振波长处的局域场增强因子约为 28 倍。",
    )

    curr_sess_id = (
        client.post(f"/api/papers/{paper_id}/chat/sessions", json={})
        .raise_for_status()
        .json()["id"]
    )

    recorded_calls: list[dict[str, object]] = []

    async def fake_stream_once(
        cfg, messages, *, max_tokens=2400, tools=None, thinking_effort="medium"
    ):
        recorded_calls.append(
            {"messages": copy.deepcopy(messages), "tools": tools}
        )
        if len(recorded_calls) == 1:
            yield {
                "type": "tool_calls",
                "tool_calls": [
                    {
                        "id": "call_hist_e2e",
                        "type": "function",
                        "function": {
                            "name": "search_chat_history",
                            "arguments": json.dumps(
                                {
                                    "query": "局域场增强因子",
                                    "scope": "other_papers",
                                },
                                ensure_ascii=False,
                            ),
                        },
                    }
                ],
            }
            return
        yield {
            "type": "delta",
            "delta": "过往讨论中对照组增强因子约为 28 倍，本篇聚焦 94.2% 透射率 [P.2]。",
        }

    monkeypatch.setattr(paper_chat, "_stream_once", fake_stream_once)

    resp = client.post(
        f"/api/papers/{paper_id}/chat/sessions/{curr_sess_id}/messages/stream",
        json={
            "use_server_default": False,
            "base_url": "https://api.invalid/v1",
            "api_key": "test-key",
            "model": "qwen-plus",
            "content": "之前聊另一篇对照组论文时提到的局域场增强因子是多少？",
            "current_page": 2,
        },
    )

    assert resp.status_code == 200
    assert len(recorded_calls) == 2

    round1_msgs = recorded_calls[0]["messages"]
    assert isinstance(round1_msgs, list)
    assert round1_msgs[0]["role"] == "system"
    assert "用户阅读画像" in round1_msgs[0]["content"]
    assert profile_content in round1_msgs[0]["content"]

    round2_msgs = recorded_calls[1]["messages"]
    assert isinstance(round2_msgs, list)
    tool_msgs = [m for m in round2_msgs if m.get("role") == "tool"]
    assert len(tool_msgs) == 1
    assert tool_msgs[0]["name"] == "search_chat_history"
    assert "28 倍" in tool_msgs[0]["content"]

    events = _parse_sse_events(resp.text)
    tool_events = [ev for ev in events if ev.get("type") == "tool_status"]
    assert len(tool_events) == 2
    assert all(ev.get("tool") == "search_chat_history" for ev in tool_events)
    assert [ev.get("status") for ev in tool_events] == ["running", "done"]
    assert events[-1]["type"] == "done"
    assert (
        events[-1]["assistant_message"]["content"]
        == "过往讨论中对照组增强因子约为 28 倍，本篇聚焦 94.2% 透射率 [P.2]。"
    )


# ---------------------------------------------------------------------------
# 14. Reference papers, local chat files & token usage
# ---------------------------------------------------------------------------


def test_extract_local_chat_file_pdf_text_and_zero_library_write(
    chat_workspace, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    client, db, _, _ = chat_workspace
    pdfs_dir = db.data_dir / "pdfs"

    with db.connect() as conn:
        before_papers = conn.execute("SELECT COUNT(*) FROM papers").fetchone()[0]
    before_pdf_files = sorted(p.name for p in pdfs_dir.iterdir())

    # 1) In-memory 2-page PDF extraction
    with pymupdf.open() as doc:
        p1 = doc.new_page()
        p1.insert_text((50, 60), "Local Reference Page One: Dispersion Relation", fontsize=12)
        p2 = doc.new_page()
        p2.insert_text((50, 60), "Local Reference Page Two: Boundary Condition", fontsize=12)
        pdf_bytes = doc.tobytes()

    resp_pdf = client.post(
        "/api/chat/extract-local-file",
        files={"file": ("notes_ref.pdf", pdf_bytes, "application/pdf")},
    )
    assert resp_pdf.status_code == 200
    pdf_data = resp_pdf.json()
    assert pdf_data["name"] == "notes_ref.pdf"
    assert pdf_data["page_count"] == 2
    assert pdf_data["truncated"] is False
    assert "[P.1]" in pdf_data["content_text"]
    assert "Dispersion Relation" in pdf_data["content_text"]
    assert "[P.2]" in pdf_data["content_text"]
    assert "Boundary Condition" in pdf_data["content_text"]
    assert pdf_data["char_count"] == len(pdf_data["content_text"])

    # 2) Plain-text .py and .md extraction (including >12,000 char truncation)
    py_body = "def calc_phase(lam: float) -> float:\n    return 2.0 * 3.14159 / lam\n"
    resp_py = client.post(
        "/api/chat/extract-local-file",
        files={"file": ("solver.py", py_body.encode("utf-8"), "text/x-python")},
    )
    assert resp_py.status_code == 200
    py_data = resp_py.json()
    assert py_data["name"] == "solver.py"
    assert py_data["page_count"] is None
    assert py_data["truncated"] is False
    assert "def calc_phase" in py_data["content_text"]

    long_md = "# Long Note\n" + ("A" * (MAX_CHAT_LOCAL_FILE_CHARS + 500))
    resp_md = client.post(
        "/api/chat/extract-local-file",
        files={"file": ("notes.md", long_md.encode("utf-8"), "text/markdown")},
    )
    assert resp_md.status_code == 200
    md_data = resp_md.json()
    assert md_data["name"] == "notes.md"
    assert md_data["page_count"] is None
    assert md_data["truncated"] is True
    assert md_data["char_count"] <= MAX_CHAT_LOCAL_FILE_CHARS

    # 3) Empty file -> 400, >10MB -> 413
    resp_empty = client.post(
        "/api/chat/extract-local-file",
        files={"file": ("empty.md", b"", "text/markdown")},
    )
    assert resp_empty.status_code == 400

    oversized = b"x" * (10 * 1024 * 1024 + 1)
    resp_big = client.post(
        "/api/chat/extract-local-file",
        files={"file": ("huge.txt", oversized, "text/plain")},
    )
    assert resp_big.status_code == 413

    # Verify zero writes to papers table and pdfs_dir
    with db.connect() as conn:
        after_papers = conn.execute("SELECT COUNT(*) FROM papers").fetchone()[0]
    after_pdf_files = sorted(p.name for p in pdfs_dir.iterdir())
    assert after_papers == before_papers
    assert after_pdf_files == before_pdf_files

    # 4) Global password gate enabled -> unauthenticated request returns 401
    monkeypatch.setenv("PAPERLENS_SERVER_PASSWORD", "secret-gate-123")
    auth_settings = build_settings(
        project_root=tmp_path / "auth_ws",
        data_dir=tmp_path / "auth_ws" / "data",
        exchange_dir=tmp_path / "auth_ws" / "exchange",
        zotero_dir=tmp_path / "auth_ws" / "zotero",
        env_file=tmp_path / "auth_ws" / "unused.env",
        host="127.0.0.1",
        db_path=tmp_path / "auth_ws" / "db" / "auth.db",
    )
    auth_app = create_app(auth_settings, enable_watcher=False)
    with TestClient(auth_app) as auth_client:
        unauth_resp = auth_client.post(
            "/api/chat/extract-local-file",
            files={"file": ("check.md", b"# Hello", "text/markdown")},
        )
        assert unauth_resp.status_code == 401


def test_chat_send_request_local_files_and_context_papers_validation(chat_workspace):
    client, _, paper_id, other_paper_id = chat_workspace
    sess_id = (
        client.post(f"/api/papers/{paper_id}/chat/sessions", json={})
        .raise_for_status()
        .json()["id"]
    )

    # Empty content allowed when local_files or context_paper_ids is present
    req_local = ChatSendRequest(
        content="   ",
        local_files=[ChatLocalFileInput(name="readme.md", content_text="# Notes")],
    )
    assert req_local.local_files[0].name == "readme.md"

    req_ctx = ChatSendRequest(
        content="",
        context_paper_ids=[other_paper_id],
    )
    assert req_ctx.context_paper_ids == [other_paper_id]

    # Empty content with no attachments/context_paper_ids/local_files fails
    with pytest.raises(ValidationError):
        ChatSendRequest(content="   ")

    # Exceeding 5 context_paper_ids -> ValidationError & HTTP 422
    too_many_papers = [f"p_{i}" for i in range(MAX_CHAT_CONTEXT_PAPERS + 1)]
    with pytest.raises(ValidationError):
        ChatSendRequest(content="对比", context_paper_ids=too_many_papers)

    resp_too_many_papers = client.post(
        f"/api/papers/{paper_id}/chat/sessions/{sess_id}/messages/stream",
        json={
            "content": "对比这几篇论文",
            "context_paper_ids": too_many_papers,
        },
    )
    assert resp_too_many_papers.status_code == 422

    # Exceeding 24,000 total local file chars -> ValidationError & HTTP 422
    three_files_over_limit = [
        {
            "name": f"part_{idx}.txt",
            "relative_path": f"src/part_{idx}.txt",
            "content_text": "B" * 8001,
        }
        for idx in range(3)
    ]
    assert sum(len(f["content_text"]) for f in three_files_over_limit) > MAX_CHAT_LOCAL_FILES_TOTAL_CHARS
    with pytest.raises(ValidationError):
        ChatSendRequest(
            content="",
            local_files=[ChatLocalFileInput(**f) for f in three_files_over_limit],
        )

    resp_over_chars = client.post(
        f"/api/papers/{paper_id}/chat/sessions/{sess_id}/messages/stream",
        json={
            "content": "",
            "local_files": three_files_over_limit,
        },
    )
    assert resp_over_chars.status_code == 422


def test_build_chat_messages_injects_ref_papers_and_local_files_without_busting_cache():
    ref_p1 = PaperSummary(
        id="ref_01",
        title="Reference Metasurface Study",
        filename="ref01.pdf",
        page_count=4,
        total_sentences=20,
        translated_sentences=0,
        revealed_sentences=0,
        created_at="2026-12-30T10:00:00Z",
        updated_at="2026-12-30T10:00:00Z",
        pdf_url="/data/ref01.pdf",
    )
    ref_p2 = PaperSummary(
        id="ref_02",
        title="Reference Plasmonic Cavity",
        filename="ref02.pdf",
        page_count=4,
        total_sentences=20,
        translated_sentences=0,
        revealed_sentences=0,
        created_at="2026-12-30T10:00:00Z",
        updated_at="2026-12-30T10:00:00Z",
        pdf_url="/data/ref02.pdf",
    )
    long_sents_1 = [
        _sample_sentence(p, f"R1_{p}", f"Ref1 page {p} content " + ("alpha " * 320), paper_id="ref_01")
        for p in range(1, 5)
    ]
    long_sents_2 = [
        _sample_sentence(p, f"R2_{p}", f"Ref2 page {p} content " + ("beta " * 320), paper_id="ref_02")
        for p in range(1, 5)
    ]

    ref_ctx, ref_titles = paper_chat.build_reference_papers_context(
        [(ref_p1, long_sents_1), (ref_p2, long_sents_2)],
        total_char_budget=12_000,
        per_paper_max_chars=6_000,
    )
    assert ref_titles == ["Reference Metasurface Study", "Reference Plasmonic Cavity"]
    assert "以上按预算节选前段内容" in ref_ctx
    assert 'read_paper_pages(paper_id="ref_01"' in ref_ctx
    assert len(ref_ctx) < 13_500

    paper_ctx = "论文标题：Main Paper\n总页数：5 页\n【论文全文】\n[P.1 · S001] Main body"
    history = [
        ChatMessageItem(
            id="m_hist_1",
            session_id="s1",
            paper_id="main_p",
            role="user",
            content="历史提问",
            created_at="2026-12-30T10:01:00Z",
        ),
        ChatMessageItem(
            id="m_hist_2",
            session_id="s1",
            paper_id="main_p",
            role="assistant",
            content="历史回答",
            created_at="2026-12-30T10:01:10Z",
        ),
    ]
    local_files = [
        ChatLocalFileInput(
            name="code.py",
            relative_path="sim/code.py",
            content_text="LOCAL_FILE_CONTENT_TOKEN_XYZ = 42",
        )
    ]

    msgs_plain = paper_chat.build_chat_messages(
        paper_context=paper_ctx,
        compacted_summary="",
        history_messages=history,
        compacted_until_msg_id=None,
        user_content="对比一下耦合效率",
        current_attachments=[],
        current_images=[],
        include_images=False,
        enable_tools=True,
        current_page=2,
        current_year_month="2026-12",
        reader_profile="研究方向：超表面",
    )
    msgs_attached = paper_chat.build_chat_messages(
        paper_context=paper_ctx,
        compacted_summary="",
        history_messages=history,
        compacted_until_msg_id=None,
        user_content="对比一下耦合效率",
        current_attachments=[],
        current_images=[],
        include_images=False,
        enable_tools=True,
        current_page=2,
        current_year_month="2026-12",
        reader_profile="研究方向：超表面",
        reference_papers_context=ref_ctx,
        local_files=local_files,
    )

    # Prompt cache prefix (messages[0]["content"]) stays byte-identical
    assert msgs_attached[0]["content"] == msgs_plain[0]["content"]
    # History messages remain untouched
    assert msgs_attached[1]["content"] == "历史提问"
    assert msgs_attached[2]["content"] == "历史回答"
    assert "Reference Metasurface Study" not in msgs_attached[1]["content"]
    assert "LOCAL_FILE_CONTENT_TOKEN_XYZ" not in msgs_attached[1]["content"]
    # Both reference papers context and local files enter only the final user message
    final_user_msg = msgs_attached[-1]["content"]
    assert msgs_attached[-1]["role"] == "user"
    assert "Reference Metasurface Study" in final_user_msg
    assert "sim/code.py" in final_user_msg
    assert "LOCAL_FILE_CONTENT_TOKEN_XYZ = 42" in final_user_msg


def test_stream_once_extracts_usage_and_strips_stream_options_on_400(
    monkeypatch: pytest.MonkeyPatch,
):
    # Case A: First request carries stream_options and parses trailing SSE usage chunk
    captured_ok: list[dict[str, object]] = []

    class FakeOkAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return None

        def stream(self, method, url, headers=None, json=None):
            captured_ok.append(copy.deepcopy(json))

            class FakeResp:
                status_code = 200
                headers = {"content-type": "text/event-stream"}

                async def __aenter__(self):
                    return self

                async def __aexit__(self, *args):
                    return None

                async def aiter_lines(self):
                    lines = [
                        'data: {"choices":[{"delta":{"content":"解析完成。"}}]}',
                        'data: {"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":45,"total_tokens":165}}',
                        "data: [DONE]",
                    ]
                    for line in lines:
                        yield line

            return FakeResp()

    monkeypatch.setattr(paper_chat.httpx, "AsyncClient", FakeOkAsyncClient)
    cfg = ApiConfig(
        base_url="https://api.example.com/v1",
        api_key="sk-test",
        model="gpt-4o-mini",
    )

    async def _run_once():
        out = []
        async for ev in paper_chat._stream_once(
            cfg,
            [{"role": "user", "content": "hi"}],
            thinking_effort="off",
        ):
            out.append(ev)
        return out

    events_ok = asyncio.run(_run_once())
    assert len(captured_ok) == 1
    assert captured_ok[0]["stream_options"] == {"include_usage": True}
    assert events_ok == [
        {"type": "delta", "delta": "解析完成。"},
        {
            "type": "usage",
            "usage": {"prompt_tokens": 120, "completion_tokens": 45, "total_tokens": 165},
        },
    ]

    # Case B: Upstream returns 400 when stream_options is present -> strips and retries
    captured_retry: list[dict[str, object]] = []

    class FakeRetryAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return None

        def stream(self, method, url, headers=None, json=None):
            captured_retry.append(copy.deepcopy(json))
            has_stream_opts = "stream_options" in (json or {})

            class FakeResp:
                status_code = 400 if has_stream_opts else 200
                headers = {"content-type": "text/event-stream"}

                async def __aenter__(self):
                    return self

                async def __aexit__(self, *args):
                    return None

                async def aread(self):
                    return b'{"error":"stream_options unsupported"}'

                async def aiter_lines(self):
                    for line in [
                        'data: {"choices":[{"delta":{"content":"降级重试成功。"}}]}',
                        "data: [DONE]",
                    ]:
                        yield line

            return FakeResp()

    monkeypatch.setattr(paper_chat.httpx, "AsyncClient", FakeRetryAsyncClient)
    events_retry = asyncio.run(_run_once())
    assert len(captured_retry) == 2
    assert captured_retry[0]["stream_options"] == {"include_usage": True}
    assert "stream_options" not in captured_retry[1]
    assert events_retry == [{"type": "delta", "delta": "降级重试成功。"}]


def test_stream_message_e2e_ref_papers_local_files_and_token_usage(
    chat_workspace, monkeypatch: pytest.MonkeyPatch
):
    client, db, paper_id, other_paper_id = chat_workspace
    curr_sess_id = (
        client.post(f"/api/papers/{paper_id}/chat/sessions", json={})
        .raise_for_status()
        .json()["id"]
    )

    large_local_body = (
        "FDTD_MAXWELL_SOLVER_BODY_MARKER_98765\n"
        + "\n".join(f"step_{i} = compute_flux({i}, wavelength=1.55)" for i in range(30))
    )
    recorded_calls: list[dict[str, object]] = []

    async def fake_stream_once(
        cfg, messages, *, max_tokens=2400, tools=None, thinking_effort="medium"
    ):
        recorded_calls.append({"messages": copy.deepcopy(messages), "tools": tools})
        yield {
            "type": "delta",
            "delta": "已结合对照组论文与本地 FDTD 脚本完成对比 [P.1]。",
        }
        yield {
            "type": "usage",
            "usage": {
                "prompt_tokens": 345,
                "completion_tokens": 67,
                "total_tokens": 412,
            },
        }

    monkeypatch.setattr(paper_chat, "_stream_once", fake_stream_once)

    resp = client.post(
        f"/api/papers/{paper_id}/chat/sessions/{curr_sess_id}/messages/stream",
        json={
            "use_server_default": False,
            "base_url": "https://api.invalid/v1",
            "api_key": "test-key",
            "model": "qwen-plus",
            "content": "请对比控制组论文与附件脚本里的波长设置。",
            "context_paper_ids": [paper_id, other_paper_id],
            "local_files": [
                {
                    "name": "simulation.py",
                    "relative_path": "scripts/simulation.py",
                    "content_text": large_local_body,
                }
            ],
            "current_page": 1,
        },
    )
    assert resp.status_code == 200
    assert len(recorded_calls) == 1

    upstream_msgs = recorded_calls[0]["messages"]
    assert isinstance(upstream_msgs, list)
    last_user_text = upstream_msgs[-1]["content"]
    assert isinstance(last_user_text, str)

    # Current paper ID is skipped from reference papers; other paper & local file body are injected
    assert f"paper_id={other_paper_id}" in last_user_text
    assert "Unrelated Control Paper" in last_user_text
    assert f"paper_id={paper_id}" not in last_user_text
    assert "scripts/simulation.py" in last_user_text
    assert "FDTD_MAXWELL_SOLVER_BODY_MARKER_98765" in last_user_text

    # Persisted SQLite user message has compact badge line without raw local file body
    record = research_storage.get_chat_session_record(db, paper_id, curr_sess_id)
    assert record is not None
    _, stored_msgs, _, _ = record
    user_msgs = [m for m in stored_msgs if m.role == "user"]
    assert len(user_msgs) == 1
    persisted_user_text = user_msgs[0].content
    assert "参考论文：《Unrelated Control Paper》" in persisted_user_text
    assert "Nanophotonic Metasurface Lens" not in persisted_user_text
    assert "本地文件：scripts/simulation.py" in persisted_user_text
    assert "FDTD_MAXWELL_SOLVER_BODY_MARKER_98765" not in persisted_user_text

    # SSE done event includes exact token_usage
    events = _parse_sse_events(resp.text)
    assert events[-1]["type"] == "done"
    assert events[-1]["token_usage"] == {
        "prompt_tokens": 345,
        "completion_tokens": 67,
        "total_tokens": 412,
    }
