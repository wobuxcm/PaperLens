"""PaperLens library metadata, vocabulary, ask history, paper digests, and global search storage."""
from __future__ import annotations

import json
import re
import unicodedata
import uuid
from typing import TYPE_CHECKING, Literal

from pydantic import ValidationError

from app.research_models import (
    Area,
    AskHistoryItem,
    Evidence,
    GlobalSearchHit,
    GlobalSearchResponse,
    GlobalSearchScope,
    LibraryFields,
    PaperDigestResponse,
    VocabularyEdit,
    VocabularyItem,
    WordHit,
    WordSource,
)
from app.storage.research_schema import (
    _now,
    _table_exists,
    compress_ask_thumbnail,
    ensure_tables,
)

if TYPE_CHECKING:
    from app.storage.db import Database

_STOP_WORDS = set("""a an the it i he she they us them its their this that these those who what why how
and but or so as if when then where of to by with at on for from is was be being been are were can would
should will may in into our we you your his her have has had than do does did not no yes all also which
there here such between both thus while these some other into fig figs table eq et al figure figures
using used shown show shows use more each one two three however different results paper method based""".split())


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
