"""External-AI translation relay, API/SSE translation & exchange status routes."""

from __future__ import annotations

import asyncio
import json
import re
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import StreamingResponse

from app.parser.noise import classify_paper_noise
from app.parser.sample_paper import build_sample_translations_for_sentences
from app.schemas import (
    ApplySampleTranslationResponse,
    ExchangeStatusResponse,
    ExportTranslationPackResponse,
    ImportTranslationRequest,
    ImportTranslationResponse,
    SentenceItem,
    TranslateApiRequest,
    TranslateApiResponse,
    TranslationSource,
)
from app.services.ingest import ensure_page_sizes
from app.storage.db import Database
from app.translator.api_client import translate_sentences_via_api
from app.translator.exchange import (
    align_translation_content,
    export_translation_pack,
    slugify_title,
)
from app.api.deps import (
    _decode_uploaded_text,
    _get_db,
    _get_settings,
    _get_watcher,
    _resolve_api_config,
)


router = APIRouter()

@router.post(
    "/papers/{paper_id}/export-translation-pack",
    response_model=ExportTranslationPackResponse,
)
def post_export_translation_pack(
    paper_id: str, request: Request
) -> ExportTranslationPackResponse:
    db = _get_db(request)
    settings = _get_settings(request)

    summary = db.get_paper_summary(paper_id)
    if summary is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    sentences = db.list_sentences(paper_id)
    glossary = db.list_glossary()

    exported = export_translation_pack(
        summary,
        sentences,
        glossary,
        settings.to_translate_dir,
        settings.translated_dir,
    )
    ai_instruction = str(exported["ai_instruction"])
    return ExportTranslationPackResponse(
        file_path=str(exported["file_path"]),
        filename=str(exported["filename"]),
        sentence_count=int(exported["sentence_count"]),
        content=str(exported["content"]),
        ai_instruction=ai_instruction,
        workbuddy_instruction=ai_instruction,
        expected_translated_path=str(exported["expected_translated_path"]),
    )


@router.post(
    "/papers/{paper_id}/import-translation",
    response_model=ImportTranslationResponse,
)
def post_import_translation(
    paper_id: str,
    body: ImportTranslationRequest,
    request: Request,
) -> ImportTranslationResponse:
    db = _get_db(request)
    if db.get_paper_record(paper_id) is None:
        raise HTTPException(status_code=404, detail="论文不存在。")

    sentences = db.list_sentences(paper_id)
    blocks = db.list_blocks(paper_id)
    result = align_translation_content(body.content, sentences, blocks)
    is_heuristic = result.alignment_mode == "heuristic"
    updated_count = db.bulk_update_translations(
        paper_id,
        result.translations,
        source=body.source,
        confidences=result.confidences if is_heuristic else None,
        low_confidence_seq_ids=set(result.low_confidence_seq_ids) if is_heuristic else None,
    )

    return ImportTranslationResponse(
        updated_count=updated_count,
        total_sentences=len(sentences),
        missing_seq_ids=result.missing_seq_ids,
        warnings=result.warnings,
        alignment_mode=result.alignment_mode,
        low_confidence_seq_ids=result.low_confidence_seq_ids,
    )


@router.post(
    "/papers/{paper_id}/import-translation-file",
    response_model=ImportTranslationResponse,
)
async def post_import_translation_file(
    paper_id: str,
    request: Request,
    file: UploadFile = File(...),
    source: TranslationSource = Form("external_ai"),
) -> ImportTranslationResponse:
    db = _get_db(request)
    if db.get_paper_record(paper_id) is None:
        raise HTTPException(status_code=404, detail="论文不存在。")

    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="上传的译文文件为空。")

    content = _decode_uploaded_text(raw_bytes)
    sentences = db.list_sentences(paper_id)
    blocks = db.list_blocks(paper_id)
    result = align_translation_content(content, sentences, blocks)
    is_heuristic = result.alignment_mode == "heuristic"
    updated_count = db.bulk_update_translations(
        paper_id,
        result.translations,
        source=source,
        confidences=result.confidences if is_heuristic else None,
        low_confidence_seq_ids=set(result.low_confidence_seq_ids) if is_heuristic else None,
    )

    return ImportTranslationResponse(
        updated_count=updated_count,
        total_sentences=len(sentences),
        missing_seq_ids=result.missing_seq_ids,
        warnings=result.warnings,
        alignment_mode=result.alignment_mode,
        low_confidence_seq_ids=result.low_confidence_seq_ids,
    )


@router.post(
    "/papers/{paper_id}/apply-sample-translation",
    response_model=ApplySampleTranslationResponse,
)
def post_apply_sample_translation(
    paper_id: str, request: Request
) -> ApplySampleTranslationResponse:
    db = _get_db(request)
    if db.get_paper_record(paper_id) is None:
        raise HTTPException(status_code=404, detail="论文不存在。")

    sentences = db.list_sentences(paper_id)
    mapped = build_sample_translations_for_sentences(
        [(s.seq_id, s.source_text) for s in sentences]
    )
    updated_count = db.bulk_update_translations(paper_id, mapped, source="external_ai")
    return ApplySampleTranslationResponse(
        updated_count=updated_count,
        total_sentences=len(sentences),
    )


_STREAM_SECRET_RE = re.compile(r"(?:Bearer\s+\S+|sk-[A-Za-z0-9_\-]{6,})", re.IGNORECASE)


def _sanitize_stream_error(exc: Exception, api_key: str) -> str:
    msg = str(exc) or exc.__class__.__name__
    if api_key:
        msg = msg.replace(api_key, "***")
    msg = _STREAM_SECRET_RE.sub("***", msg)
    return msg[:300]


def _format_sse_event(payload: dict[str, Any]) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"


def _prepare_translation_plan(
    db: Database,
    paper_id: str,
    record: dict[str, Any],
    body: TranslateApiRequest,
) -> tuple[
    list[SentenceItem],
    list[SentenceItem],
    list[int],
    dict[int, list[SentenceItem]],
    int,
]:
    """Select and order translation targets respecting only_missing, page_nums, skip_noise, priority_page, and max_sentences."""
    sentences = db.list_sentences(paper_id)
    candidates = (
        [s for s in sentences if not (s.translated_text and s.translated_text.strip())]
        if body.only_missing
        else list(sentences)
    )
    if body.page_nums is not None:
        allowed_pages = {p for p in body.page_nums if p >= 1}
        candidates = [s for s in candidates if s.page_num in allowed_pages]

    skipped_noise_count = 0
    if body.skip_noise:
        blocks = db.list_blocks(paper_id)
        page_sizes = ensure_page_sizes(db, paper_id, str(record["file_path"]))
        noise = classify_paper_noise(blocks, sentences, page_sizes)
        noise_ids = noise.all_noise_seq_ids
        if noise_ids:
            kept: list[SentenceItem] = []
            for sent in candidates:
                if sent.seq_id in noise_ids:
                    skipped_noise_count += 1
                else:
                    kept.append(sent)
            candidates = kept

    by_page: dict[int, list[SentenceItem]] = {}
    for sent in candidates:
        by_page.setdefault(sent.page_num, []).append(sent)

    asc_pages = sorted(by_page.keys())
    if body.priority_page is not None:
        ordered_pages = [p for p in asc_pages if p >= body.priority_page] + [
            p for p in asc_pages if p < body.priority_page
        ]
    else:
        ordered_pages = asc_pages

    ordered_targets: list[SentenceItem] = []
    for page_num in ordered_pages:
        ordered_targets.extend(by_page[page_num])

    if body.max_sentences is not None:
        ordered_targets = ordered_targets[: body.max_sentences]
        trimmed_by_page: dict[int, list[SentenceItem]] = {}
        for sent in ordered_targets:
            trimmed_by_page.setdefault(sent.page_num, []).append(sent)
        ordered_pages = [p for p in ordered_pages if p in trimmed_by_page]
        by_page = trimmed_by_page

    return sentences, ordered_targets, ordered_pages, by_page, skipped_noise_count


@router.post(
    "/papers/{paper_id}/translate-api",
    response_model=TranslateApiResponse,
)
async def post_translate_api(
    paper_id: str,
    body: TranslateApiRequest,
    request: Request,
) -> TranslateApiResponse:
    db = _get_db(request)
    settings = _get_settings(request)
    record = db.get_paper_record(paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")

    api_config = _resolve_api_config(
        settings,
        use_server_default=body.use_server_default,
        base_url=body.base_url,
        api_key=body.api_key,
        model=body.model,
    )

    sentences, targets, _, _, _ = _prepare_translation_plan(db, paper_id, record, body)

    glossary = db.list_glossary()
    updated_count = 0

    def persist_batch(batch_map: dict[str, str]) -> None:
        nonlocal updated_count
        updated_count += db.bulk_update_translations(paper_id, batch_map, source="api")

    _, failed_seq_ids = await translate_sentences_via_api(
        targets,
        glossary,
        api_config,
        on_batch_done=persist_batch,
    )
    return TranslateApiResponse(
        updated_count=updated_count,
        total_sentences=len(sentences),
        failed_seq_ids=failed_seq_ids,
    )


@router.post("/papers/{paper_id}/translate-api/stream")
async def post_translate_api_stream(
    paper_id: str,
    body: TranslateApiRequest,
    request: Request,
) -> StreamingResponse:
    db = _get_db(request)
    settings = _get_settings(request)
    record = db.get_paper_record(paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")

    api_config = _resolve_api_config(
        settings,
        use_server_default=body.use_server_default,
        base_url=body.base_url,
        api_key=body.api_key,
        model=body.model,
    )

    sentences, ordered_targets, ordered_pages, page_groups, skipped_noise_count = (
        _prepare_translation_plan(db, paper_id, record, body)
    )
    glossary = db.list_glossary()
    total_targets = len(ordered_targets)
    total_sentences = len(sentences)

    async def event_gen() -> AsyncIterator[str]:
        yield _format_sse_event(
            {
                "event": "start",
                "total_targets": total_targets,
                "skipped_noise": skipped_noise_count,
                "ordered_pages": ordered_pages,
            }
        )

        updated_total = 0
        completed_targets = 0
        all_failed: list[str] = []

        try:
            for page_num in ordered_pages:
                if await request.is_disconnected():
                    return
                page_targets = page_groups.get(page_num, [])
                if not page_targets:
                    continue

                page_persisted: dict[str, str] = {}
                page_updated = 0

                def persist_batch(batch_map: dict[str, str]) -> None:
                    nonlocal page_updated
                    if not batch_map:
                        return
                    page_updated += db.bulk_update_translations(
                        paper_id, batch_map, source="api"
                    )
                    page_persisted.update(batch_map)

                page_translations, page_failed = await translate_sentences_via_api(
                    page_targets,
                    glossary,
                    api_config,
                    on_batch_done=persist_batch,
                )
                remaining = {
                    seq_id: text
                    for seq_id, text in page_translations.items()
                    if seq_id not in page_persisted and text and text.strip()
                }
                if remaining:
                    page_updated += db.bulk_update_translations(
                        paper_id, remaining, source="api"
                    )
                    page_persisted.update(remaining)

                updated_total += page_updated
                completed_targets += len(page_targets)
                all_failed.extend(page_failed)

                yield _format_sse_event(
                    {
                        "event": "batch",
                        "page_num": page_num,
                        "translations": page_persisted,
                        "updated_count": page_updated,
                        "completed_targets": completed_targets,
                        "total_targets": total_targets,
                        "failed_seq_ids": page_failed,
                    }
                )

            yield _format_sse_event(
                {
                    "event": "done",
                    "updated_count": updated_total,
                    "total_sentences": total_sentences,
                    "skipped_noise": skipped_noise_count,
                    "failed_seq_ids": all_failed,
                }
            )
        except asyncio.CancelledError:
            return
        except Exception as exc:
            yield _format_sse_event(
                {
                    "event": "error",
                    "detail": _sanitize_stream_error(exc, api_config.api_key),
                }
            )

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


@router.get(
    "/papers/{paper_id}/exchange-status",
    response_model=ExchangeStatusResponse,
)
def get_exchange_status(paper_id: str, request: Request) -> ExchangeStatusResponse:
    db = _get_db(request)
    settings = _get_settings(request)
    watcher = _get_watcher(request)

    summary = db.get_paper_summary(paper_id)
    if summary is None:
        raise HTTPException(status_code=404, detail="论文不存在。")

    watcher.scan_directory()

    short_id = paper_id.replace("-", "")[:8].lower()
    slug = slugify_title(summary.title or Path(summary.filename).stem)
    pending_files: list[str] = []
    if settings.to_translate_dir.exists():
        for path in sorted(settings.to_translate_dir.iterdir()):
            if not path.is_file():
                continue
            lower_name = path.name.lower()
            if short_id in lower_name or (slug and slug in lower_name):
                pending_files.append(path.name)

    last_at, last_summary = db.get_exchange_event(paper_id)
    return ExchangeStatusResponse(
        pending_files=pending_files,
        last_auto_imported_at=last_at,
        last_import_summary=last_summary,
    )
