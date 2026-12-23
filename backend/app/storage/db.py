"""SQLite database repository for papers, blocks, sentences, notes, glossary, and exchange status."""

from __future__ import annotations

import json
import re
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path, PureWindowsPath
from typing import Any, Iterator
from urllib.parse import quote

from app.schemas import (
    ActiveView,
    BlockItem,
    ExchangeImportSummary,
    GlossaryTerm,
    NoteItem,
    PageSize,
    PaperSummary,
    PdfWordItem,
    ReadingStateItem,
    SentenceItem,
    WordGlossToken,
)
from app.storage.glossary_seed import DEFAULT_GLOSSARY_TERMS
from app.storage.research import RESEARCH_SCHEMA


# Idempotent column migrations applied on every start (zero data loss for existing DBs).
PAPER_COLUMN_MIGRATIONS: list[tuple[str, str]] = [
    ("translated_pdf_path", "TEXT"),
    ("source_origin", "TEXT NOT NULL DEFAULT 'upload'"),
    ("zotero_item_key", "TEXT"),
    ("page_sizes_json", "TEXT"),
    ("tags_json", "TEXT NOT NULL DEFAULT '[]'"),
    ("group_name", "TEXT NOT NULL DEFAULT ''"),
    ("reading_status", "TEXT NOT NULL DEFAULT 'unread'"),
]

SENTENCE_COLUMN_MIGRATIONS: list[tuple[str, str]] = [
    ("alignment_confidence", "REAL"),
    ("low_confidence", "INTEGER NOT NULL DEFAULT 0"),
]

SAMPLE_PDF_FILENAME = "sample_metalens_paper.pdf"
MAX_SCRATCHED_WORD_IDS = 20000
PAGE_ALIGNMENT_VERSION = 2
DOMAIN_ABBR_SKIP_CLEANUP: tuple[str, ...] = (
    "dolp",
    "tof",
    "aop",
    "hdr",
    "psl",
    "rcwa",
    "pml",
    "id",
    "cl",
)


class NoteConflict(Exception):
    """The note has changed on a different client since an edit started."""


def _sanitize_scratched_word_ids(word_ids: list[str]) -> list[str]:
    """Deduplicate scratched word IDs while preserving order and enforcing an upper bound."""
    deduped: list[str] = []
    seen: set[str] = set()
    for raw_id in word_ids:
        cleaned = str(raw_id).strip()
        if not cleaned or cleaned in seen:
            continue
        seen.add(cleaned)
        deduped.append(cleaned)
        if len(deduped) >= MAX_SCRATCHED_WORD_IDS:
            break
    return deduped


def pdf_url_for(file_path: str, *, mount: str = "/data/pdfs") -> str:
    """Build the static URL for a stored PDF file under its mount prefix."""
    return f"{mount}/{quote(PureWindowsPath(file_path).name)}"


def utc_now_iso() -> str:
    """Return an ISO-8601 UTC timestamp string."""
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


class Database:
    """Thread-safe SQLite repository wrapper using per-operation WAL connections."""

    def __init__(self, db_path: Path, *, data_dir: Path | None = None) -> None:
        self.db_path = db_path
        self.data_dir = data_dir or db_path.parent
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.init_schema()

    def _stored_pdf(self, old_path: str, folder: str = "pdfs") -> str:
        """Resolve imported copies relative to the running library, including pre-move DBs."""
        root = (self.data_dir / folder).resolve()
        name = PureWindowsPath(old_path).name
        path = (root / name).resolve()
        if not name or path.parent != root or path.suffix.lower() != ".pdf" or ":" in name:
            raise ValueError("论文副本路径无效")
        return str(path)

    @contextmanager
    def connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(str(self.db_path), timeout=30.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON;")
        conn.execute("PRAGMA journal_mode = WAL;")
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def init_schema(self) -> None:
        with self.connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS papers (
                    id TEXT PRIMARY KEY,
                    file_hash TEXT NOT NULL,
                    title TEXT NOT NULL,
                    filename TEXT NOT NULL,
                    file_path TEXT NOT NULL,
                    page_count INTEGER NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS blocks (
                    id TEXT PRIMARY KEY,
                    paper_id TEXT NOT NULL,
                    page_num INTEGER NOT NULL,
                    block_index INTEGER NOT NULL,
                    block_type TEXT NOT NULL,
                    bbox_json TEXT NOT NULL,
                    image_path TEXT,
                    source_text TEXT NOT NULL,
                    FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_blocks_paper_order
                    ON blocks(paper_id, page_num, block_index);

                CREATE TABLE IF NOT EXISTS sentences (
                    id TEXT PRIMARY KEY,
                    paper_id TEXT NOT NULL,
                    block_id TEXT NOT NULL,
                    seq_id TEXT NOT NULL,
                    page_num INTEGER NOT NULL,
                    source_text TEXT NOT NULL,
                    translated_text TEXT,
                    translation_source TEXT NOT NULL DEFAULT 'none',
                    is_revealed INTEGER NOT NULL DEFAULT 0,
                    word_glosses_json TEXT,
                    alignment_confidence REAL,
                    low_confidence INTEGER NOT NULL DEFAULT 0,
                    FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE,
                    FOREIGN KEY (block_id) REFERENCES blocks(id) ON DELETE CASCADE
                );

                CREATE UNIQUE INDEX IF NOT EXISTS idx_sentences_paper_seq
                    ON sentences(paper_id, seq_id);

                CREATE INDEX IF NOT EXISTS idx_sentences_block
                    ON sentences(block_id);

                CREATE TABLE IF NOT EXISTS notes (
                    paper_id TEXT PRIMARY KEY,
                    content_md TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS glossary (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    en TEXT NOT NULL COLLATE NOCASE UNIQUE,
                    zh TEXT NOT NULL,
                    category TEXT NOT NULL DEFAULT 'general'
                );

                CREATE TABLE IF NOT EXISTS exchange_events (
                    paper_id TEXT PRIMARY KEY,
                    last_auto_imported_at TEXT,
                    last_import_summary_json TEXT,
                    FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS word_cache (
                    lemma TEXT PRIMARY KEY COLLATE NOCASE,
                    zh TEXT NOT NULL,
                    source TEXT NOT NULL DEFAULT 'api',
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS paper_page_alignments (
                    paper_id TEXT NOT NULL,
                    page_num INTEGER NOT NULL,
                    spans_json TEXT NOT NULL,
                    model TEXT NOT NULL DEFAULT '',
                    algo_version INTEGER NOT NULL DEFAULT 1,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (paper_id, page_num),
                    FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS paper_reading_state (
                    paper_id TEXT PRIMARY KEY,
                    last_page_num INTEGER NOT NULL DEFAULT 1,
                    last_active_view TEXT NOT NULL DEFAULT 'pdf',
                    pdf_scratched_words_json TEXT NOT NULL DEFAULT '[]',
                    updated_at TEXT NOT NULL,
                    FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
                );
                """
            )
            conn.executescript(RESEARCH_SCHEMA)
            count = conn.execute("SELECT COUNT(*) AS cnt FROM glossary").fetchone()["cnt"]
            if count == 0:
                conn.executemany(
                    "INSERT OR IGNORE INTO glossary (en, zh, category) VALUES (?, ?, ?)",
                    DEFAULT_GLOSSARY_TERMS,
                )
            self._migrate_papers_table(conn)
            self._migrate_sentences_table(conn)
            self._migrate_page_alignments_table(conn)
            self._cleanup_word_cache(conn)

    def _migrate_papers_table(self, conn: sqlite3.Connection) -> None:
        existing = {row["name"] for row in conn.execute("PRAGMA table_info(papers)").fetchall()}
        for column, ddl in PAPER_COLUMN_MIGRATIONS:
            if column not in existing:
                conn.execute(f"ALTER TABLE papers ADD COLUMN {column} {ddl}")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_papers_file_hash ON papers(file_hash)")
        conn.execute(
            "UPDATE papers SET source_origin = 'sample' WHERE filename = ? AND source_origin = 'upload'",
            (SAMPLE_PDF_FILENAME,),
        )

    def _migrate_sentences_table(self, conn: sqlite3.Connection) -> None:
        existing = {row["name"] for row in conn.execute("PRAGMA table_info(sentences)").fetchall()}
        for column, ddl in SENTENCE_COLUMN_MIGRATIONS:
            if column not in existing:
                conn.execute(f"ALTER TABLE sentences ADD COLUMN {column} {ddl}")

    def _migrate_page_alignments_table(self, conn: sqlite3.Connection) -> None:
        existing = {
            row["name"]
            for row in conn.execute("PRAGMA table_info(paper_page_alignments)").fetchall()
        }
        if "algo_version" not in existing:
            conn.execute(
                "ALTER TABLE paper_page_alignments "
                "ADD COLUMN algo_version INTEGER NOT NULL DEFAULT 1"
            )

    def _cleanup_word_cache(self, conn: sqlite3.Connection) -> None:
        if not DOMAIN_ABBR_SKIP_CLEANUP:
            return
        placeholders = ",".join("?" for _ in DOMAIN_ABBR_SKIP_CLEANUP)
        conn.execute(
            f"DELETE FROM word_cache WHERE source = 'skip' AND LOWER(lemma) IN ({placeholders})",
            DOMAIN_ABBR_SKIP_CLEANUP,
        )

    # ------------------------------------------------------------------
    # Glossary
    # ------------------------------------------------------------------
    def list_glossary(self) -> list[GlossaryTerm]:
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT en, zh, category FROM glossary ORDER BY LOWER(en) ASC"
            ).fetchall()
        return [
            GlossaryTerm(en=row["en"], zh=row["zh"], category=row["category"])
            for row in rows
        ]

    def replace_glossary(self, terms: list[GlossaryTerm]) -> int:
        deduped: dict[str, GlossaryTerm] = {}
        for term in terms:
            en_clean = term.en.strip()
            zh_clean = term.zh.strip()
            if not en_clean or not zh_clean:
                continue
            deduped[en_clean.lower()] = GlossaryTerm(
                en=en_clean,
                zh=zh_clean,
                category=(term.category.strip() or "general"),
            )
        with self.connect() as conn:
            conn.execute("DELETE FROM glossary")
            conn.executemany(
                "INSERT INTO glossary (en, zh, category) VALUES (?, ?, ?)",
                [(t.en, t.zh, t.category) for t in deduped.values()],
            )
        return len(deduped)

    # ------------------------------------------------------------------
    # Persistent Cross-Paper Word Gloss Cache
    # ------------------------------------------------------------------
    def get_word_cache(self, lemmas: list[str] | None = None) -> dict[str, tuple[str, str]]:
        """Return {lowercase_lemma: (zh, source)} from SQLite cache."""
        with self.connect() as conn:
            if lemmas is None:
                rows = conn.execute("SELECT lemma, zh, source FROM word_cache").fetchall()
            else:
                cleaned = sorted({w.strip().lower() for w in lemmas if w.strip()})
                if not cleaned:
                    return {}
                placeholders = ",".join("?" for _ in cleaned)
                rows = conn.execute(
                    f"SELECT lemma, zh, source FROM word_cache WHERE LOWER(lemma) IN ({placeholders})",
                    cleaned,
                ).fetchall()
        return {str(row["lemma"]).lower(): (str(row["zh"]), str(row["source"])) for row in rows}

    def upsert_word_cache(self, entries: dict[str, str], source: str = "api") -> int:
        """Persist {lemma: zh} mappings into word_cache; empty zh is stored with source='skip'."""
        now = utc_now_iso()
        records: list[tuple[str, str, str, str]] = []
        for raw_key, raw_zh in entries.items():
            key = raw_key.strip().lower()
            if not key:
                continue
            zh = raw_zh.strip()
            effective_source = source if zh else "skip"
            records.append((key, zh, effective_source, now))
        if not records:
            return 0
        with self.connect() as conn:
            conn.executemany(
                """
                INSERT INTO word_cache (lemma, zh, source, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(lemma) DO UPDATE SET
                    zh = excluded.zh,
                    source = excluded.source,
                    updated_at = excluded.updated_at
                """,
                records,
            )
        return len(records)

    # ------------------------------------------------------------------
    # Persistent Page-Level AI Contextual Word/Phrase Alignments (View A)
    # ------------------------------------------------------------------
    def get_page_alignment(
        self,
        paper_id: str,
        page_num: int,
        *,
        min_version: int | None = PAGE_ALIGNMENT_VERSION,
    ) -> tuple[list[PdfWordItem], str] | None:
        """Return (words, model) if this (paper_id, page_num) has a non-stale cached AI alignment."""
        with self.connect() as conn:
            row = conn.execute(
                """
                SELECT spans_json, model, algo_version
                FROM paper_page_alignments
                WHERE paper_id = ? AND page_num = ?
                """,
                (paper_id, page_num),
            ).fetchone()
        if row is None:
            return None
        if min_version is not None and int(row["algo_version"] or 1) < min_version:
            return None
        raw_items = json.loads(row["spans_json"])
        words = [PdfWordItem.model_validate(item) for item in raw_items]
        return words, str(row["model"] or "")

    def save_page_alignment(
        self,
        paper_id: str,
        page_num: int,
        words: list[PdfWordItem],
        model: str = "",
        *,
        algo_version: int = PAGE_ALIGNMENT_VERSION,
    ) -> None:
        """Persist page-level AI contextual word/phrase alignment for a PDF page."""
        now = utc_now_iso()
        serialized = json.dumps(
            [w.model_dump() for w in words],
            ensure_ascii=False,
        )
        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO paper_page_alignments (
                    paper_id, page_num, spans_json, model, algo_version, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(paper_id, page_num) DO UPDATE SET
                    spans_json = excluded.spans_json,
                    model = excluded.model,
                    algo_version = excluded.algo_version,
                    updated_at = excluded.updated_at
                """,
                (paper_id, page_num, serialized, model.strip(), int(algo_version), now),
            )

    def delete_paper_page_alignments(self, paper_id: str | None = None) -> int:
        """Delete cached page alignments for one paper, or for all papers when paper_id is None."""
        with self.connect() as conn:
            if paper_id is None:
                cur = conn.execute("DELETE FROM paper_page_alignments")
            else:
                cur = conn.execute(
                    "DELETE FROM paper_page_alignments WHERE paper_id = ?",
                    (paper_id,),
                )
            return cur.rowcount

    # ------------------------------------------------------------------
    # Papers
    # ------------------------------------------------------------------
    def _paper_summary_from_row(self, row: sqlite3.Row) -> PaperSummary:
        translated_path = row["translated_pdf_path"]
        return PaperSummary(
            id=row["id"],
            title=row["title"],
            filename=row["filename"],
            page_count=row["page_count"],
            total_sentences=row["total_sentences"] or 0,
            translated_sentences=row["translated_sentences"] or 0,
            revealed_sentences=row["revealed_sentences"] or 0,
            created_at=row["created_at"],
            updated_at=row["updated_at"],
            pdf_url=pdf_url_for(row["file_path"]),
            translated_pdf_url=(
                pdf_url_for(translated_path, mount="/data/translated_pdfs")
                if translated_path
                else None
            ),
            source_origin=row["source_origin"] or "upload",
            zotero_item_key=row["zotero_item_key"],
            tags=json.loads(row["tags_json"] or "[]"),
            group_name=row["group_name"],
            reading_status=row["reading_status"],
            last_page_num=row["last_page_num"] or 1,
            last_read_at=row["last_read_at"],
        )

    def _summary_query(self, where_clause: str = "") -> str:
        return f"""
            SELECT
                p.id,
                p.file_hash,
                p.title,
                p.filename,
                p.file_path,
                p.page_count,
                p.created_at,
                p.updated_at,
                p.translated_pdf_path,
                p.source_origin,
                p.zotero_item_key,
                p.tags_json, p.group_name, p.reading_status,
                r.last_page_num, r.updated_at AS last_read_at,
                COUNT(s.id) AS total_sentences,
                SUM(CASE WHEN s.translated_text IS NOT NULL AND TRIM(s.translated_text) != '' THEN 1 ELSE 0 END) AS translated_sentences,
                SUM(CASE WHEN s.is_revealed = 1 THEN 1 ELSE 0 END) AS revealed_sentences
            FROM papers p
            LEFT JOIN paper_reading_state r ON r.paper_id = p.id
            LEFT JOIN sentences s ON s.paper_id = p.id
            {where_clause}
            GROUP BY p.id
            ORDER BY p.created_at DESC
        """

    def list_papers(self) -> list[PaperSummary]:
        with self.connect() as conn:
            rows = conn.execute(self._summary_query()).fetchall()
        return [self._paper_summary_from_row(row) for row in rows]

    def get_paper_summary(self, paper_id: str) -> PaperSummary | None:
        with self.connect() as conn:
            row = conn.execute(
                self._summary_query("WHERE p.id = ?"), (paper_id,)
            ).fetchone()
        return self._paper_summary_from_row(row) if row else None

    def get_paper_record(self, paper_id: str) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT * FROM papers WHERE id = ?", (paper_id,)
            ).fetchone()
        if row is None:
            return None
        record = dict(row)
        record["file_path"] = self._stored_pdf(record["file_path"])
        if record["translated_pdf_path"]:
            record["translated_pdf_path"] = self._stored_pdf(
                record["translated_pdf_path"], "translated_pdfs"
            )
        return record

    def find_paper_by_hash(self, file_hash: str) -> PaperSummary | None:
        with self.connect() as conn:
            row = conn.execute(
                self._summary_query("WHERE p.file_hash = ?"), (file_hash,)
            ).fetchone()
        return self._paper_summary_from_row(row) if row else None

    def list_file_hashes(self) -> set[str]:
        with self.connect() as conn:
            rows = conn.execute("SELECT file_hash FROM papers").fetchall()
        return {row["file_hash"] for row in rows}

    def mark_zotero_origin(self, paper_id: str, zotero_item_key: str | None) -> None:
        """Tag an existing paper as originating from Zotero (keeps any existing item key)."""
        with self.connect() as conn:
            conn.execute(
                """
                UPDATE papers
                SET source_origin = 'zotero',
                    zotero_item_key = COALESCE(zotero_item_key, ?)
                WHERE id = ?
                """,
                (zotero_item_key, paper_id),
            )

    # ------------------------------------------------------------------
    # Page sizes (PDF points, same coordinate space as blocks.bbox)
    # ------------------------------------------------------------------
    def get_page_sizes(self, paper_id: str) -> dict[str, PageSize] | None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT page_sizes_json FROM papers WHERE id = ?", (paper_id,)
            ).fetchone()
        if row is None or not row["page_sizes_json"]:
            return None
        raw: dict[str, dict[str, float]] = json.loads(row["page_sizes_json"])
        return {page: PageSize.model_validate(size) for page, size in raw.items()}

    def set_page_sizes(self, paper_id: str, page_sizes: dict[str, PageSize]) -> None:
        payload = json.dumps({page: size.model_dump() for page, size in page_sizes.items()})
        with self.connect() as conn:
            conn.execute(
                "UPDATE papers SET page_sizes_json = ? WHERE id = ?", (payload, paper_id)
            )

    def list_papers_missing_page_sizes(self) -> list[tuple[str, str]]:
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT id, file_path FROM papers WHERE page_sizes_json IS NULL OR page_sizes_json = ''"
            ).fetchall()
        return [(row["id"], self._stored_pdf(row["file_path"])) for row in rows]

    # ------------------------------------------------------------------
    # Mounted external translated PDF (View A optional under-layer)
    # ------------------------------------------------------------------
    def set_translated_pdf_path(self, paper_id: str, path: str | None) -> bool:
        now = utc_now_iso()
        with self.connect() as conn:
            cur = conn.execute(
                "UPDATE papers SET translated_pdf_path = ?, updated_at = ? WHERE id = ?",
                (path, now, paper_id),
            )
            return cur.rowcount > 0

    def find_paper_by_prefix_or_slug(self, candidate: str) -> str | None:
        """Resolve a paper_id from a full ID, short 8-char prefix, or filename slug."""
        cleaned = candidate.strip().lower()
        if not cleaned:
            return None
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT id, filename, title FROM papers ORDER BY created_at DESC"
            ).fetchall()
        for row in rows:
            pid = row["id"].lower()
            if pid == cleaned or pid.startswith(cleaned) or cleaned in pid:
                return row["id"]
        for row in rows:
            short_id = row["id"].replace("-", "")[:8].lower()
            if short_id and short_id in cleaned:
                return row["id"]
            stem = Path(row["filename"]).stem.lower()
            if stem and (stem in cleaned or cleaned in stem):
                return row["id"]
        return None

    def create_paper(
        self,
        *,
        paper_id: str,
        file_hash: str,
        title: str,
        filename: str,
        file_path: str,
        page_count: int,
        blocks: list[dict[str, Any]],
        sentences: list[dict[str, Any]],
        page_sizes: dict[str, PageSize] | None = None,
        source_origin: str = "upload",
        zotero_item_key: str | None = None,
    ) -> PaperSummary:
        now = utc_now_iso()
        page_sizes_json = (
            json.dumps({page: size.model_dump() for page, size in page_sizes.items()})
            if page_sizes
            else None
        )
        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO papers (
                    id, file_hash, title, filename, file_path, page_count, created_at, updated_at,
                    source_origin, zotero_item_key, page_sizes_json
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    paper_id, file_hash, title, filename, file_path, page_count, now, now,
                    source_origin, zotero_item_key, page_sizes_json,
                ),
            )
            conn.executemany(
                """
                INSERT INTO blocks (id, paper_id, page_num, block_index, block_type, bbox_json, image_path, source_text)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    (
                        b["id"],
                        paper_id,
                        b["page_num"],
                        b["block_index"],
                        b["block_type"],
                        json.dumps(b["bbox"]),
                        b.get("image_path"),
                        b["source_text"],
                    )
                    for b in blocks
                ],
            )
            conn.executemany(
                """
                INSERT INTO sentences (
                    id, paper_id, block_id, seq_id, page_num, source_text,
                    translated_text, translation_source, is_revealed, word_glosses_json
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    (
                        s["id"],
                        paper_id,
                        s["block_id"],
                        s["seq_id"],
                        s["page_num"],
                        s["source_text"],
                        s.get("translated_text"),
                        s.get("translation_source", "none"),
                        1 if s.get("is_revealed") else 0,
                        None,
                    )
                    for s in sentences
                ],
            )
            conn.execute(
                "INSERT INTO notes (paper_id, content_md, updated_at) VALUES (?, ?, ?)",
                (paper_id, "", now),
            )
        summary = self.get_paper_summary(paper_id)
        if summary is None:
            raise RuntimeError(f"Failed to retrieve newly created paper {paper_id}")
        return summary

    def delete_paper(self, paper_id: str) -> dict[str, Any] | None:
        record = self.get_paper_record(paper_id)
        if record is None:
            return None
        with self.connect() as conn:
            conn.execute("DELETE FROM papers WHERE id = ?", (paper_id,))
        return record

    # ------------------------------------------------------------------
    # Blocks & Sentences
    # ------------------------------------------------------------------
    def list_blocks(self, paper_id: str) -> list[BlockItem]:
        with self.connect() as conn:
            rows = conn.execute(
                """
                SELECT id, paper_id, page_num, block_index, block_type, bbox_json, image_path, source_text
                FROM blocks
                WHERE paper_id = ?
                ORDER BY page_num ASC, block_index ASC
                """,
                (paper_id,),
            ).fetchall()
        items: list[BlockItem] = []
        for row in rows:
            bbox = json.loads(row["bbox_json"])
            items.append(
                BlockItem(
                    id=row["id"],
                    paper_id=row["paper_id"],
                    page_num=row["page_num"],
                    block_index=row["block_index"],
                    block_type=row["block_type"],
                    bbox=bbox,
                    image_url=row["image_path"],
                    source_text=row["source_text"],
                )
            )
        return items

    def _sentence_from_row(self, row: sqlite3.Row) -> SentenceItem:
        gloss_raw = row["word_glosses_json"]
        glosses = (
            [WordGlossToken.model_validate(item) for item in json.loads(gloss_raw)]
            if gloss_raw
            else None
        )
        row_keys = set(row.keys())
        raw_conf = row["alignment_confidence"] if "alignment_confidence" in row_keys else None
        alignment_confidence = float(raw_conf) if raw_conf is not None else None
        low_confidence = bool(row["low_confidence"]) if "low_confidence" in row_keys else False
        return SentenceItem(
            id=row["id"],
            paper_id=row["paper_id"],
            block_id=row["block_id"],
            seq_id=row["seq_id"],
            page_num=row["page_num"],
            source_text=row["source_text"],
            translated_text=row["translated_text"],
            translation_source=row["translation_source"],
            is_revealed=bool(row["is_revealed"]),
            word_glosses=glosses,
            alignment_confidence=alignment_confidence,
            low_confidence=low_confidence,
        )

    def list_sentences(self, paper_id: str) -> list[SentenceItem]:
        with self.connect() as conn:
            rows = conn.execute(
                """
                SELECT s.*
                FROM sentences s
                JOIN blocks b ON b.id = s.block_id
                WHERE s.paper_id = ?
                ORDER BY b.page_num ASC, b.block_index ASC, LENGTH(s.seq_id) ASC, s.seq_id ASC
                """,
                (paper_id,),
            ).fetchall()
        return [self._sentence_from_row(row) for row in rows]

    def body_sentences(self, paper_id: str) -> list[SentenceItem]:
        """Exclude bibliography entries even if the section title has no sentence."""
        with self.connect() as conn:
            headings = conn.execute("""
                SELECT b.page_num,b.block_index,b.source_text FROM blocks b
                JOIN papers p ON p.id=b.paper_id
                WHERE b.paper_id=? AND b.page_num >= p.page_count * 0.5
                  AND LENGTH(b.source_text) < 65
                ORDER BY b.page_num,b.block_index
            """, (paper_id,)).fetchall()
            start = next((r for r in headings if re.fullmatch(
                r"(?:(?:\d+\.?|[IVXLCDM]+\.)\s+)?(?:references|bibliography|参\s*考\s*文\s*献)\s*[:：]?",
                r["source_text"].strip(), re.I
            )), None)
            if start is not None:
                rows = conn.execute("""
                    SELECT s.* FROM sentences s JOIN blocks b ON s.block_id=b.id
                    WHERE s.paper_id=? AND ((b.page_num,b.block_index) < (?,?) OR b.id LIKE 'plx-%')
                    ORDER BY b.page_num,b.block_index,LENGTH(s.seq_id),s.seq_id
                """, (paper_id, start["page_num"], start["block_index"])).fetchall()
                return [self._sentence_from_row(row) for row in rows]
        return self.list_sentences(paper_id)

    def get_sentence(self, paper_id: str, seq_id: str) -> SentenceItem | None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT * FROM sentences WHERE paper_id = ? AND seq_id = ?",
                (paper_id, seq_id),
            ).fetchone()
        return self._sentence_from_row(row) if row else None

    def patch_sentence(
        self,
        paper_id: str,
        seq_id: str,
        *,
        translated_text: str | None = None,
        update_translated_text: bool = False,
        is_revealed: bool | None = None,
        translation_source: str | None = None,
    ) -> SentenceItem | None:
        now = utc_now_iso()
        with self.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            existing = conn.execute(
                "SELECT * FROM sentences WHERE paper_id = ? AND seq_id = ?",
                (paper_id, seq_id),
            ).fetchone()
            if existing is None:
                return None

            new_text = existing["translated_text"]
            new_source = existing["translation_source"]
            new_revealed = existing["is_revealed"]
            new_conf = existing["alignment_confidence"]
            new_low = existing["low_confidence"]

            if update_translated_text:
                cleaned = translated_text.strip() if translated_text is not None else None
                new_text = cleaned if cleaned else None
                if translation_source is not None:
                    new_source = translation_source
                else:
                    new_source = "manual" if new_text else "none"
                if new_text:
                    new_conf = 1.0
                    new_low = 0
                else:
                    new_conf = None
                    new_low = 0

            if is_revealed is not None:
                new_revealed = 1 if is_revealed else 0

            conn.execute(
                """
                UPDATE sentences
                SET translated_text = ?, translation_source = ?, is_revealed = ?,
                    alignment_confidence = ?, low_confidence = ?
                WHERE paper_id = ? AND seq_id = ?
                """,
                (new_text, new_source, new_revealed, new_conf, new_low, paper_id, seq_id),
            )
            conn.execute(
                "UPDATE papers SET updated_at = ? WHERE id = ?",
                (now, paper_id),
            )
            updated = conn.execute(
                "SELECT * FROM sentences WHERE paper_id = ? AND seq_id = ?",
                (paper_id, seq_id),
            ).fetchone()
        return self._sentence_from_row(updated) if updated else None

    def bulk_update_translations(
        self,
        paper_id: str,
        translations: dict[str, str],
        *,
        source: str = "external_ai",
        confidences: dict[str, float] | None = None,
        low_confidence_seq_ids: set[str] | None = None,
    ) -> int:
        if not translations:
            return 0
        now = utc_now_iso()
        updated = 0
        with self.connect() as conn:
            for seq_id, text in translations.items():
                cleaned = text.strip()
                if not cleaned:
                    continue
                if confidences is not None:
                    raw_conf = float(confidences.get(seq_id, 1.0))
                    conf = round(max(0.0, min(1.0, raw_conf)), 4)
                else:
                    conf = 1.0
                low_flag = (
                    1
                    if (low_confidence_seq_ids is not None and seq_id in low_confidence_seq_ids)
                    else 0
                )
                cur = conn.execute(
                    """
                    UPDATE sentences
                    SET translated_text = ?, translation_source = ?,
                        alignment_confidence = ?, low_confidence = ?
                    WHERE paper_id = ? AND seq_id = ?
                    """,
                    (cleaned, source, conf, low_flag, paper_id, seq_id),
                )
                updated += cur.rowcount
            if updated > 0:
                conn.execute(
                    "UPDATE papers SET updated_at = ? WHERE id = ?",
                    (now, paper_id),
                )
        return updated

    def reveal_batch(self, paper_id: str, seq_ids: list[str], is_revealed: bool) -> int:
        if not seq_ids:
            return 0
        now = utc_now_iso()
        flag = 1 if is_revealed else 0
        placeholders = ",".join("?" for _ in seq_ids)
        with self.connect() as conn:
            cur = conn.execute(
                f"""
                UPDATE sentences
                SET is_revealed = ?
                WHERE paper_id = ? AND seq_id IN ({placeholders})
                """,
                [flag, paper_id, *seq_ids],
            )
            if cur.rowcount > 0:
                conn.execute(
                    "UPDATE papers SET updated_at = ? WHERE id = ?",
                    (now, paper_id),
                )
            return cur.rowcount

    def save_word_glosses(
        self,
        paper_id: str,
        seq_id: str,
        tokens: list[WordGlossToken],
    ) -> bool:
        now = utc_now_iso()
        serialized = json.dumps(
            [token.model_dump() for token in tokens], ensure_ascii=False
        )
        with self.connect() as conn:
            cur = conn.execute(
                """
                UPDATE sentences
                SET word_glosses_json = ?
                WHERE paper_id = ? AND seq_id = ?
                """,
                (serialized, paper_id, seq_id),
            )
            if cur.rowcount > 0:
                conn.execute(
                    "UPDATE papers SET updated_at = ? WHERE id = ?",
                    (now, paper_id),
                )
                return True
            return False

    # ------------------------------------------------------------------
    # Notes
    # ------------------------------------------------------------------
    def get_note(self, paper_id: str) -> NoteItem | None:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT paper_id, content_md, updated_at FROM notes WHERE paper_id = ?",
                (paper_id,),
            ).fetchone()
            if row is not None:
                return NoteItem(
                    paper_id=row["paper_id"],
                    content_md=row["content_md"],
                    updated_at=row["updated_at"],
                )
            exists = conn.execute(
                "SELECT id FROM papers WHERE id = ?", (paper_id,)
            ).fetchone()
            if exists is None:
                return None
            now = utc_now_iso()
            conn.execute(
                "INSERT INTO notes (paper_id, content_md, updated_at) VALUES (?, ?, ?)",
                (paper_id, "", now),
            )
            return NoteItem(paper_id=paper_id, content_md="", updated_at=now)

    def upsert_note(self, paper_id: str, content_md: str, *,
                    expected_updated_at: str | None = None,
                    append_id: str | None = None) -> NoteItem | None:
        with self.connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            now = datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")
            exists = conn.execute(
                "SELECT id FROM papers WHERE id = ?", (paper_id,)
            ).fetchone()
            if exists is None:
                return None
            stored = conn.execute(
                "SELECT paper_id, content_md, updated_at FROM notes WHERE paper_id=?", (paper_id,)
            ).fetchone()
            if append_id is not None:
                added = conn.execute(
                    "INSERT OR IGNORE INTO note_operations(paper_id, operation_id) VALUES (?, ?)",
                    (paper_id, append_id),
                )
                if not added.rowcount and stored:
                    return NoteItem(**dict(stored))
                before = stored["content_md"].rstrip() if stored else ""
                content_md = (before + "\n\n" if before else "") + content_md.strip() + "\n"
            elif stored and expected_updated_at is not None and stored["updated_at"] != expected_updated_at:
                if stored["content_md"] == content_md:
                    return NoteItem(**dict(stored))
                raise NoteConflict
            conn.execute(
                """
                INSERT INTO notes (paper_id, content_md, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(paper_id) DO UPDATE SET
                    content_md = excluded.content_md,
                    updated_at = excluded.updated_at
                """,
                (paper_id, content_md, now),
            )
            conn.execute(
                "UPDATE papers SET updated_at = ? WHERE id = ?",
                (now, paper_id),
            )
        return NoteItem(paper_id=paper_id, content_md=content_md, updated_at=now)

    # ------------------------------------------------------------------
    # Reading State (cross-device page & View A scratch persistence)
    # ------------------------------------------------------------------
    def _reading_state_from_row(self, row: sqlite3.Row) -> ReadingStateItem:
        raw_words = row["pdf_scratched_words_json"]
        parsed_words: list[str] = []
        if raw_words:
            try:
                loaded = json.loads(raw_words)
                if isinstance(loaded, list):
                    parsed_words = _sanitize_scratched_word_ids(
                        [item for item in loaded if isinstance(item, str)]
                    )
            except (json.JSONDecodeError, TypeError):
                parsed_words = []
        raw_view = str(row["last_active_view"] or "pdf")
        active_view: ActiveView = (
            raw_view if raw_view in ("pdf", "reflow", "bilingual") else "pdf"
        )
        page_num = max(1, int(row["last_page_num"] or 1))
        return ReadingStateItem(
            paper_id=str(row["paper_id"]),
            last_page_num=page_num,
            last_active_view=active_view,
            pdf_scratched_word_ids=parsed_words,
            updated_at=str(row["updated_at"]) if row["updated_at"] else None,
        )

    def get_reading_state(self, paper_id: str) -> ReadingStateItem | None:
        with self.connect() as conn:
            row = conn.execute(
                """
                SELECT paper_id, last_page_num, last_active_view, pdf_scratched_words_json, updated_at
                FROM paper_reading_state
                WHERE paper_id = ?
                """,
                (paper_id,),
            ).fetchone()
            if row is not None:
                return self._reading_state_from_row(row)
            exists = conn.execute(
                "SELECT id FROM papers WHERE id = ?", (paper_id,)
            ).fetchone()
            if exists is None:
                return None
        return ReadingStateItem(
            paper_id=paper_id,
            last_page_num=1,
            last_active_view="pdf",
            pdf_scratched_word_ids=[],
            updated_at=None,
        )

    def upsert_reading_state(
        self,
        paper_id: str,
        *,
        last_page_num: int | None = None,
        last_active_view: str | None = None,
        pdf_scratched_word_ids: list[str] | None = None,
        add_pdf_scratched_word_ids: list[str] | None = None,
    ) -> ReadingStateItem | None:
        with self.connect() as conn:
            # Serialize the full read-modify-write, not only the final INSERT.
            # Two browsers may update independent fields or scratch simultaneously.
            conn.execute("BEGIN IMMEDIATE")
            now = datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")
            paper_row = conn.execute(
                "SELECT page_count FROM papers WHERE id = ?", (paper_id,)
            ).fetchone()
            if paper_row is None:
                return None
            page_count = max(1, int(paper_row["page_count"] or 1))

            existing = conn.execute(
                """
                SELECT last_page_num, last_active_view, pdf_scratched_words_json
                FROM paper_reading_state
                WHERE paper_id = ?
                """,
                (paper_id,),
            ).fetchone()

            cur_page = max(1, int(existing["last_page_num"] or 1)) if existing else 1
            raw_existing_view = str(existing["last_active_view"] or "pdf") if existing else "pdf"
            cur_view: ActiveView = (
                raw_existing_view
                if raw_existing_view in ("pdf", "reflow", "bilingual")
                else "pdf"
            )
            cur_words: list[str] = []
            if existing and existing["pdf_scratched_words_json"]:
                try:
                    loaded = json.loads(existing["pdf_scratched_words_json"])
                    if isinstance(loaded, list):
                        cur_words = _sanitize_scratched_word_ids(
                            [item for item in loaded if isinstance(item, str)]
                        )
                except (json.JSONDecodeError, TypeError):
                    cur_words = []

            new_page = cur_page if last_page_num is None else int(last_page_num)
            new_page = max(1, min(page_count, new_page))

            new_view: ActiveView
            if last_active_view is None:
                new_view = cur_view
            elif last_active_view in ("pdf", "reflow", "bilingual"):
                new_view = last_active_view
            else:
                raise ValueError(f"Invalid last_active_view: {last_active_view}")

            new_words = (
                cur_words
                if pdf_scratched_word_ids is None
                else _sanitize_scratched_word_ids(pdf_scratched_word_ids)
            )
            if add_pdf_scratched_word_ids:
                new_words = _sanitize_scratched_word_ids([*new_words, *add_pdf_scratched_word_ids])
            words_json = json.dumps(new_words, ensure_ascii=False)

            conn.execute(
                """
                INSERT INTO paper_reading_state (
                    paper_id, last_page_num, last_active_view, pdf_scratched_words_json, updated_at
                )
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(paper_id) DO UPDATE SET
                    last_page_num = excluded.last_page_num,
                    last_active_view = excluded.last_active_view,
                    pdf_scratched_words_json = excluded.pdf_scratched_words_json,
                    updated_at = excluded.updated_at
                """,
                (paper_id, new_page, new_view, words_json, now),
            )

        return ReadingStateItem(
            paper_id=paper_id,
            last_page_num=new_page,
            last_active_view=new_view,
            pdf_scratched_word_ids=new_words,
            updated_at=now,
        )

    # ------------------------------------------------------------------
    # Exchange auto-import status
    # ------------------------------------------------------------------
    def record_exchange_import(
        self,
        paper_id: str,
        summary: ExchangeImportSummary,
    ) -> str:
        now = utc_now_iso()
        payload = summary.model_dump_json()
        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO exchange_events (paper_id, last_auto_imported_at, last_import_summary_json)
                VALUES (?, ?, ?)
                ON CONFLICT(paper_id) DO UPDATE SET
                    last_auto_imported_at = excluded.last_auto_imported_at,
                    last_import_summary_json = excluded.last_import_summary_json
                """,
                (paper_id, now, payload),
            )
        return now

    def get_exchange_event(
        self, paper_id: str
    ) -> tuple[str | None, ExchangeImportSummary | None]:
        with self.connect() as conn:
            row = conn.execute(
                "SELECT last_auto_imported_at, last_import_summary_json FROM exchange_events WHERE paper_id = ?",
                (paper_id,),
            ).fetchone()
        if row is None:
            return None, None
        summary = (
            ExchangeImportSummary.model_validate_json(row["last_import_summary_json"])
            if row["last_import_summary_json"]
            else None
        )
        return row["last_auto_imported_at"], summary
