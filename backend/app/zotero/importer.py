"""Strictly read-only scanner for a local Zotero data directory.

Safety contract:
- Nothing inside the Zotero data directory is ever written, renamed, or deleted.
- ``zotero.sqlite`` is never opened directly. It is byte-copied (with its ``-wal`` file when
  present) into PaperLens ``data/tmp/``, the copy is opened with ``mode=ro``, and the copy is
  deleted immediately afterwards.
- If the database is missing or unreadable, titles fall back to the PDF filename.
"""

from __future__ import annotations

import logging
import shutil
import sqlite3
import uuid
from dataclasses import dataclass, field
from pathlib import Path

from app.parser.pdf_parser import compute_file_hash


logger = logging.getLogger("paperlens.zotero")

ATTACHMENTS_QUERY = """
    SELECT
        att.key AS attachment_key,
        ia.path AS path,
        parent.key AS parent_key,
        (
            SELECT v.value
            FROM itemData d
            JOIN fields f ON f.fieldID = d.fieldID
            JOIN itemDataValues v ON v.valueID = d.valueID
            WHERE d.itemID = COALESCE(ia.parentItemID, ia.itemID) AND f.fieldName = 'title'
        ) AS title,
        (ia.itemID IN (SELECT itemID FROM deletedItems)) AS is_deleted
    FROM itemAttachments ia
    JOIN items att ON att.itemID = ia.itemID
    LEFT JOIN items parent ON parent.itemID = ia.parentItemID
"""


@dataclass(frozen=True)
class AttachmentMeta:
    parent_key: str | None
    title: str | None
    is_deleted: bool


@dataclass(frozen=True)
class ZoteroPdf:
    pdf_path: Path
    filename: str
    attachment_key: str
    item_key: str | None
    title: str


@dataclass
class ZoteroScan:
    installed: bool
    data_dir: Path
    storage_dir: Path
    pdfs: list[ZoteroPdf] = field(default_factory=list)
    metadata_available: bool = False


def _read_attachment_metadata(data_dir: Path, tmp_dir: Path) -> dict[str, AttachmentMeta] | None:
    """Map attachment folder key -> parent item key/title via a temporary read-only DB copy."""
    source_db = data_dir / "zotero.sqlite"
    if not source_db.is_file():
        return None

    tmp_dir.mkdir(parents=True, exist_ok=True)
    work_dir = tmp_dir / f"zotero_ro_{uuid.uuid4().hex[:10]}"
    work_dir.mkdir(parents=True, exist_ok=False)
    copy_db = work_dir / "zotero_copy.sqlite"

    try:
        shutil.copyfile(source_db, copy_db)
        source_wal = data_dir / "zotero.sqlite-wal"
        if source_wal.is_file() and source_wal.stat().st_size > 0:
            shutil.copyfile(source_wal, work_dir / "zotero_copy.sqlite-wal")

        conn = sqlite3.connect(f"file:{copy_db.as_posix()}?mode=ro", uri=True)
        try:
            rows = conn.execute(ATTACHMENTS_QUERY).fetchall()
        finally:
            conn.close()
    except (OSError, sqlite3.Error) as exc:
        logger.warning("Zotero metadata unavailable, falling back to filenames: %s", exc)
        return None
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)

    metadata: dict[str, AttachmentMeta] = {}
    for attachment_key, _path, parent_key, title, is_deleted in rows:
        metadata[str(attachment_key).upper()] = AttachmentMeta(
            parent_key=str(parent_key) if parent_key else None,
            title=str(title).strip() if title else None,
            is_deleted=bool(is_deleted),
        )
    return metadata


def scan_zotero_library(data_dir: Path, tmp_dir: Path) -> ZoteroScan:
    """List every PDF under ``<data_dir>/storage/<KEY>/`` with its best-known title and item key."""
    storage_dir = data_dir / "storage"
    scan = ZoteroScan(
        installed=storage_dir.is_dir(),
        data_dir=data_dir,
        storage_dir=storage_dir,
    )
    if not scan.installed:
        return scan

    metadata = _read_attachment_metadata(data_dir, tmp_dir)
    scan.metadata_available = metadata is not None

    for pdf_path in sorted(storage_dir.glob("*/*")):
        if not pdf_path.is_file() or pdf_path.suffix.lower() != ".pdf":
            continue
        attachment_key = pdf_path.parent.name.upper()
        meta = (metadata or {}).get(attachment_key)
        if meta is not None and meta.is_deleted:
            continue
        title = (meta.title if meta and meta.title else None) or pdf_path.stem
        scan.pdfs.append(
            ZoteroPdf(
                pdf_path=pdf_path,
                filename=pdf_path.name,
                attachment_key=attachment_key,
                item_key=meta.parent_key if meta else None,
                title=title,
            )
        )
    return scan


def lookup_storage_pdf(data_dir: Path, tmp_dir: Path, pdf_path: Path) -> ZoteroPdf | None:
    """Return Zotero metadata for a PDF that lives inside ``<data_dir>/storage``."""
    try:
        resolved = pdf_path.resolve()
        storage_root = (data_dir / "storage").resolve()
    except OSError:
        return None
    if not resolved.is_relative_to(storage_root):
        return None
    for item in scan_zotero_library(data_dir, tmp_dir).pdfs:
        if item.pdf_path.resolve() == resolved:
            return item
    return None


class FileHashCache:
    """In-process SHA-256 cache keyed by (path, mtime_ns, size) to keep status polling cheap."""

    def __init__(self) -> None:
        self._cache: dict[str, tuple[int, int, str]] = {}

    def get(self, path: Path) -> str:
        stat = path.stat()
        key = str(path.resolve()).lower()
        cached = self._cache.get(key)
        if cached and cached[0] == stat.st_mtime_ns and cached[1] == stat.st_size:
            return cached[2]
        digest = compute_file_hash(path)
        self._cache[key] = (stat.st_mtime_ns, stat.st_size, digest)
        return digest
