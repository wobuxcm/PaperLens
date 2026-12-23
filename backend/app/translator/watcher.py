"""Watchdog background observer for automatic ingestion from workspace_exchange/translated/."""

from __future__ import annotations

import logging
import threading
import time
from pathlib import Path

from watchdog.events import FileSystemEvent, FileSystemEventHandler
from watchdog.observers import Observer

from app.schemas import ExchangeImportSummary
from app.storage.db import Database
from app.translator.exchange import align_translation_content, extract_paper_id_marker


logger = logging.getLogger("paperlens.watcher")
VALID_EXTENSIONS = {".md", ".txt"}


def _read_text_with_retry(path: Path, retries: int = 5, delay_s: float = 0.12) -> str | None:
    """Read a newly written file safely on Windows where editors may briefly hold locks."""
    for attempt in range(retries):
        if not path.exists() or not path.is_file():
            return None
        try:
            raw = path.read_bytes()
            if not raw.strip() and attempt < retries - 1:
                time.sleep(delay_s)
                continue
            for encoding in ("utf-8-sig", "utf-8", "gb18030"):
                try:
                    return raw.decode(encoding)
                except UnicodeDecodeError:
                    continue
            return raw.decode("utf-8", errors="replace")
        except PermissionError:
            time.sleep(delay_s)
        except OSError:
            return None
    return None


class TranslationExchangeWatcher:
    """Monitors workspace_exchange/translated/ and auto-imports valid translation files."""

    def __init__(self, db: Database, translated_dir: Path) -> None:
        self.db = db
        self.translated_dir = translated_dir
        self._observer: Observer | None = None
        self._lock = threading.Lock()
        self._processed_signatures: dict[str, tuple[int, int]] = {}

    def _is_candidate_file(self, path: Path) -> bool:
        if path.suffix.lower() not in VALID_EXTENSIONS:
            return False
        name = path.name
        if name.startswith((".", "~$")) or name.endswith((".tmp", ".part")):
            return False
        return path.exists() and path.is_file()

    def process_file(self, file_path: Path, *, force: bool = False) -> ExchangeImportSummary | None:
        """Attempt to match and import a single translated .md/.txt file into SQLite."""
        resolved = file_path.resolve()
        if not self._is_candidate_file(resolved):
            return None

        with self._lock:
            try:
                stat = resolved.stat()
            except OSError:
                return None
            sig = (stat.st_mtime_ns, stat.st_size)
            key = str(resolved).lower()
            if not force and self._processed_signatures.get(key) == sig:
                return None

            content = _read_text_with_retry(resolved)
            if not content:
                return None

            paper_id = extract_paper_id_marker(content)
            if paper_id and self.db.get_paper_record(paper_id) is None:
                paper_id = self.db.find_paper_by_prefix_or_slug(paper_id)
            if not paper_id:
                paper_id = self.db.find_paper_by_prefix_or_slug(resolved.stem)
            if not paper_id:
                logger.info("Translated file %s did not match any known paper.", resolved.name)
                return None

            sentences = self.db.list_sentences(paper_id)
            blocks = self.db.list_blocks(paper_id)
            result = align_translation_content(content, sentences, blocks)
            if not result.translations:
                return None

            is_heuristic = result.alignment_mode == "heuristic"
            updated_count = self.db.bulk_update_translations(
                paper_id,
                result.translations,
                source="external_ai",
                confidences=result.confidences if is_heuristic else None,
                low_confidence_seq_ids=set(result.low_confidence_seq_ids) if is_heuristic else None,
            )
            summary = ExchangeImportSummary(
                filename=resolved.name,
                updated_count=updated_count,
                total_sentences=len(sentences),
                missing_seq_ids=result.missing_seq_ids,
                warnings=result.warnings,
                alignment_mode=result.alignment_mode,
                low_confidence_seq_ids=result.low_confidence_seq_ids,
            )
            self.db.record_exchange_import(paper_id, summary)
            self._processed_signatures[key] = sig
            logger.info(
                "Auto-imported %s for paper %s (%d/%d sentences, mode=%s, low_conf=%d).",
                resolved.name,
                paper_id,
                updated_count,
                len(sentences),
                result.alignment_mode,
                len(result.low_confidence_seq_ids),
            )
            return summary

    def scan_directory(self) -> list[ExchangeImportSummary]:
        """Scan translated_dir for any unprocessed files."""
        self.translated_dir.mkdir(parents=True, exist_ok=True)
        results: list[ExchangeImportSummary] = []
        for path in sorted(self.translated_dir.iterdir()):
            summary = self.process_file(path)
            if summary is not None:
                results.append(summary)
        return results

    def start(self) -> None:
        """Start the background watchdog observer."""
        self.translated_dir.mkdir(parents=True, exist_ok=True)
        if self._observer is not None:
            return

        watcher = self

        class _Handler(FileSystemEventHandler):
            def on_created(self, event: FileSystemEvent) -> None:
                if not event.is_directory:
                    watcher.process_file(Path(str(event.src_path)))

            def on_modified(self, event: FileSystemEvent) -> None:
                if not event.is_directory:
                    watcher.process_file(Path(str(event.src_path)))

            def on_moved(self, event: FileSystemEvent) -> None:
                if not event.is_directory and getattr(event, "dest_path", None):
                    watcher.process_file(Path(str(event.dest_path)))

        observer = Observer()
        observer.schedule(_Handler(), str(self.translated_dir), recursive=False)
        observer.daemon = True
        observer.start()
        self._observer = observer
        self.scan_directory()

    def stop(self) -> None:
        """Stop the watchdog observer cleanly."""
        if self._observer is None:
            return
        self._observer.stop()
        self._observer.join(timeout=3.0)
        self._observer = None
