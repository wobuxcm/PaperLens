"""PaperLens opt-in page supplements, PDF highlights, and ink strokes storage."""
from __future__ import annotations

import json
import re
import uuid
from typing import TYPE_CHECKING

from app.parser.pdf_parser import split_sentences
from app.research_models import (
    HighlightCreate,
    HighlightItem,
    HighlightPatch,
    InkLayer,
    InkStrokeBulkDelete,
    InkStrokeCreate,
    InkStrokeItem,
    SaveSupplement,
    Supplement,
)
from app.storage.research_schema import InkStrokeConflict, _now, ensure_tables

if TYPE_CHECKING:
    from app.storage.db import Database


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
