"""Shared SQLite schema, exception types, and low-level helpers for PaperLens research storage."""
from __future__ import annotations

import base64
import binascii
import logging
from datetime import datetime, timezone

import pymupdf

_logger = logging.getLogger(__name__)
_ASK_THUMB_MAX_BYTES = 220 * 1024
_ASK_THUMB_MAX_EDGE = 640
_ASK_THUMB_QUALITY = 75


class InkStrokeConflict(Exception):
    """Raised when a stroke ID already belongs to a different paper."""


RESEARCH_SCHEMA = """
CREATE TABLE IF NOT EXISTS note_operations (
    paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    operation_id TEXT NOT NULL,
    PRIMARY KEY(paper_id, operation_id)
);
CREATE TABLE IF NOT EXISTS vocabulary (
    term TEXT PRIMARY KEY, zh TEXT NOT NULL DEFAULT '',
    mastered INTEGER NOT NULL DEFAULT 0, edited INTEGER NOT NULL DEFAULT 0,
    last_seen TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS vocabulary_sources (
    term TEXT NOT NULL REFERENCES vocabulary(term) ON DELETE CASCADE,
    paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    page_num INTEGER NOT NULL, context TEXT NOT NULL, last_seen TEXT NOT NULL,
    hits INTEGER NOT NULL, scratch_hits INTEGER NOT NULL, gloss_hits INTEGER NOT NULL,
    PRIMARY KEY (term, paper_id)
);
CREATE INDEX IF NOT EXISTS idx_vocab_source_paper ON vocabulary_sources(paper_id);
CREATE TABLE IF NOT EXISTS page_supplements (
    block_id TEXT PRIMARY KEY REFERENCES blocks(id) ON DELETE CASCADE,
    paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    page_num INTEGER NOT NULL, bbox_json TEXT NOT NULL,
    kind TEXT NOT NULL, method TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_supplements_paper ON page_supplements(paper_id, page_num);
CREATE TABLE IF NOT EXISTS paper_highlights (
    id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL,
    page_num INTEGER NOT NULL,
    block_id TEXT,
    color TEXT NOT NULL DEFAULT 'yellow',
    rects_json TEXT NOT NULL,
    quote_text TEXT NOT NULL DEFAULT '',
    note_text TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_paper_highlights_paper_page
    ON paper_highlights(paper_id, page_num, created_at);
CREATE TABLE IF NOT EXISTS paper_digests (
    paper_id TEXT PRIMARY KEY REFERENCES papers(id) ON DELETE CASCADE,
    mode TEXT NOT NULL,
    model TEXT NOT NULL DEFAULT '',
    payload_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS paper_ink_strokes (
    id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    page_num INTEGER NOT NULL,
    layer TEXT NOT NULL DEFAULT 'pdf',
    tool TEXT NOT NULL DEFAULT 'pen',
    color TEXT NOT NULL,
    width REAL NOT NULL,
    opacity REAL NOT NULL,
    points_json TEXT NOT NULL,
    bbox_json TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_paper_ink_strokes_paper_page
    ON paper_ink_strokes(paper_id, layer, page_num, created_at);
CREATE TABLE IF NOT EXISTS paper_ask_history (
    id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    page_num INTEGER NOT NULL,
    mode TEXT NOT NULL DEFAULT 'ask',
    question TEXT NOT NULL,
    excerpt TEXT NOT NULL DEFAULT '',
    seq_id TEXT,
    bbox_json TEXT,
    image_thumb_data_url TEXT,
    answer TEXT NOT NULL,
    sources_json TEXT NOT NULL DEFAULT '[]',
    model TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_paper_ask_history_paper
    ON paper_ask_history(paper_id, created_at DESC);
CREATE TABLE IF NOT EXISTS paper_chat_sessions (
    id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    title TEXT NOT NULL DEFAULT '新对话',
    compacted_summary TEXT NOT NULL DEFAULT '',
    compacted_until_msg_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_paper_chat_sessions_paper
    ON paper_chat_sessions(paper_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS paper_chat_messages (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES paper_chat_sessions(id) ON DELETE CASCADE,
    paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    attachments_json TEXT NOT NULL DEFAULT '[]',
    model TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_paper_chat_messages_session
    ON paper_chat_messages(session_id, created_at ASC);
CREATE TABLE IF NOT EXISTS reader_profile (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    content TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);
"""


def ensure_tables(conn) -> None:
    """Idempotently create all PaperLens research tables and indexes."""
    conn.executescript(RESEARCH_SCHEMA)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def _table_exists(conn, table_name: str) -> bool:
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
        (table_name,),
    ).fetchone()
    return row is not None


def compress_ask_thumbnail(image_data_url: str | None) -> str | None:
    """Compress a sketch/annotation data URL into a compact JPEG thumbnail (<= 640px, <= ~220KB).

    Returns None on empty input or when an uncompressible image exceeds the size budget,
    so oversized blobs cannot bloat SQLite and errors never block Q&A.
    """
    if not image_data_url:
        return None

    def _fallback() -> str | None:
        return image_data_url if len(image_data_url.encode("utf-8")) <= _ASK_THUMB_MAX_BYTES else None

    header, sep, b64_payload = image_data_url.partition(",")
    if not sep or not header.startswith("data:image/"):
        return None
    try:
        raw_bytes = base64.b64decode(b64_payload, validate=True)
    except (binascii.Error, ValueError):
        return _fallback()
    if not raw_bytes:
        return None

    try:
        src = pymupdf.Pixmap(raw_bytes)
        src_w, src_h = src.width, src.height
        if src_w <= 0 or src_h <= 0:
            return _fallback()
        for max_edge, quality in (
            (_ASK_THUMB_MAX_EDGE, _ASK_THUMB_QUALITY),
            (_ASK_THUMB_MAX_EDGE, 60),
            (480, 55),
            (360, 45),
        ):
            scale = min(1.0, max_edge / max(src_w, src_h))
            target_w = max(1, round(src_w * scale))
            target_h = max(1, round(src_h * scale))
            with pymupdf.open() as doc:
                page = doc.new_page(width=target_w, height=target_h)
                page.draw_rect(page.rect, color=None, fill=(1, 1, 1))
                page.insert_image(page.rect, stream=raw_bytes)
                rendered = page.get_pixmap(
                    matrix=pymupdf.Matrix(1, 1),
                    colorspace=pymupdf.csRGB,
                    alpha=False,
                )
            jpeg_bytes = rendered.tobytes("jpeg", jpg_quality=quality)
            encoded = base64.b64encode(jpeg_bytes).decode("ascii")
            data_url = f"data:image/jpeg;base64,{encoded}"
            if len(data_url) <= _ASK_THUMB_MAX_BYTES:
                return data_url
        return None
    except Exception as exc:
        _logger.warning("Ask thumbnail compression failed (%s); using safe fallback.", exc)
        return _fallback()
