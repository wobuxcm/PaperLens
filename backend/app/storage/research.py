"""PaperLens-only reading metadata, vocabulary events and opt-in page supplements."""
from __future__ import annotations

import base64
import binascii
import json
import logging
import re
import unicodedata
import uuid
from datetime import datetime, timezone
from typing import TYPE_CHECKING, Literal

import pymupdf
from pydantic import ValidationError

from app.parser.pdf_parser import split_sentences
from app.research_models import (
    Area, AskHistoryItem,
    ChatAttachmentInput, ChatAttachmentStored, ChatMessageItem, ChatMessageRole,
    ChatSessionSummary, Evidence,
    GlobalSearchHit, GlobalSearchResponse, GlobalSearchScope,
    HighlightCreate, HighlightItem, HighlightPatch,
    InkLayer, InkStrokeBulkDelete, InkStrokeCreate, InkStrokeItem,
    LibraryFields, PaperDigestResponse, ReaderProfileResponse,
    SaveSupplement, Supplement, VocabularyEdit,
    VocabularyItem, WordHit, WordSource,
)

_logger = logging.getLogger(__name__)
_ASK_THUMB_MAX_BYTES = 220 * 1024
_ASK_THUMB_MAX_EDGE = 640
_ASK_THUMB_QUALITY = 75


class InkStrokeConflict(Exception):
    """Raised when a stroke ID already belongs to a different paper."""

if TYPE_CHECKING:
    from app.storage.db import Database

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

_STOP_WORDS = set("""a an the it i he she they us them its their this that these those who what why how
and but or so as if when then where of to by with at on for from is was be being been are were can would
should will may in into our we you your his her have has had than do does did not no yes all also which
there here such between both thus while these some other into fig figs table eq et al figure figures
using used shown show shows use more each one two three however different results paper method based""".split())


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def update_library(db: Database, paper_id: str, data: LibraryFields) -> bool:
    with db.connect() as conn:
        return bool(conn.execute(
            "UPDATE papers SET group_name=?, tags_json=?, reading_status=? WHERE id=?",
            (data.group_name, json.dumps(data.tags, ensure_ascii=False), data.reading_status, paper_id),
        ).rowcount)


def canonical_term(value: str) -> str:
    cleaned = unicodedata.normalize("NFKC", value).lower().replace("’", "'")
    return re.sub(r"\s+", " ", cleaned).strip(" \t\n:;'\".,!?()[]{}")


def record_words(db: Database, paper_id: str, hits: list[WordHit]) -> int:
    accepted = 0
    with db.connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT page_count FROM papers WHERE id=?", (paper_id,)).fetchone()
        if not row:
            raise LookupError("论文不存在。")
        now = _now()
        for hit in hits:
            if hit.page_num > row["page_count"]:
                raise ValueError("生词来源页超出论文范围。")
            term = canonical_term(hit.term)
            if not term or len(term) > 100:
                continue
            if hit.mode != "manual" and (
                (hit.mode == "gloss" and term in _STOP_WORDS) or not re.search(r"[a-zA-Z]{2,}", term)
                or len(term.split()) > 8
            ):
                continue
            zh = "" if hit.zh in {"—", "-", "…"} else hit.zh
            conn.execute("""
                INSERT INTO vocabulary(term, zh, last_seen) VALUES (?, ?, ?)
                ON CONFLICT(term) DO UPDATE SET
                    zh=CASE WHEN vocabulary.edited=0 AND excluded.zh!='' THEN excluded.zh ELSE vocabulary.zh END,
                    last_seen=excluded.last_seen
            """, (term, zh, now))
            conn.execute("""
                INSERT INTO vocabulary_sources(
                    term, paper_id, page_num, context, last_seen, hits, scratch_hits, gloss_hits
                ) VALUES (?, ?, ?, ?, ?, 1, ?, ?)
                ON CONFLICT(term, paper_id) DO UPDATE SET
                    page_num=excluded.page_num, context=excluded.context,
                    last_seen=excluded.last_seen, hits=hits+1,
                    scratch_hits=scratch_hits+excluded.scratch_hits,
                    gloss_hits=gloss_hits+excluded.gloss_hits
            """, (term, paper_id, hit.page_num, hit.context, now, int(hit.mode == "scratch"), int(hit.mode == "gloss")))
            accepted += 1
    return accepted


def vocabulary(db: Database) -> list[VocabularyItem]:
    with db.connect() as conn:
        rows = conn.execute("""
            SELECT v.*, s.paper_id, p.title, s.page_num, s.context, s.hits, s.scratch_hits, s.gloss_hits
            FROM vocabulary v
            LEFT JOIN vocabulary_sources s ON s.term=v.term
            LEFT JOIN papers p ON p.id=s.paper_id
            ORDER BY s.last_seen DESC
        """).fetchall()
    terms: dict[str, VocabularyItem] = {}
    for row in rows:
        term = row["term"]
        if term not in terms:
            terms[term] = VocabularyItem(
                term=term, zh=row["zh"], mastered=bool(row["mastered"]), last_seen=row["last_seen"],
                count=0, scratch_count=0, gloss_count=0, sources=[],
            )
        item = terms[term]
        if row["paper_id"]:
            item.count += row["hits"]
            item.scratch_count += row["scratch_hits"]
            item.gloss_count += row["gloss_hits"]
            item.sources.append(WordSource(
                paper_id=row["paper_id"], title=row["title"], page_num=row["page_num"],
                count=row["hits"], context=row["context"],
            ))
    return sorted(terms.values(), key=lambda it: (it.count, len(it.sources), it.last_seen), reverse=True)


def edit_vocabulary(db: Database, data: VocabularyEdit) -> bool:
    with db.connect() as conn:
        return bool(conn.execute("""
            UPDATE vocabulary SET mastered=coalesce(?,mastered), zh=coalesce(?,zh),
                edited=CASE WHEN ? IS NULL THEN edited ELSE 1 END
            WHERE term=?
        """, (data.mastered, data.zh, data.zh, canonical_term(data.term))).rowcount)


def mastered_terms(db: Database) -> list[str]:
    with db.connect() as conn:
        return [row["term"] for row in conn.execute("SELECT term FROM vocabulary WHERE mastered=1 ORDER BY term")]


def list_supplements(db: Database, paper_id: str) -> list[Supplement]:
    with db.connect() as conn:
        rows = conn.execute("""
            SELECT v.*, b.source_text FROM page_supplements v
            JOIN blocks b ON b.id=v.block_id WHERE v.paper_id=? ORDER BY v.page_num, v.created_at
        """, (paper_id,)).fetchall()
    return [Supplement(
        block_id=r["block_id"], content=r["source_text"], kind=r["kind"], method=r["method"],
        page_num=r["page_num"], bbox=json.loads(r["bbox_json"]), created_at=r["created_at"],
    ) for r in rows]


def save_supplement(db: Database, paper_id: str, data: SaveSupplement) -> Supplement:
    """Append one user-confirmed result. Existing sentences, notes and IDs stay untouched."""
    now = _now()
    block_id = f"plx-{data.kind}-{uuid.uuid4()}"
    with db.connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT page_count,page_sizes_json FROM papers WHERE id=?", (paper_id,)).fetchone()
        if not row:
            raise LookupError("论文不存在。")
        if data.page_num > row["page_count"]:
            raise ValueError("页码超出论文范围。")
        size = json.loads(row["page_sizes_json"] or "{}").get(str(data.page_num))
        if not size:
            raise ValueError("无法读取原页尺寸，请重新打开论文。")
        box = [round(v * size["height" if i % 2 else "width"], 3) for i, v in enumerate(data.bbox)]
        index = conn.execute("""
            SELECT COALESCE(MAX(block_index),-1)+1 FROM blocks WHERE paper_id=? AND page_num=?
        """, (paper_id, data.page_num)).fetchone()[0]
        last = conn.execute("""
            SELECT COALESCE(MAX(CAST(SUBSTR(seq_id, 2) AS INTEGER)),0) FROM sentences WHERE paper_id=?
        """, (paper_id,)).fetchone()[0]
        conn.execute("""
            INSERT INTO blocks (id,paper_id,page_num,block_index,block_type,bbox_json,source_text)
            VALUES(?,?,?,?,?,?,?)
        """, (block_id, paper_id, data.page_num, index,
              "equation" if data.kind == "formula" else "text", json.dumps(box), data.content))
        parts = [data.content]
        if data.kind == "text":
            parts = [s for paragraph in re.split(r"\n\s*\n", data.content)
                     for s in split_sentences(paragraph.strip()) if s] or parts
        conn.executemany("""
            INSERT INTO sentences(id,paper_id,block_id,seq_id,page_num,source_text) VALUES(?,?,?,?,?,?)
        """, [(str(uuid.uuid4()), paper_id, block_id, f"S{last+i:03d}", data.page_num, part)
              for i, part in enumerate(parts, start=1)])
        conn.execute("INSERT INTO page_supplements VALUES (?,?,?,?,?,?,?)",
                     (block_id, paper_id, data.page_num, json.dumps(data.bbox), data.kind, data.method, now))
        conn.execute("UPDATE papers SET updated_at=? WHERE id=?", (now, paper_id))
    return Supplement(**data.model_dump(), block_id=block_id, created_at=now)


def remove_supplement(db: Database, paper_id: str, block_id: str) -> bool:
    with db.connect() as conn:
        return bool(conn.execute("""
            DELETE FROM blocks WHERE id=? AND paper_id=? AND EXISTS (
                SELECT 1 FROM page_supplements ps WHERE ps.block_id=blocks.id AND ps.paper_id=blocks.paper_id
            )
        """, (block_id, paper_id)).rowcount)


def _highlight_from_row(row) -> HighlightItem:
    return HighlightItem(
        id=row["id"],
        paper_id=row["paper_id"],
        page_num=row["page_num"],
        block_id=row["block_id"],
        color=row["color"],
        rects=json.loads(row["rects_json"]),
        quote_text=row["quote_text"],
        note_text=row["note_text"],
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


def list_highlights(db: Database, paper_id: str) -> list[HighlightItem]:
    with db.connect() as conn:
        ensure_tables(conn)
        rows = conn.execute(
            """
            SELECT id, paper_id, page_num, block_id, color, rects_json,
                   quote_text, note_text, created_at, updated_at
            FROM paper_highlights
            WHERE paper_id=?
            ORDER BY page_num, created_at, id
            """,
            (paper_id,),
        ).fetchall()
    return [_highlight_from_row(r) for r in rows]


def create_highlight(db: Database, paper_id: str, body: HighlightCreate) -> HighlightItem:
    now = _now()
    highlight_id = f"hl_{uuid.uuid4().hex[:12]}"
    rects_json = json.dumps([[round(v, 5) for v in rect] for rect in body.rects])
    with db.connect() as conn:
        ensure_tables(conn)
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT page_count FROM papers WHERE id=?", (paper_id,)).fetchone()
        if not row:
            raise LookupError("论文不存在。")
        if body.page_num > row["page_count"]:
            raise ValueError("页码超出论文范围。")
        conn.execute(
            """
            INSERT INTO paper_highlights (
                id, paper_id, page_num, block_id, color, rects_json,
                quote_text, note_text, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                highlight_id, paper_id, body.page_num, body.block_id,
                body.color, rects_json, body.quote_text, body.note_text, now, now,
            ),
        )
    return HighlightItem(
        id=highlight_id,
        paper_id=paper_id,
        page_num=body.page_num,
        block_id=body.block_id,
        color=body.color,
        rects=[tuple(round(v, 5) for v in rect) for rect in body.rects],
        quote_text=body.quote_text,
        note_text=body.note_text,
        created_at=now,
        updated_at=now,
    )


def patch_highlight(
    db: Database, paper_id: str, highlight_id: str, body: HighlightPatch
) -> HighlightItem | None:
    now = _now()
    with db.connect() as conn:
        ensure_tables(conn)
        conn.execute("BEGIN IMMEDIATE")
        existing = conn.execute(
            """
            SELECT id, paper_id, page_num, block_id, color, rects_json,
                   quote_text, note_text, created_at, updated_at
            FROM paper_highlights
            WHERE id=? AND paper_id=?
            """,
            (highlight_id, paper_id),
        ).fetchone()
        if not existing:
            return None
        color = body.color if body.color is not None else existing["color"]
        note_text = body.note_text if body.note_text is not None else existing["note_text"]
        conn.execute(
            """
            UPDATE paper_highlights
            SET color=?, note_text=?, updated_at=?
            WHERE id=? AND paper_id=?
            """,
            (color, note_text, now, highlight_id, paper_id),
        )
        updated = conn.execute(
            """
            SELECT id, paper_id, page_num, block_id, color, rects_json,
                   quote_text, note_text, created_at, updated_at
            FROM paper_highlights
            WHERE id=? AND paper_id=?
            """,
            (highlight_id, paper_id),
        ).fetchone()
    return _highlight_from_row(updated) if updated else None


def delete_highlight(db: Database, paper_id: str, highlight_id: str) -> bool:
    with db.connect() as conn:
        ensure_tables(conn)
        return bool(
            conn.execute(
                "DELETE FROM paper_highlights WHERE id=? AND paper_id=?",
                (highlight_id, paper_id),
            ).rowcount
        )


def _ink_stroke_from_row(row) -> InkStrokeItem:
    raw_points = json.loads(row["points_json"])
    raw_bbox = json.loads(row["bbox_json"])
    return InkStrokeItem(
        id=row["id"],
        paper_id=row["paper_id"],
        page_num=row["page_num"],
        layer=row["layer"],
        tool=row["tool"],
        color=row["color"],
        width=row["width"],
        opacity=row["opacity"],
        points=[(pt[0], pt[1], pt[2]) for pt in raw_points],
        bbox=(raw_bbox[0], raw_bbox[1], raw_bbox[2], raw_bbox[3]),
        created_at=row["created_at"],
    )


def list_ink_strokes(
    db: Database,
    paper_id: str,
    layer: InkLayer | None = None,
    page_num: int | None = None,
) -> list[InkStrokeItem]:
    clauses = ["paper_id = ?"]
    params: list[object] = [paper_id]
    if layer is not None:
        clauses.append("layer = ?")
        params.append(layer)
    if page_num is not None:
        clauses.append("page_num = ?")
        params.append(page_num)
    where_sql = " AND ".join(clauses)
    with db.connect() as conn:
        ensure_tables(conn)
        rows = conn.execute(
            f"""
            SELECT id, paper_id, page_num, layer, tool, color, width, opacity,
                   points_json, bbox_json, created_at
            FROM paper_ink_strokes
            WHERE {where_sql}
            ORDER BY page_num, created_at, id
            """,
            params,
        ).fetchall()
    return [_ink_stroke_from_row(r) for r in rows]


def create_ink_strokes(
    db: Database, paper_id: str, strokes: list[InkStrokeCreate]
) -> list[InkStrokeItem]:
    now = _now()
    prepared: list[tuple[str, InkStrokeCreate]] = [
        (stroke.id or uuid.uuid4().hex, stroke) for stroke in strokes
    ]
    candidate_ids = list(dict.fromkeys(sid for sid, _ in prepared))
    placeholders = ",".join("?" for _ in candidate_ids)

    with db.connect() as conn:
        ensure_tables(conn)
        conn.execute("BEGIN IMMEDIATE")
        paper_row = conn.execute(
            "SELECT page_count FROM papers WHERE id = ?", (paper_id,)
        ).fetchone()
        if paper_row is None:
            raise LookupError("论文不存在。")
        page_count = int(paper_row["page_count"])
        for _, stroke in prepared:
            if stroke.page_num > page_count:
                raise ValueError("页码超出论文范围。")

        existing_rows = conn.execute(
            f"SELECT id, paper_id, created_at FROM paper_ink_strokes WHERE id IN ({placeholders})",
            candidate_ids,
        ).fetchall()
        existing_created_at: dict[str, str] = {}
        for row in existing_rows:
            if row["paper_id"] != paper_id:
                raise InkStrokeConflict("墨迹 ID 已被其他论文占用。")
            existing_created_at[row["id"]] = row["created_at"]

        saved: dict[str, InkStrokeItem] = {}
        for stroke_id, stroke in prepared:
            created_at = existing_created_at.get(stroke_id, now)
            points_list = [[pt[0], pt[1], pt[2]] for pt in stroke.points]
            bbox_list = list(stroke.bbox)
            conn.execute(
                """
                INSERT INTO paper_ink_strokes (
                    id, paper_id, page_num, layer, tool, color, width, opacity,
                    points_json, bbox_json, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    page_num = excluded.page_num,
                    layer = excluded.layer,
                    tool = excluded.tool,
                    color = excluded.color,
                    width = excluded.width,
                    opacity = excluded.opacity,
                    points_json = excluded.points_json,
                    bbox_json = excluded.bbox_json
                WHERE paper_ink_strokes.paper_id = excluded.paper_id
                """,
                (
                    stroke_id,
                    paper_id,
                    stroke.page_num,
                    stroke.layer,
                    stroke.tool,
                    stroke.color,
                    stroke.width,
                    stroke.opacity,
                    json.dumps(points_list),
                    json.dumps(bbox_list),
                    created_at,
                ),
            )
            existing_created_at[stroke_id] = created_at
            saved[stroke_id] = InkStrokeItem(
                id=stroke_id,
                paper_id=paper_id,
                page_num=stroke.page_num,
                layer=stroke.layer,
                tool=stroke.tool,
                color=stroke.color,
                width=stroke.width,
                opacity=stroke.opacity,
                points=list(stroke.points),
                bbox=stroke.bbox,
                created_at=created_at,
            )
    return list(saved.values())


def delete_ink_stroke(db: Database, paper_id: str, stroke_id: str) -> bool:
    with db.connect() as conn:
        ensure_tables(conn)
        return bool(
            conn.execute(
                "DELETE FROM paper_ink_strokes WHERE id = ? AND paper_id = ?",
                (stroke_id, paper_id),
            ).rowcount
        )


def bulk_delete_ink_strokes(
    db: Database, paper_id: str, payload: InkStrokeBulkDelete
) -> int:
    clauses = ["paper_id = ?"]
    params: list[object] = [paper_id]
    if payload.stroke_ids:
        unique_ids = list(dict.fromkeys(payload.stroke_ids))
        placeholders = ",".join("?" for _ in unique_ids)
        clauses.append(f"id IN ({placeholders})")
        params.extend(unique_ids)
    if payload.page_num is not None:
        clauses.append("page_num = ?")
        params.append(payload.page_num)
    if payload.layer is not None:
        clauses.append("layer = ?")
        params.append(payload.layer)
    where_sql = " AND ".join(clauses)
    with db.connect() as conn:
        ensure_tables(conn)
        conn.execute("BEGIN IMMEDIATE")
        exists = conn.execute(
            "SELECT 1 FROM papers WHERE id = ?", (paper_id,)
        ).fetchone()
        if exists is None:
            raise LookupError("论文不存在。")
        return int(
            conn.execute(
                f"DELETE FROM paper_ink_strokes WHERE {where_sql}", params
            ).rowcount
        )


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


def _ask_history_from_row(row) -> AskHistoryItem:
    raw_bbox = json.loads(row["bbox_json"]) if row["bbox_json"] else None
    bbox: Area | None = (
        (float(raw_bbox[0]), float(raw_bbox[1]), float(raw_bbox[2]), float(raw_bbox[3]))
        if isinstance(raw_bbox, list) and len(raw_bbox) == 4
        else None
    )
    raw_sources = json.loads(row["sources_json"] or "[]")
    sources = [Evidence.model_validate(item) for item in raw_sources] if isinstance(raw_sources, list) else []
    mode: Literal["ask", "definition"] = "definition" if row["mode"] == "definition" else "ask"
    return AskHistoryItem(
        id=row["id"],
        paper_id=row["paper_id"],
        page_num=int(row["page_num"]),
        mode=mode,
        question=row["question"],
        excerpt=row["excerpt"] or "",
        seq_id=row["seq_id"],
        bbox=bbox,
        image_thumb_data_url=row["image_thumb_data_url"],
        answer=row["answer"],
        sources=sources,
        model=row["model"],
        created_at=row["created_at"],
    )


def save_ask_history(
    db: Database,
    *,
    paper_id: str,
    page_num: int,
    mode: Literal["ask", "definition"],
    question: str,
    excerpt: str,
    seq_id: str | None,
    bbox: Area | None,
    image_data_url: str | None,
    answer: str,
    sources: list[Evidence],
    model: str | None,
) -> AskHistoryItem:
    entry_id = f"ask_{uuid.uuid4().hex[:12]}"
    created_at = _now()
    rounded_bbox: Area | None = (
        (round(float(bbox[0]), 5), round(float(bbox[1]), 5), round(float(bbox[2]), 5), round(float(bbox[3]), 5))
        if bbox is not None
        else None
    )
    bbox_json = json.dumps(list(rounded_bbox)) if rounded_bbox is not None else None
    thumb_data_url = compress_ask_thumbnail(image_data_url) if image_data_url else None
    sources_json = json.dumps([s.model_dump() for s in sources], ensure_ascii=False)
    with db.connect() as conn:
        ensure_tables(conn)
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT page_count FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if row is None:
            raise LookupError("论文不存在。")
        if page_num > int(row["page_count"]):
            raise ValueError("页码超出论文范围。")
        conn.execute(
            """
            INSERT INTO paper_ask_history (
                id, paper_id, page_num, mode, question, excerpt, seq_id,
                bbox_json, image_thumb_data_url, answer, sources_json, model, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                entry_id, paper_id, page_num, mode, question, excerpt, seq_id,
                bbox_json, thumb_data_url, answer, sources_json, model, created_at,
            ),
        )
    return AskHistoryItem(
        id=entry_id,
        paper_id=paper_id,
        page_num=page_num,
        mode=mode,
        question=question,
        excerpt=excerpt,
        seq_id=seq_id,
        bbox=rounded_bbox,
        image_thumb_data_url=thumb_data_url,
        answer=answer,
        sources=list(sources),
        model=model,
        created_at=created_at,
    )


def list_ask_history(db: Database, paper_id: str) -> list[AskHistoryItem]:
    with db.connect() as conn:
        ensure_tables(conn)
        rows = conn.execute(
            """
            SELECT id, paper_id, page_num, mode, question, excerpt, seq_id,
                   bbox_json, image_thumb_data_url, answer, sources_json, model, created_at
            FROM paper_ask_history
            WHERE paper_id = ?
            ORDER BY created_at DESC, id DESC
            """,
            (paper_id,),
        ).fetchall()
    return [_ask_history_from_row(r) for r in rows]


def delete_ask_history_item(db: Database, paper_id: str, entry_id: str) -> bool:
    with db.connect() as conn:
        ensure_tables(conn)
        return bool(
            conn.execute(
                "DELETE FROM paper_ask_history WHERE id = ? AND paper_id = ?",
                (entry_id, paper_id),
            ).rowcount
        )


def clear_ask_history(db: Database, paper_id: str) -> int:
    with db.connect() as conn:
        ensure_tables(conn)
        return int(
            conn.execute(
                "DELETE FROM paper_ask_history WHERE paper_id = ?",
                (paper_id,),
            ).rowcount
        )


def get_paper_digest(db: Database, paper_id: str) -> PaperDigestResponse | None:
    """Load cached paper digest from SQLite, marking cached=True; returns None if absent or malformed."""
    with db.connect() as conn:
        ensure_tables(conn)
        row = conn.execute(
            """
            SELECT paper_id, mode, model, payload_json, updated_at
            FROM paper_digests
            WHERE paper_id = ?
            """,
            (paper_id,),
        ).fetchone()
    if row is None:
        return None
    try:
        loaded = PaperDigestResponse.model_validate_json(row["payload_json"])
    except (ValueError, TypeError, ValidationError):
        return None
    mode = row["mode"] if row["mode"] in ("local", "ai") else loaded.mode
    return loaded.model_copy(
        update={
            "paper_id": row["paper_id"],
            "mode": mode,
            "model": str(row["model"] or ""),
            "cached": True,
            "updated_at": str(row["updated_at"] or loaded.updated_at),
        }
    )


def save_paper_digest(db: Database, digest: PaperDigestResponse) -> PaperDigestResponse:
    """Persist or update a paper digest cleanly in SQLite."""
    now = digest.updated_at or _now()
    stored = digest.model_copy(update={"cached": False, "updated_at": now})
    payload_json = stored.model_dump_json()
    with db.connect() as conn:
        ensure_tables(conn)
        conn.execute("BEGIN IMMEDIATE")
        exists = conn.execute("SELECT 1 FROM papers WHERE id = ?", (stored.paper_id,)).fetchone()
        if exists is None:
            raise LookupError("论文不存在。")
        conn.execute(
            """
            INSERT INTO paper_digests (paper_id, mode, model, payload_json, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(paper_id) DO UPDATE SET
                mode = excluded.mode,
                model = excluded.model,
                payload_json = excluded.payload_json,
                updated_at = excluded.updated_at
            """,
            (stored.paper_id, stored.mode, stored.model, payload_json, now),
        )
    return stored


_HTML_COMMENT_RE = re.compile(r"<!--.*?-->", re.DOTALL)
_HL_ANCHOR_RE = re.compile(r"<!--\s*hl:([A-Za-z0-9_-]+)\s*-->")
_NOTE_PAGE_RE = re.compile(r"(?:\bP\.?\s*(\d{1,4})\b|第\s*(\d{1,4})\s*页)", re.IGNORECASE)
_NOTE_SPLIT_RE = re.compile(r"(?:\r?\n\s*---+\s*\r?\n|\r?\n\s*\r?\n+)")

_SOURCE_RANK: dict[str, int] = {
    "title": 0,
    "note": 1,
    "highlight": 2,
    "translation": 3,
    "sentence": 3,
}


def _extract_snippet(text: str, terms: list[str], *, max_len: int = 180) -> str:
    compact = re.sub(r"\s+", " ", text or "").strip()
    if not compact:
        return ""
    if len(compact) <= max_len:
        return compact
    folded = compact.casefold()
    pos = -1
    for term in terms:
        idx = folded.find(term)
        if idx >= 0 and (pos < 0 or idx < pos):
            pos = idx
    if pos < 0:
        return compact[: max_len - 1].rstrip() + "…"
    half_before = max(24, max_len // 3)
    start = max(0, pos - half_before)
    end = min(len(compact), start + max_len)
    if end - start < max_len:
        start = max(0, end - max_len)
    prefix = "…" if start > 0 else ""
    suffix = "…" if end < len(compact) else ""
    return f"{prefix}{compact[start:end].strip()}{suffix}"


def _parse_search_terms(query: str, *, max_terms: int = 8) -> list[str]:
    terms: list[str] = []
    seen: set[str] = set()
    for token in (query or "").strip().split():
        key = token.casefold()
        if not key or key in seen:
            continue
        seen.add(key)
        terms.append(token)
        if len(terms) >= max_terms:
            break
    return terms


def _table_exists(conn, table_name: str) -> bool:
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
        (table_name,),
    ).fetchone()
    return row is not None


def search_library(
    db: Database,
    query: str,
    *,
    scope: GlobalSearchScope = "all",
    limit: int = 80,
) -> GlobalSearchResponse:
    cleaned_query = (query or "").strip()
    terms = _parse_search_terms(cleaned_query)
    if not terms:
        return GlobalSearchResponse(
            query=cleaned_query,
            scope=scope,
            terms=[],
            total=0,
            paper_count=0,
            hits=[],
        )

    folded_terms = [t.casefold() for t in terms]
    hits_by_paper: dict[str, list[GlobalSearchHit]] = {}
    paper_titles: dict[str, str] = {}

    def _add_hit(hit: GlobalSearchHit) -> None:
        paper_titles.setdefault(hit.paper_id, hit.paper_title)
        hits_by_paper.setdefault(hit.paper_id, []).append(hit)

    with db.connect() as conn:
        if scope in ("all", "papers"):
            paper_rows = conn.execute("SELECT id, title FROM papers ORDER BY updated_at DESC").fetchall()
            for row in paper_rows:
                title = row["title"] or ""
                title_cf = title.casefold()
                if all(t in title_cf for t in folded_terms):
                    _add_hit(
                        GlobalSearchHit(
                            paper_id=row["id"],
                            paper_title=title,
                            source="title",
                            page_num=1,
                            snippet=_extract_snippet(title, folded_terms, max_len=180),
                            secondary="",
                        )
                    )

            sent_rows = conn.execute(
                """
                SELECT s.paper_id, p.title AS paper_title, s.page_num, s.seq_id,
                       s.block_id, s.source_text, COALESCE(s.translated_text, '') AS translated_text
                FROM sentences s
                JOIN papers p ON p.id = s.paper_id
                ORDER BY p.updated_at DESC, s.page_num, s.seq_id
                """
            ).fetchall()
            for row in sent_rows:
                src = row["source_text"] or ""
                tr = row["translated_text"] or ""
                src_cf = src.casefold()
                tr_cf = tr.casefold()
                combined_cf = f"{src_cf}\n{tr_cf}"
                if not all(t in combined_cf for t in folded_terms):
                    continue
                src_matches = sum(1 for t in folded_terms if t in src_cf)
                tr_matches = sum(1 for t in folded_terms if t in tr_cf)
                is_translation = tr_matches > src_matches or (src_matches == 0 and tr_matches > 0)
                if is_translation:
                    source = "translation"
                    snippet = _extract_snippet(tr, folded_terms, max_len=180)
                    secondary = _extract_snippet(src, folded_terms, max_len=120) if src else ""
                else:
                    source = "sentence"
                    snippet = _extract_snippet(src, folded_terms, max_len=180)
                    secondary = _extract_snippet(tr, folded_terms, max_len=120) if tr else ""
                _add_hit(
                    GlobalSearchHit(
                        paper_id=row["paper_id"],
                        paper_title=row["paper_title"] or "",
                        source=source,
                        page_num=int(row["page_num"] or 1),
                        seq_id=row["seq_id"],
                        block_id=row["block_id"],
                        snippet=snippet,
                        secondary=secondary,
                    )
                )

        if scope in ("all", "notes") and _table_exists(conn, "notes"):
            note_rows = conn.execute(
                """
                SELECT n.paper_id, p.title AS paper_title, COALESCE(n.content_md, '') AS content_md
                FROM notes n
                JOIN papers p ON p.id = n.paper_id
                WHERE TRIM(COALESCE(n.content_md, '')) != ''
                ORDER BY n.updated_at DESC
                """
            ).fetchall()
            for row in note_rows:
                raw_md = row["content_md"] or ""
                chunks = [c.strip() for c in _NOTE_SPLIT_RE.split(raw_md) if c.strip()]
                for chunk in chunks:
                    hl_match = _HL_ANCHOR_RE.search(chunk)
                    highlight_id = hl_match.group(1) if hl_match else None
                    cleaned_chunk = _HTML_COMMENT_RE.sub("", chunk).strip()
                    if not cleaned_chunk:
                        continue
                    if not all(t in cleaned_chunk.casefold() for t in folded_terms):
                        continue
                    page_match = _NOTE_PAGE_RE.search(cleaned_chunk)
                    if page_match:
                        page_num = max(1, int(page_match.group(1) or page_match.group(2)))
                    else:
                        page_num = 1
                    _add_hit(
                        GlobalSearchHit(
                            paper_id=row["paper_id"],
                            paper_title=row["paper_title"] or "",
                            source="note",
                            page_num=page_num,
                            highlight_id=highlight_id,
                            snippet=_extract_snippet(cleaned_chunk, folded_terms, max_len=180),
                            secondary="",
                        )
                    )

        if scope in ("all", "highlights") and _table_exists(conn, "paper_highlights"):
            hl_rows = conn.execute(
                """
                SELECT h.id, h.paper_id, p.title AS paper_title, h.page_num, h.block_id,
                       h.color, COALESCE(h.quote_text, '') AS quote_text,
                       COALESCE(h.note_text, '') AS note_text
                FROM paper_highlights h
                JOIN papers p ON p.id = h.paper_id
                ORDER BY h.updated_at DESC, h.page_num
                """
            ).fetchall()
            for row in hl_rows:
                quote = row["quote_text"] or ""
                note = row["note_text"] or ""
                if not all(t in f"{quote}\n{note}".casefold() for t in folded_terms):
                    continue
                if quote:
                    snippet = _extract_snippet(quote, folded_terms, max_len=180)
                    secondary = _extract_snippet(note, folded_terms, max_len=120) if note else ""
                else:
                    snippet = _extract_snippet(note, folded_terms, max_len=180)
                    secondary = ""
                _add_hit(
                    GlobalSearchHit(
                        paper_id=row["paper_id"],
                        paper_title=row["paper_title"] or "",
                        source="highlight",
                        page_num=int(row["page_num"] or 1),
                        block_id=row["block_id"],
                        highlight_id=row["id"],
                        highlight_color=row["color"],
                        snippet=snippet,
                        secondary=secondary,
                    )
                )

    total = sum(len(items) for items in hits_by_paper.values())
    paper_count = len(hits_by_paper)

    # Sort each paper's hits by source priority then page number, then round-robin
    # across papers so a single long thesis cannot monopolize the result limit.
    ordered_papers: list[str] = []
    for pid, items in hits_by_paper.items():
        items.sort(key=lambda h: (_SOURCE_RANK.get(h.source, 9), h.page_num))
        ordered_papers.append(pid)
    ordered_papers.sort(
        key=lambda pid: (
            _SOURCE_RANK.get(hits_by_paper[pid][0].source, 9),
            -len(hits_by_paper[pid]),
            paper_titles.get(pid, "").casefold(),
        )
    )

    selected: list[GlobalSearchHit] = []
    round_idx = 0
    while len(selected) < limit:
        added_this_round = False
        for pid in ordered_papers:
            bucket = hits_by_paper[pid]
            if round_idx < len(bucket):
                selected.append(bucket[round_idx])
                added_this_round = True
                if len(selected) >= limit:
                    break
        if not added_this_round:
            break
        round_idx += 1

    selected.sort(key=lambda h: (_SOURCE_RANK.get(h.source, 9), h.paper_title.casefold(), h.page_num))
    return GlobalSearchResponse(
        query=cleaned_query,
        scope=scope,
        terms=terms,
        total=total,
        paper_count=paper_count,
        hits=selected,
    )


# ---------------------------------------------------------------------------
# Unified Paper Companion Chat Sessions & Messages
# ---------------------------------------------------------------------------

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


