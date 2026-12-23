"""Hash-deduplicated PDF ingestion pipeline: copy into data/pdfs, parse, persist."""

from __future__ import annotations

import logging
import re
import shutil
import uuid
from dataclasses import dataclass
from pathlib import Path

from app.config import Settings
from app.parser.pdf_parser import compute_file_hash, parse_pdf, read_page_sizes
from app.schemas import PageSize, PaperSummary
from app.storage.db import Database


logger = logging.getLogger("paperlens.ingest")


class PdfIngestError(Exception):
    """Raised when a PDF cannot be copied or parsed."""


@dataclass(frozen=True)
class IngestResult:
    paper: PaperSummary
    created: bool


def sanitize_pdf_filename(filename: str) -> str:
    """Make a filesystem-safe PDF filename, keeping CJK characters readable."""
    stem = re.sub(r"[^A-Za-z0-9._\-\u4e00-\u9fff]+", "_", Path(filename).name).strip("._")
    if not stem:
        return "paper.pdf"
    if not stem.lower().endswith(".pdf"):
        stem = f"{stem}.pdf"
    # Keep stored names comfortably below Windows MAX_PATH limits.
    if len(stem) > 120:
        stem = f"{stem[:116].rstrip('._')}.pdf"
    return stem


def is_pdf_file(path: Path) -> bool:
    """Check the %PDF- magic header without trusting the extension alone."""
    try:
        with path.open("rb") as handle:
            return handle.read(5) == b"%PDF-"
    except OSError:
        return False


def _to_page_size_models(raw: dict[str, dict[str, float]]) -> dict[str, PageSize]:
    return {page: PageSize.model_validate(size) for page, size in raw.items()}


def ingest_pdf(
    db: Database,
    settings: Settings,
    source_path: Path,
    *,
    original_filename: str | None = None,
    source_origin: str = "upload",
    zotero_item_key: str | None = None,
    title_override: str | None = None,
    known_hash: str | None = None,
) -> IngestResult:
    """Import a PDF unless an identical file (same SHA-256) is already in the library."""
    file_hash = known_hash or compute_file_hash(source_path)
    existing = db.find_paper_by_hash(file_hash)
    if existing is not None:
        if source_origin == "zotero" and existing.source_origin != "zotero":
            db.mark_zotero_origin(existing.id, zotero_item_key)
            refreshed = db.get_paper_summary(existing.id)
            if refreshed is not None:
                existing = refreshed
        return IngestResult(paper=existing, created=False)

    display_name = original_filename or source_path.name
    paper_id = str(uuid.uuid4())
    stored_pdf_path = settings.pdfs_dir / f"{paper_id[:8]}_{sanitize_pdf_filename(display_name)}"

    try:
        shutil.copyfile(source_path, stored_pdf_path)
    except OSError as exc:
        raise PdfIngestError(f"无法复制 PDF：{exc}") from exc

    try:
        parsed = parse_pdf(
            stored_pdf_path,
            paper_id=paper_id,
            figures_dir=settings.figures_dir,
            original_filename=display_name,
        )
    except Exception as exc:
        stored_pdf_path.unlink(missing_ok=True)
        shutil.rmtree(settings.figures_dir / paper_id, ignore_errors=True)
        raise PdfIngestError(f"PDF 解析失败：{exc}") from exc

    title = (title_override or "").strip() or parsed.title
    summary = db.create_paper(
        paper_id=paper_id,
        file_hash=parsed.file_hash,
        title=title,
        filename=display_name,
        file_path=str(stored_pdf_path),
        page_count=parsed.page_count,
        blocks=parsed.blocks,
        sentences=parsed.sentences,
        page_sizes=_to_page_size_models(parsed.page_sizes),
        source_origin=source_origin,
        zotero_item_key=zotero_item_key,
    )
    return IngestResult(paper=summary, created=True)


def ensure_page_sizes(db: Database, paper_id: str, file_path: str) -> dict[str, PageSize]:
    """Return stored page sizes, computing and persisting them from the PDF when missing."""
    cached = db.get_page_sizes(paper_id)
    if cached is not None:
        return cached
    pdf_path = Path(file_path)
    if not pdf_path.is_file():
        logger.warning("Cannot backfill page sizes for %s: missing file %s", paper_id, pdf_path)
        return {}
    sizes = _to_page_size_models(read_page_sizes(pdf_path))
    db.set_page_sizes(paper_id, sizes)
    return sizes


def backfill_all_page_sizes(db: Database) -> int:
    """Backfill page_sizes_json for legacy rows created before the Phase 2 migration."""
    filled = 0
    for paper_id, file_path in db.list_papers_missing_page_sizes():
        if ensure_page_sizes(db, paper_id, file_path):
            filled += 1
    return filled
