"""Unit and FastAPI TestClient tests for PaperLens companion chat."""
from __future__ import annotations

import base64
import json
from pathlib import Path

import httpx
import pymupdf
import pytest
from fastapi.testclient import TestClient

from app.api import research as research_api
from app.config import build_settings
from app.main import create_app
from app.research_models import ChatAttachmentInput, ChatAttachmentStored, ChatMessageItem
from app.schemas import ApiConfig, PaperSummary, SentenceItem
from app.services import paper_chat
from app.services.reading_assistant import ResearchModelError
from app.storage import research as research_storage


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
