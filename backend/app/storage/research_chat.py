"""PaperLens companion chat sessions, messages, compaction, and reader profile storage."""
from __future__ import annotations

import json
import re
import uuid
from typing import TYPE_CHECKING

from app.research_models import (
    Area,
    ChatAttachmentInput,
    ChatAttachmentStored,
    ChatMessageItem,
    ChatMessageRole,
    ChatSessionSummary,
    ReaderProfileResponse,
)
from app.storage.research_schema import (
    _now,
    _table_exists,
    compress_ask_thumbnail,
    ensure_tables,
)

if TYPE_CHECKING:
    from app.storage.db import Database

_DEFAULT_CHAT_TITLE = "新对话"


def _chat_attachment_from_dict(raw: object) -> ChatAttachmentStored | None:
    if not isinstance(raw, dict):
        return None
    raw_bbox = raw.get("bbox")
    bbox: Area | None = (
        (float(raw_bbox[0]), float(raw_bbox[1]), float(raw_bbox[2]), float(raw_bbox[3]))
        if isinstance(raw_bbox, list) and len(raw_bbox) == 4
        else None
    )
    page_num_raw = raw.get("page_num", 1)
    page_num = max(1, int(page_num_raw)) if isinstance(page_num_raw, (int, float)) else 1
    quote_text = raw.get("quote_text") if isinstance(raw.get("quote_text"), str) else ""
    seq_id = raw.get("seq_id") if isinstance(raw.get("seq_id"), str) else None
    thumb = (
        raw.get("image_thumb_data_url")
        if isinstance(raw.get("image_thumb_data_url"), str)
        else None
    )
    return ChatAttachmentStored(
        page_num=page_num,
        quote_text=quote_text,
        bbox=bbox,
        seq_id=seq_id,
        image_thumb_data_url=thumb,
    )


def _chat_message_from_row(row) -> ChatMessageItem:
    raw_role = row["role"]
    role: ChatMessageRole = (
        raw_role if raw_role in ("user", "assistant", "summary") else "assistant"
    )
    attachments: list[ChatAttachmentStored] = []
    try:
        parsed = json.loads(row["attachments_json"] or "[]")
        if isinstance(parsed, list):
            for entry in parsed:
                item = _chat_attachment_from_dict(entry)
                if item is not None:
                    attachments.append(item)
    except (json.JSONDecodeError, TypeError, ValueError):
        attachments = []
    return ChatMessageItem(
        id=row["id"],
        session_id=row["session_id"],
        paper_id=row["paper_id"],
        role=role,
        content=row["content"] or "",
        attachments=attachments,
        model=row["model"],
        created_at=row["created_at"],
    )


def _chat_session_from_row(row) -> ChatSessionSummary:
    return ChatSessionSummary(
        id=row["id"],
        paper_id=row["paper_id"],
        title=(row["title"] or _DEFAULT_CHAT_TITLE).strip() or _DEFAULT_CHAT_TITLE,
        message_count=int(row["message_count"] or 0),
        has_compaction=bool((row["compacted_summary"] or "").strip()),
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


def _derive_session_title(content: str, attachments: list[ChatAttachmentStored]) -> str:
    cleaned = re.sub(r"\s+", " ", content).strip()
    if cleaned:
        return cleaned[:34] + ("…" if len(cleaned) > 34 else "")
    if attachments:
        first = attachments[0]
        snippet = re.sub(r"\s+", " ", first.quote_text).strip()
        if snippet:
            return f"P.{first.page_num} · {snippet[:26]}{'…' if len(snippet) > 26 else ''}"
        return f"圈选提问 · P.{first.page_num}"
    return _DEFAULT_CHAT_TITLE


def list_chat_sessions(db: Database, paper_id: str) -> list[ChatSessionSummary]:
    with db.connect() as conn:
        ensure_tables(conn)
        rows = conn.execute(
            """
            SELECT s.id, s.paper_id, s.title, s.compacted_summary, s.created_at, s.updated_at,
                   (SELECT COUNT(*) FROM paper_chat_messages m
                    WHERE m.session_id = s.id AND m.role IN ('user', 'assistant')) AS message_count
            FROM paper_chat_sessions s
            WHERE s.paper_id = ?
            ORDER BY s.updated_at DESC, s.rowid DESC
            """,
            (paper_id,),
        ).fetchall()
    return [_chat_session_from_row(r) for r in rows]


def create_chat_session(db: Database, paper_id: str, title: str = "") -> ChatSessionSummary:
    session_id = f"chat_{uuid.uuid4().hex[:12]}"
    now = _now()
    clean_title = re.sub(r"\s+", " ", title).strip()[:120] or _DEFAULT_CHAT_TITLE
    with db.connect() as conn:
        ensure_tables(conn)
        conn.execute("BEGIN IMMEDIATE")
        paper_row = conn.execute("SELECT id FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if paper_row is None:
            raise LookupError("论文不存在。")
        conn.execute(
            """
            INSERT INTO paper_chat_sessions (
                id, paper_id, title, compacted_summary, compacted_until_msg_id, created_at, updated_at
            ) VALUES (?, ?, ?, '', NULL, ?, ?)
            """,
            (session_id, paper_id, clean_title, now, now),
        )
    return ChatSessionSummary(
        id=session_id,
        paper_id=paper_id,
        title=clean_title,
        message_count=0,
        has_compaction=False,
        created_at=now,
        updated_at=now,
    )


def get_chat_session_record(
    db: Database, paper_id: str, session_id: str
) -> tuple[ChatSessionSummary, list[ChatMessageItem], str, str | None] | None:
    with db.connect() as conn:
        ensure_tables(conn)
        srow = conn.execute(
            """
            SELECT s.id, s.paper_id, s.title, s.compacted_summary, s.compacted_until_msg_id,
                   s.created_at, s.updated_at,
                   (SELECT COUNT(*) FROM paper_chat_messages m
                    WHERE m.session_id = s.id AND m.role IN ('user', 'assistant')) AS message_count
            FROM paper_chat_sessions s
            WHERE s.id = ? AND s.paper_id = ?
            """,
            (session_id, paper_id),
        ).fetchone()
        if srow is None:
            return None
        mrows = conn.execute(
            """
            SELECT id, session_id, paper_id, role, content, attachments_json, model, created_at
            FROM paper_chat_messages
            WHERE session_id = ? AND paper_id = ?
            ORDER BY rowid ASC
            """,
            (session_id, paper_id),
        ).fetchall()
    return (
        _chat_session_from_row(srow),
        [_chat_message_from_row(r) for r in mrows],
        srow["compacted_summary"] or "",
        srow["compacted_until_msg_id"],
    )


def append_chat_message(
    db: Database,
    *,
    paper_id: str,
    session_id: str,
    role: ChatMessageRole,
    content: str,
    attachments: list[ChatAttachmentInput] | None = None,
    rendered_images: list[str | None] | None = None,
    model: str | None = None,
    auto_title: bool = False,
) -> tuple[ChatMessageItem, ChatSessionSummary]:
    msg_id = f"cmsg_{uuid.uuid4().hex[:12]}"
    now = _now()
    stored_attachments: list[ChatAttachmentStored] = []
    for idx, att in enumerate(attachments or []):
        raw_img = att.image_data_url
        if not raw_img and rendered_images and idx < len(rendered_images):
            raw_img = rendered_images[idx]
        thumb = compress_ask_thumbnail(raw_img) if raw_img else None
        rounded_bbox: Area | None = (
            (
                round(float(att.bbox[0]), 5),
                round(float(att.bbox[1]), 5),
                round(float(att.bbox[2]), 5),
                round(float(att.bbox[3]), 5),
            )
            if att.bbox is not None
            else None
        )
        stored_attachments.append(
            ChatAttachmentStored(
                page_num=att.page_num,
                quote_text=att.quote_text,
                bbox=rounded_bbox,
                seq_id=att.seq_id,
                image_thumb_data_url=thumb,
            )
        )
    attachments_json = json.dumps(
        [item.model_dump() for item in stored_attachments], ensure_ascii=False
    )
    with db.connect() as conn:
        ensure_tables(conn)
        conn.execute("BEGIN IMMEDIATE")
        srow = conn.execute(
            """
            SELECT id, paper_id, title, compacted_summary, created_at, updated_at
            FROM paper_chat_sessions
            WHERE id = ? AND paper_id = ?
            """,
            (session_id, paper_id),
        ).fetchone()
        if srow is None:
            raise LookupError("对话会话不存在。")
        conn.execute(
            """
            INSERT INTO paper_chat_messages (
                id, session_id, paper_id, role, content, attachments_json, model, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (msg_id, session_id, paper_id, role, content, attachments_json, model, now),
        )
        next_title = srow["title"] or _DEFAULT_CHAT_TITLE
        if auto_title and role == "user" and next_title == _DEFAULT_CHAT_TITLE:
            next_title = _derive_session_title(content, stored_attachments)
        conn.execute(
            """
            UPDATE paper_chat_sessions
            SET title = ?, updated_at = ?
            WHERE id = ? AND paper_id = ?
            """,
            (next_title, now, session_id, paper_id),
        )
        cnt_row = conn.execute(
            """
            SELECT COUNT(*) AS cnt FROM paper_chat_messages
            WHERE session_id = ? AND role IN ('user', 'assistant')
            """,
            (session_id,),
        ).fetchone()
        summary = ChatSessionSummary(
            id=session_id,
            paper_id=paper_id,
            title=next_title,
            message_count=int(cnt_row["cnt"] or 0),
            has_compaction=bool((srow["compacted_summary"] or "").strip()),
            created_at=srow["created_at"],
            updated_at=now,
        )
    message = ChatMessageItem(
        id=msg_id,
        session_id=session_id,
        paper_id=paper_id,
        role=role,
        content=content,
        attachments=stored_attachments,
        model=model,
        created_at=now,
    )
    return message, summary


def save_chat_compaction(
    db: Database,
    *,
    paper_id: str,
    session_id: str,
    summary_text: str,
    until_msg_id: str,
    model: str | None = None,
) -> tuple[ChatSessionSummary, ChatMessageItem]:
    msg_id = f"csum_{uuid.uuid4().hex[:12]}"
    now = _now()
    cleaned = summary_text.strip()
    with db.connect() as conn:
        ensure_tables(conn)
        conn.execute("BEGIN IMMEDIATE")
        srow = conn.execute(
            """
            SELECT id, paper_id, title, created_at
            FROM paper_chat_sessions
            WHERE id = ? AND paper_id = ?
            """,
            (session_id, paper_id),
        ).fetchone()
        if srow is None:
            raise LookupError("对话会话不存在。")
        conn.execute(
            """
            UPDATE paper_chat_sessions
            SET compacted_summary = ?, compacted_until_msg_id = ?, updated_at = ?
            WHERE id = ? AND paper_id = ?
            """,
            (cleaned, until_msg_id, now, session_id, paper_id),
        )
        conn.execute(
            """
            INSERT INTO paper_chat_messages (
                id, session_id, paper_id, role, content, attachments_json, model, created_at
            ) VALUES (?, ?, ?, 'summary', ?, '[]', ?, ?)
            """,
            (msg_id, session_id, paper_id, cleaned, model, now),
        )
        cnt_row = conn.execute(
            """
            SELECT COUNT(*) AS cnt FROM paper_chat_messages
            WHERE session_id = ? AND role IN ('user', 'assistant')
            """,
            (session_id,),
        ).fetchone()
        session = ChatSessionSummary(
            id=session_id,
            paper_id=paper_id,
            title=srow["title"] or _DEFAULT_CHAT_TITLE,
            message_count=int(cnt_row["cnt"] or 0),
            has_compaction=True,
            created_at=srow["created_at"],
            updated_at=now,
        )
    msg = ChatMessageItem(
        id=msg_id,
        session_id=session_id,
        paper_id=paper_id,
        role="summary",
        content=cleaned,
        attachments=[],
        model=model,
        created_at=now,
    )
    return session, msg


def delete_chat_session(db: Database, paper_id: str, session_id: str) -> bool:
    with db.connect() as conn:
        ensure_tables(conn)
        conn.execute("BEGIN IMMEDIATE")
        cur = conn.execute(
            "DELETE FROM paper_chat_sessions WHERE id = ? AND paper_id = ?",
            (session_id, paper_id),
        )
    return cur.rowcount > 0


def get_reader_profile(db: Database) -> ReaderProfileResponse:
    """Read the user's explicit reading profile without implicitly creating rows."""
    with db.connect() as conn:
        if not _table_exists(conn, "reader_profile"):
            return ReaderProfileResponse(content="", updated_at=None)
        row = conn.execute(
            "SELECT content, updated_at FROM reader_profile WHERE id = 1"
        ).fetchone()
    if row is None:
        return ReaderProfileResponse(content="", updated_at=None)
    return ReaderProfileResponse(
        content=str(row["content"] or ""),
        updated_at=str(row["updated_at"]) if row["updated_at"] else None,
    )


def save_reader_profile(db: Database, content: str) -> ReaderProfileResponse:
    """Persist the user's explicit reading profile (global across all papers)."""
    cleaned = (content or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    now = _now()
    with db.connect() as conn:
        ensure_tables(conn)
        conn.execute("BEGIN IMMEDIATE")
        conn.execute(
            """
            INSERT INTO reader_profile (id, content, updated_at)
            VALUES (1, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                content = excluded.content,
                updated_at = excluded.updated_at
            """,
            (cleaned, now),
        )
    return ReaderProfileResponse(content=cleaned, updated_at=now)
