"""REST API routes for PaperLens (Phase 1 + Phase 2 View A + Phase 3 Zotero & iPad)."""

from __future__ import annotations

import asyncio
import html
import json
import logging
import re
import shutil
import uuid
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlsplit

from fastapi import APIRouter, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import Response, StreamingResponse

from app import __version__
from app.config import Settings, load_server_llm_config
from app.dictionary.gloss import (
    ABBR_GLOSS,
    _lookup_single_word,
    _normalize_gloss_source,
    gloss_sentence_offline,
    normalize_apostrophes,
)
from app.dictionary.lexicon import OFFLINE_LEXICON
from app.dictionary.pdf_words import (
    build_aligned_word_items,
    extract_page_words,
    extract_raw_page_tokens,
    find_uncovered_body_words,
    supplement_cached_apostrophe_words,
)
from app.parser.noise import classify_paper_noise
from app.parser.pdf_parser import extract_page_sentence_rects
from app.parser.references import (
    extract_paper_outline,
    extract_paper_references,
    reference_lines,
    render_page_crop_png,
)
from app.parser.sample_paper import (
    SAMPLE_FILENAME,
    build_sample_translations_for_sentences,
    ensure_sample_pdf,
)
from app.schemas import (
    AiNoteSummaryRequest,
    AiNoteSummaryResponse,
    AlignPageWordsRequest,
    ApiConfig,
    AppendNoteRequest,
    ApplySampleTranslationResponse,
    EnrichWordsRequest,
    EnrichWordsResponse,
    ExchangeStatusResponse,
    ExportTranslationPackResponse,
    GlossaryListResponse,
    GlossaryUpdateRequest,
    GlossaryUpdateResponse,
    GlossRequest,
    GlossResponse,
    GlossUpdateRequest,
    HealthResponse,
    ImportTranslationRequest,
    ImportTranslationResponse,
    LanInfoResponse,
    LlmTestRequest,
    LlmTestResponse,
    MountTranslatedPdfResponse,
    NoteSingleResponse,
    NoteUpdateRequest,
    OkResponse,
    OpenLocalPathRequest,
    OpenLocalPathResponse,
    PageSentenceRectsResponse,
    PageWordsResponse,
    PaperDetailResponse,
    PaperListResponse,
    PaperOutlineResponse,
    PaperReferencesResponse,
    PdfReferenceLine,
    PaperSingleResponse,
    ReadingStateItem,
    ReadingStateUpdateRequest,
    RevealBatchRequest,
    RevealBatchResponse,
    SentenceItem,
    SentencePatchRequest,
    SentenceRectItem,
    SentenceSingleResponse,
    ServerLlmStatusResponse,
    TranslateApiRequest,
    TranslateApiResponse,
    TranslationSource,
    UnmountTranslatedPdfResponse,
    WordGlossToken,
    ZoteroImportFailure,
    ZoteroImportRequest,
    ZoteroImportResponse,
    ZoteroNoteSyncRequest,
    ZoteroNoteSyncResponse,
    ZoteroPdfPreview,
    ZoteroStatusResponse,
)
from app.services.ingest import (
    PdfIngestError,
    ensure_page_sizes,
    ingest_pdf,
    is_pdf_file,
    sanitize_pdf_filename,
)
from app.services.offline_export import build_offline_reader_html
from app.storage.db import Database, NoteConflict, pdf_url_for
from app.translator.api_client import (
    align_page_words_via_api,
    enrich_words_via_api,
    gloss_sentence_via_api,
    ping_llm_api,
    summarize_note_via_api,
    translate_sentences_via_api,
)
from app.translator.exchange import (
    align_translation_content,
    export_translation_pack,
    slugify_title,
)
from app.translator.watcher import TranslationExchangeWatcher
from app.utils.markdown_html import markdown_to_html
from app.utils.network import detect_lan_ipv4_addresses
from app.utils.lan_access import on_host
from app.zotero.importer import FileHashCache, lookup_storage_pdf, scan_zotero_library
from app.zotero.web_api import ZoteroSyncError, push_child_note


router = APIRouter(prefix="/api")
logger = logging.getLogger("paperlens.routes")

_ENRICHABLE_GLOSS_WORD_RE = re.compile(r"^[A-Za-z][A-Za-z'\-/]*[A-Za-z']?$")
_CURLY_APOSTROPHE_ONLY = frozenset({"’", "‘", "ʼ", "′"})


def _is_enrichable_missing_token(tok: WordGlossToken) -> bool:
    """Return True when a non-punctuation, non-manual token has empty zh and is an English word."""
    if tok.is_punctuation or tok.source == "manual" or tok.zh.strip():
        return False
    norm = normalize_apostrophes(tok.word).strip()
    if len(norm) < 2 or not _ENRICHABLE_GLOSS_WORD_RE.fullmatch(norm):
        return False
    alpha_count = sum(1 for ch in norm if ch.isascii() and ch.isalpha())
    return alpha_count >= 2


def _has_broken_apostrophe_split(tokens: list[WordGlossToken]) -> bool:
    """Detect legacy cached glosses where curly apostrophe words were split into e.g. user + ’ + s."""
    for idx in range(1, len(tokens) - 1):
        if tokens[idx].word in _CURLY_APOSTROPHE_ONLY:
            prev_w = tokens[idx - 1].word
            next_w = tokens[idx + 1].word
            if prev_w.isalpha() and next_w.isalpha():
                return True
    return False


def _preserve_manual_and_api_glosses(
    new_tokens: list[WordGlossToken],
    old_tokens: list[WordGlossToken],
    *,
    preserve_api: bool = True,
) -> list[WordGlossToken]:
    """Preserve user manual edits (and optionally non-empty API edits) without cross-contaminating repeated words."""
    same_len = len(new_tokens) == len(old_tokens)
    manual_by_pos: dict[tuple[int, str], WordGlossToken] = {}
    manual_by_occ: dict[tuple[str, int], WordGlossToken] = {}
    api_by_pos: dict[tuple[int, str], WordGlossToken] = {}

    old_occ_counts: dict[str, int] = {}
    for idx, old_tok in enumerate(old_tokens):
        key = normalize_apostrophes(old_tok.word).strip().lower()
        if not key:
            continue
        occ = old_occ_counts.get(key, 0)
        old_occ_counts[key] = occ + 1
        if old_tok.source == "manual":
            manual_by_pos[(idx, key)] = old_tok
            manual_by_occ[(key, occ)] = old_tok
        elif preserve_api and old_tok.source == "api" and old_tok.zh.strip():
            api_by_pos[(idx, key)] = old_tok

    if not manual_by_occ and not api_by_pos:
        return new_tokens

    merged: list[WordGlossToken] = []
    new_occ_counts: dict[str, int] = {}
    for idx, tok in enumerate(new_tokens):
        key = normalize_apostrophes(tok.word).strip().lower()
        occ = new_occ_counts.get(key, 0) if key else 0
        if key:
            new_occ_counts[key] = occ + 1

        if same_len and (idx, key) in manual_by_pos:
            old_m = manual_by_pos[(idx, key)]
            merged.append(tok.model_copy(update={"zh": old_m.zh, "source": "manual"}))
        elif not same_len and (key, occ) in manual_by_occ:
            old_m = manual_by_occ[(key, occ)]
            merged.append(tok.model_copy(update={"zh": old_m.zh, "source": "manual"}))
        elif preserve_api and same_len and (idx, key) in api_by_pos:
            old_a = api_by_pos[(idx, key)]
            merged.append(tok.model_copy(update={"zh": old_a.zh, "source": "api"}))
        else:
            merged.append(tok)
    return merged


def _get_db(request: Request) -> Database:
    return request.app.state.db


def _get_settings(request: Request) -> Settings:
    return request.app.state.settings


def _get_watcher(request: Request) -> TranslationExchangeWatcher:
    return request.app.state.watcher


def _get_hash_cache(request: Request) -> FileHashCache:
    return request.app.state.hash_cache


def _decode_uploaded_text(raw: bytes) -> str:
    for encoding in ("utf-8-sig", "utf-8", "gb18030"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def _safe_unlink_under(file_path: str | None, allowed_dir: Path) -> None:
    if not file_path:
        return
    target = Path(file_path)
    try:
        if target.exists() and target.resolve().is_relative_to(allowed_dir.resolve()):
            target.unlink(missing_ok=True)
    except OSError:
        pass


def _resolve_api_config(
    settings: Settings,
    *,
    use_server_default: bool,
    base_url: str | None,
    api_key: str | None,
    model: str | None,
) -> ApiConfig:
    """Resolve effective OpenAI-compatible API config from explicit fields or server defaults."""
    explicit_key = (api_key or "").strip()
    server_cfg = load_server_llm_config(settings.env_file)

    if explicit_key:
        resolved_url = (base_url or server_cfg.base_url).strip()
        resolved_model = (model or server_cfg.default_model).strip()
        if not resolved_url or not resolved_model:
            raise HTTPException(
                status_code=400,
                detail="使用自定义 API Key 时请同时填写 Base URL 和模型名称。",
            )
        return ApiConfig(
            base_url=resolved_url,
            api_key=explicit_key,
            model=resolved_model,
        )

    if use_server_default:
        if not server_cfg.configured or not server_cfg.api_key:
            raise HTTPException(
                status_code=400,
                detail="后端尚未检测到可用的默认大模型密钥，请检查 backend/.env 或改用自定义 API。",
            )
        if base_url and base_url.strip().rstrip("/") != server_cfg.base_url.strip().rstrip("/"):
            raise HTTPException(status_code=400, detail="自定义 API 地址请同时提供对应的密钥。")
        resolved_model = (model or server_cfg.default_model).strip()
        return ApiConfig(
            base_url=server_cfg.base_url.strip(),
            api_key=server_cfg.api_key,
            model=resolved_model,
        )

    raise HTTPException(
        status_code=400,
        detail="请提供 API Key，或启用后端默认大模型配置。",
    )


# ----------------------------------------------------------------------
# Health, Network LAN Info & Glossary
# ----------------------------------------------------------------------
@router.get("/health", response_model=HealthResponse)
def get_health(request: Request) -> HealthResponse:
    settings = _get_settings(request)
    server_mode = bool(getattr(request.app.state, "server_mode", False))
    is_local_host = on_host(request) and urlsplit(str(request.url)).hostname in {
        "127.0.0.1",
        "localhost",
        "::1",
    }
    local_client = not server_mode and (not settings.lan_mode or is_local_host)
    return HealthResponse(
        status="ok",
        version=__version__,
        exchange_dir=str(settings.exchange_dir) if local_client else "",
        project_root=str(settings.project_root) if local_client else None,
        data_dir=str(settings.data_dir) if local_client else None,
        db_path=str(settings.db_path) if local_client else None,
        lan_mode=settings.lan_mode,
        server_mode=server_mode,
        local_zotero_available=local_client,
    )


@router.get("/network/lan-info", response_model=LanInfoResponse)
def get_lan_info(request: Request) -> LanInfoResponse:
    settings = _get_settings(request)
    ips = detect_lan_ipv4_addresses()
    lan_urls = [f"http://{ip}:{settings.port}" for ip in ips]
    return LanInfoResponse(
        lan_mode=settings.lan_mode,
        host=settings.host,
        port=settings.port,
        local_url=f"http://127.0.0.1:{settings.port}",
        lan_urls=lan_urls,
        primary_lan_url=lan_urls[0] if lan_urls else None,
        pair_token=request.app.state.pair_token if settings.lan_mode and on_host(request) else None,
    )


@router.get("/llm/status", response_model=ServerLlmStatusResponse)
def get_llm_status(request: Request) -> ServerLlmStatusResponse:
    settings = _get_settings(request)
    cfg = load_server_llm_config(settings.env_file)
    return ServerLlmStatusResponse(
        configured=cfg.configured,
        provider_label=cfg.provider_label,
        base_url=cfg.base_url,
        default_model=cfg.default_model,
        available_models=cfg.available_models,
        key_masked=cfg.key_masked,
        key_source=cfg.key_source,
    )


@router.post("/llm/test", response_model=LlmTestResponse)
async def post_llm_test(
    request: Request,
    body: LlmTestRequest | None = None,
) -> LlmTestResponse:
    settings = _get_settings(request)
    req = body or LlmTestRequest()
    try:
        api_config = _resolve_api_config(
            settings,
            use_server_default=req.use_server_default,
            base_url=req.base_url,
            api_key=req.api_key,
            model=req.model,
        )
    except HTTPException as exc:
        return LlmTestResponse(
            ok=False,
            model=(req.model or "").strip(),
            latency_ms=0,
            reply="",
            error=str(exc.detail),
        )

    ok, latency_ms, reply, error = await ping_llm_api(api_config)
    return LlmTestResponse(
        ok=ok,
        model=api_config.model,
        latency_ms=latency_ms,
        reply=reply,
        error=error,
    )


@router.get("/glossary", response_model=GlossaryListResponse)
def get_glossary(request: Request) -> GlossaryListResponse:
    db = _get_db(request)
    return GlossaryListResponse(terms=db.list_glossary())


@router.put("/glossary", response_model=GlossaryUpdateResponse)
def put_glossary(body: GlossaryUpdateRequest, request: Request) -> GlossaryUpdateResponse:
    db = _get_db(request)
    count = db.replace_glossary(body.terms)
    return GlossaryUpdateResponse(ok=True, count=count)


# ----------------------------------------------------------------------
# Zotero Read-Only Status & One-Click Local Import
# ----------------------------------------------------------------------
@router.get("/zotero/status", response_model=ZoteroStatusResponse)
def get_zotero_status(request: Request, zotero_dir: str | None = None) -> ZoteroStatusResponse:
    db = _get_db(request)
    settings = _get_settings(request)
    hash_cache = _get_hash_cache(request)

    target_dir = Path(zotero_dir).expanduser().resolve() if zotero_dir else settings.zotero_dir
    scan = scan_zotero_library(target_dir, settings.tmp_dir)
    existing_hashes = db.list_file_hashes()

    previews: list[ZoteroPdfPreview] = []
    imported_count = 0
    for item in scan.pdfs:
        try:
            digest = hash_cache.get(item.pdf_path)
            already = digest in existing_hashes
        except OSError:
            already = False
        if already:
            imported_count += 1
        previews.append(
            ZoteroPdfPreview(
                filename=item.filename,
                title=item.title,
                item_key=item.item_key,
                already_imported=already,
            )
        )

    return ZoteroStatusResponse(
        installed=scan.installed,
        data_dir=str(scan.data_dir),
        storage_dir=str(scan.storage_dir),
        pdf_count=len(previews),
        imported_count=imported_count,
        pdf_preview=previews,
    )


@router.post("/zotero/import-local", response_model=ZoteroImportResponse)
def post_zotero_import_local(
    request: Request,
    body: ZoteroImportRequest | None = None,
) -> ZoteroImportResponse:
    db = _get_db(request)
    settings = _get_settings(request)
    hash_cache = _get_hash_cache(request)

    custom_dir = body.zotero_dir.strip() if (body and body.zotero_dir) else None
    target_dir = Path(custom_dir).expanduser().resolve() if custom_dir else settings.zotero_dir
    scan = scan_zotero_library(target_dir, settings.tmp_dir)
    if not scan.installed:
        raise HTTPException(
            status_code=404,
            detail=f"未找到 Zotero 存储目录：{scan.storage_dir}",
        )

    imported_count = 0
    skipped_count = 0
    failed: list[ZoteroImportFailure] = []
    papers = []

    for item in scan.pdfs:
        try:
            known_hash = hash_cache.get(item.pdf_path)
            result = ingest_pdf(
                db,
                settings,
                item.pdf_path,
                original_filename=item.filename,
                source_origin="zotero",
                zotero_item_key=item.item_key,
                title_override=item.title,
                known_hash=known_hash,
            )
            papers.append(result.paper)
            if result.created:
                imported_count += 1
            else:
                skipped_count += 1
        except (PdfIngestError, OSError) as exc:
            failed.append(ZoteroImportFailure(filename=item.filename, error=str(exc)))

    return ZoteroImportResponse(
        imported_count=imported_count,
        skipped_count=skipped_count,
        failed=failed,
        papers=papers,
    )


# ----------------------------------------------------------------------
# Papers CRUD, Upload, Sample Paper & Local-Path Bridge
# ----------------------------------------------------------------------
@router.get("/papers", response_model=PaperListResponse)
def list_papers(request: Request) -> PaperListResponse:
    db = _get_db(request)
    return PaperListResponse(papers=db.list_papers())


@router.post("/papers/upload", response_model=PaperSingleResponse)
async def upload_paper(
    request: Request,
    file: UploadFile = File(...),
) -> PaperSingleResponse:
    db = _get_db(request)
    settings = _get_settings(request)

    original_name = file.filename or "uploaded_paper.pdf"
    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="上传文件为空。")
    if not original_name.lower().endswith(".pdf") and not raw_bytes.startswith(b"%PDF-"):
        raise HTTPException(status_code=400, detail="仅支持 PDF 文件上传。")

    settings.tmp_dir.mkdir(parents=True, exist_ok=True)
    temp_pdf = settings.tmp_dir / f"upload_{uuid.uuid4().hex[:12]}.pdf"
    temp_pdf.write_bytes(raw_bytes)
    try:
        result = ingest_pdf(
            db,
            settings,
            temp_pdf,
            original_filename=original_name,
            source_origin="upload",
        )
    except PdfIngestError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    finally:
        temp_pdf.unlink(missing_ok=True)

    return PaperSingleResponse(paper=result.paper)


@router.post("/papers/load-sample", response_model=PaperSingleResponse)
def load_sample_paper(request: Request) -> PaperSingleResponse:
    db = _get_db(request)
    settings = _get_settings(request)

    sample_pdf = ensure_sample_pdf(settings.samples_dir)
    try:
        result = ingest_pdf(
            db,
            settings,
            sample_pdf,
            original_filename=SAMPLE_FILENAME,
            source_origin="sample",
        )
    except PdfIngestError as exc:
        raise HTTPException(status_code=500, detail=f"示例论文解析失败：{exc}") from exc

    return PaperSingleResponse(paper=result.paper)


@router.post("/papers/open-local-path", response_model=OpenLocalPathResponse)
def open_local_path(
    body: OpenLocalPathRequest,
    request: Request,
) -> OpenLocalPathResponse:
    db = _get_db(request)
    settings = _get_settings(request)

    raw_path = body.path.strip().strip('"').strip("'")
    target = Path(raw_path).expanduser()
    if not target.is_file():
        raise HTTPException(status_code=404, detail=f"本地 PDF 文件不存在：{target}")
    if target.suffix.lower() != ".pdf" and not is_pdf_file(target):
        raise HTTPException(status_code=400, detail="指定路径不是有效的 PDF 文件。")
    if not is_pdf_file(target):
        raise HTTPException(status_code=400, detail="文件内容不是有效的 PDF 格式。")

    zotero_meta = lookup_storage_pdf(settings.zotero_dir, settings.tmp_dir, target)
    source_origin = "zotero" if zotero_meta is not None else "local_path"
    try:
        result = ingest_pdf(
            db,
            settings,
            target,
            original_filename=target.name,
            source_origin=source_origin,
            zotero_item_key=zotero_meta.item_key if zotero_meta else None,
            title_override=zotero_meta.title if zotero_meta else None,
        )
    except PdfIngestError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return OpenLocalPathResponse(paper=result.paper, created=result.created)


@router.get("/papers/{paper_id}", response_model=PaperDetailResponse)
def get_paper_detail(paper_id: str, request: Request) -> PaperDetailResponse:
    db = _get_db(request)
    summary = db.get_paper_summary(paper_id)
    record = db.get_paper_record(paper_id)
    if summary is None or record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    blocks = db.list_blocks(paper_id)
    sentences = db.list_sentences(paper_id)
    note = db.get_note(paper_id)
    if note is None:
        raise HTTPException(status_code=404, detail="论文笔记不存在。")
    page_sizes = ensure_page_sizes(db, paper_id, record["file_path"])
    reading_state = db.get_reading_state(paper_id)
    noise = classify_paper_noise(blocks, sentences, page_sizes)
    return PaperDetailResponse(
        paper=summary,
        blocks=blocks,
        sentences=sentences,
        note=note,
        page_sizes=page_sizes,
        reading_state=reading_state,
        header_footer_seq_ids=noise.header_footer_seq_ids,
        reference_seq_ids=noise.reference_seq_ids,
    )


# ----------------------------------------------------------------------
# Batch 1: Cross-Device Reading State, Outline, References & Page Crop
# ----------------------------------------------------------------------
@router.get("/papers/{paper_id}/reading-state", response_model=ReadingStateItem)
def get_paper_reading_state(paper_id: str, request: Request) -> ReadingStateItem:
    db = _get_db(request)
    state = db.get_reading_state(paper_id)
    if state is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    return state


@router.put("/papers/{paper_id}/reading-state", response_model=ReadingStateItem)
def put_paper_reading_state(
    paper_id: str,
    body: ReadingStateUpdateRequest,
    request: Request,
) -> ReadingStateItem:
    db = _get_db(request)
    state = db.upsert_reading_state(
        paper_id,
        last_page_num=body.last_page_num,
        last_active_view=body.last_active_view,
        pdf_scratched_word_ids=body.pdf_scratched_word_ids,
        add_pdf_scratched_word_ids=body.add_pdf_scratched_word_ids,
    )
    if state is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    return state


@router.get("/papers/{paper_id}/outline", response_model=PaperOutlineResponse)
def get_paper_outline(paper_id: str, request: Request) -> PaperOutlineResponse:
    db = _get_db(request)
    record = db.get_paper_record(paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    blocks = db.list_blocks(paper_id)
    pdf_path = Path(str(record["file_path"]))
    items = extract_paper_outline(
        pdf_path if pdf_path.is_file() else None,
        blocks,
        int(record["page_count"] or 1),
    )
    return PaperOutlineResponse(paper_id=paper_id, items=items)


@router.get("/papers/{paper_id}/references", response_model=PaperReferencesResponse)
def get_paper_references(paper_id: str, request: Request) -> PaperReferencesResponse:
    db = _get_db(request)
    record = db.get_paper_record(paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    blocks = db.list_blocks(paper_id)
    sentences = db.list_sentences(paper_id)
    page_sizes = ensure_page_sizes(db, paper_id, str(record["file_path"]))
    pdf_path = Path(str(record["file_path"]))
    return extract_paper_references(
        paper_id,
        pdf_path if pdf_path.is_file() else None,
        blocks,
        sentences,
        page_sizes,
        library_papers=db.list_papers(),
    )


@router.get("/papers/{paper_id}/reference-lines", response_model=list[PdfReferenceLine])
def get_reference_lines(paper_id: str, request: Request, page: int = Query(ge=1)):
    record = _get_db(request).get_paper_record(paper_id)
    if not record or not Path(record["file_path"]).is_file():
        raise HTTPException(404, "没有找到本地论文副本。")
    if page > record["page_count"]:
        raise HTTPException(404, "页码超出范围。")
    return reference_lines(Path(record["file_path"]), page)


@router.get("/papers/{paper_id}/sentence-rects", response_model=PageSentenceRectsResponse)
def get_paper_sentence_rects(
    paper_id: str,
    request: Request,
    page: int = Query(default=1, ge=1),
) -> PageSentenceRectsResponse:
    db = _get_db(request)
    record = db.get_paper_record(paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    page_count = int(record["page_count"] or 0)
    if page_count > 0 and page > page_count:
        raise HTTPException(status_code=404, detail=f"页码 {page} 超出范围 (1..{page_count})。")
    pdf_path = Path(str(record["file_path"]))
    if not pdf_path.is_file():
        raise HTTPException(status_code=404, detail="本地 PDF 源文件不存在。")

    page_blocks = [b for b in db.list_blocks(paper_id) if b.page_num == page]
    page_sentences = [s for s in db.list_sentences(paper_id) if s.page_num == page]
    try:
        raw_items = extract_page_sentence_rects(pdf_path, page, page_blocks, page_sentences)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return PageSentenceRectsResponse(
        paper_id=paper_id,
        page_num=page,
        sentences=[
            SentenceRectItem(
                seq_id=item["seq_id"],
                block_id=item["block_id"],
                rects=item["rects"],
            )
            for item in raw_items
        ],
    )


@router.get("/papers/{paper_id}/page-crop")
def get_paper_page_crop(
    paper_id: str,
    request: Request,
    page: int = Query(...),
    x0: float = Query(...),
    y0: float = Query(...),
    x1: float = Query(...),
    y1: float = Query(...),
) -> Response:
    db = _get_db(request)
    record = db.get_paper_record(paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    if page < 1:
        raise HTTPException(status_code=400, detail="页码必须大于等于 1。")
    page_count = int(record["page_count"] or 0)
    if page_count > 0 and page > page_count:
        raise HTTPException(
            status_code=404,
            detail=f"页码 {page} 超出范围 (1..{page_count})。",
        )
    pdf_path = Path(str(record["file_path"]))
    if not pdf_path.is_file():
        raise HTTPException(status_code=404, detail="本地 PDF 源文件不存在。")
    try:
        png_bytes = render_page_crop_png(pdf_path, page, x0, y0, x1, y1)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail="本地 PDF 源文件不存在。") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return Response(
        content=png_bytes,
        media_type="image/png",
        headers={"Cache-Control": "public, max-age=3600"},
    )


@router.delete("/papers/{paper_id}", response_model=OkResponse)
def delete_paper(paper_id: str, request: Request) -> OkResponse:
    db = _get_db(request)
    settings = _get_settings(request)

    deleted = db.delete_paper(paper_id)
    if deleted is None:
        raise HTTPException(status_code=404, detail="论文不存在。")

    _safe_unlink_under(deleted.get("file_path"), settings.pdfs_dir)
    _safe_unlink_under(deleted.get("translated_pdf_path"), settings.translated_pdfs_dir)
    shutil.rmtree(settings.figures_dir / paper_id, ignore_errors=True)
    return OkResponse(ok=True)


# ----------------------------------------------------------------------
# Phase 2: Mount / Unmount External Translated PDF (View A Optional Layer)
# ----------------------------------------------------------------------
@router.post(
    "/papers/{paper_id}/mount-translated-pdf",
    response_model=MountTranslatedPdfResponse,
)
async def mount_translated_pdf(
    paper_id: str,
    request: Request,
    file: UploadFile = File(...),
) -> MountTranslatedPdfResponse:
    db = _get_db(request)
    settings = _get_settings(request)

    record = db.get_paper_record(paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")

    original_name = file.filename or "translated.pdf"
    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="上传的中文 PDF 文件为空。")
    if not raw_bytes.startswith(b"%PDF-"):
        raise HTTPException(status_code=400, detail="挂载文件必须是有效的 PDF 格式。")

    settings.translated_pdfs_dir.mkdir(parents=True, exist_ok=True)
    safe_name = sanitize_pdf_filename(original_name)
    stored_path = settings.translated_pdfs_dir / f"{paper_id[:8]}_{uuid.uuid4().hex[:6]}_{safe_name}"
    stored_path.write_bytes(raw_bytes)

    old_path = record.get("translated_pdf_path")
    db.set_translated_pdf_path(paper_id, str(stored_path))
    if old_path and old_path != str(stored_path):
        _safe_unlink_under(old_path, settings.translated_pdfs_dir)

    updated = db.get_paper_summary(paper_id)
    if updated is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    return MountTranslatedPdfResponse(
        paper=updated,
        translated_pdf_url=pdf_url_for(str(stored_path), mount="/data/translated_pdfs"),
    )


@router.delete(
    "/papers/{paper_id}/mount-translated-pdf",
    response_model=UnmountTranslatedPdfResponse,
)
def unmount_translated_pdf(
    paper_id: str,
    request: Request,
) -> UnmountTranslatedPdfResponse:
    db = _get_db(request)
    settings = _get_settings(request)

    record = db.get_paper_record(paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")

    old_path = record.get("translated_pdf_path")
    db.set_translated_pdf_path(paper_id, None)
    _safe_unlink_under(old_path, settings.translated_pdfs_dir)

    updated = db.get_paper_summary(paper_id)
    if updated is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    return UnmountTranslatedPdfResponse(ok=True, paper=updated)


def _resolve_page_dimensions(
    db: Database,
    paper_id: str,
    file_path: str,
    page_num: int,
) -> tuple[float, float]:
    """Return cached (width, height) in PDF points for one page without re-extracting tokens."""
    page_sizes = ensure_page_sizes(db, paper_id, file_path)
    size = page_sizes.get(str(page_num))
    if size is not None:
        return size.width, size.height
    return 612.0, 792.0


@router.get(
    "/papers/{paper_id}/page-words",
    response_model=PageWordsResponse,
)
def get_paper_page_words(
    paper_id: str,
    request: Request,
    page: int = Query(default=1, ge=1),
) -> PageWordsResponse:
    db = _get_db(request)
    record = db.get_paper_record(paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")

    page_count = int(record["page_count"] or 0)
    if page_count > 0 and page > page_count:
        raise HTTPException(status_code=400, detail=f"Page {page} out of range (1..{page_count}).")

    cached = db.get_page_alignment(paper_id, page)
    if cached is not None:
        cached_words, cached_model = cached
        page_w, page_h = _resolve_page_dimensions(db, paper_id, str(record["file_path"]), page)
        pdf_path = Path(str(record["file_path"]))
        if pdf_path.is_file():
            try:
                cached_words = supplement_cached_apostrophe_words(
                    pdf_path,
                    page,
                    cached_words,
                    db.list_glossary(),
                    db.get_word_cache(),
                )
            except Exception as exc:
                logger.warning(
                    "Apostrophe cache backfill skipped for paper %s page %d: %s",
                    paper_id,
                    page,
                    exc,
                )
        return PageWordsResponse(
            paper_id=paper_id,
            page_num=page,
            page_width=page_w,
            page_height=page_h,
            words=cached_words,
            missing_words=[],
            alignment_mode="ai_cached",
            alignment_model=cached_model or None,
        )

    pdf_path = Path(str(record["file_path"]))
    if not pdf_path.is_file():
        raise HTTPException(status_code=404, detail="本地 PDF 源文件不存在。")

    glossary = db.list_glossary()
    word_cache = db.get_word_cache()
    try:
        page_w, page_h, words, missing_words = extract_page_words(
            pdf_path,
            page,
            glossary,
            word_cache,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"提取 PDF 词坐标失败：{exc}") from exc

    return PageWordsResponse(
        paper_id=paper_id,
        page_num=page,
        page_width=page_w,
        page_height=page_h,
        words=words,
        missing_words=missing_words,
        alignment_mode="offline",
        alignment_model=None,
    )


@router.post(
    "/papers/{paper_id}/align-page-words",
    response_model=PageWordsResponse,
)
async def post_align_paper_page_words(
    paper_id: str,
    request: Request,
    body: AlignPageWordsRequest | None = None,
) -> PageWordsResponse:
    db = _get_db(request)
    settings = _get_settings(request)
    record = db.get_paper_record(paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")

    req = body or AlignPageWordsRequest()
    page_num = req.page_num
    page_count = int(record["page_count"] or 0)
    if page_count > 0 and page_num > page_count:
        raise HTTPException(
            status_code=400,
            detail=f"Page {page_num} out of range (1..{page_count}).",
        )

    if not req.force_refresh:
        cached = db.get_page_alignment(paper_id, page_num)
        if cached is not None:
            cached_words, cached_model = cached
            page_w, page_h = _resolve_page_dimensions(
                db, paper_id, str(record["file_path"]), page_num
            )
            pdf_path = Path(str(record["file_path"]))
            if pdf_path.is_file():
                try:
                    cached_words = supplement_cached_apostrophe_words(
                        pdf_path,
                        page_num,
                        cached_words,
                        db.list_glossary(),
                        db.get_word_cache(),
                    )
                except Exception as exc:
                    logger.warning(
                        "Apostrophe cache backfill skipped for paper %s page %d: %s",
                        paper_id,
                        page_num,
                        exc,
                    )
            return PageWordsResponse(
                paper_id=paper_id,
                page_num=page_num,
                page_width=page_w,
                page_height=page_h,
                words=cached_words,
                missing_words=[],
                alignment_mode="ai_cached",
                alignment_model=cached_model or None,
            )

    pdf_path = Path(str(record["file_path"]))
    if not pdf_path.is_file():
        raise HTTPException(status_code=404, detail="本地 PDF 源文件不存在。")

    api_cfg = _resolve_api_config(
        settings,
        use_server_default=req.use_server_default,
        base_url=req.base_url,
        api_key=req.api_key,
        model=req.model,
    )

    try:
        page_w, page_h, raw_tokens = extract_raw_page_tokens(pdf_path, page_num)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"提取 PDF 词坐标失败：{exc}") from exc

    glossary = db.list_glossary()
    if raw_tokens:
        try:
            raw_spans = await align_page_words_via_api(
                raw_tokens,
                str(record["title"]),
                glossary,
                api_cfg,
            )
        except Exception as exc:
            raise HTTPException(
                status_code=502,
                detail=f"AI 整页语境对齐失败：{exc}",
            ) from exc
        word_cache = db.get_word_cache()
        aligned_words = build_aligned_word_items(
            page_num,
            raw_tokens,
            raw_spans,
            glossary,
            word_cache=word_cache,
        )
        missing_body = find_uncovered_body_words(
            raw_tokens,
            aligned_words,
            word_cache=word_cache,
            raw_spans=raw_spans,
        )
        if missing_body:
            try:
                fetched = await enrich_words_via_api(
                    missing_body[:60],
                    str(record["title"]),
                    api_cfg,
                )
            except Exception as exc:
                err_msg = str(exc)
                if api_cfg.api_key and api_cfg.api_key in err_msg:
                    err_msg = err_msg.replace(api_cfg.api_key, "***")
                logger.warning(
                    "Body word backfill failed for paper %s page %d: %s",
                    paper_id,
                    page_num,
                    err_msg[:200],
                )
                fetched = {}
            if fetched:
                db.upsert_word_cache(fetched, source="api")
                if any(v.strip() for v in fetched.values()):
                    word_cache = db.get_word_cache()
                    aligned_words = build_aligned_word_items(
                        page_num,
                        raw_tokens,
                        raw_spans,
                        glossary,
                        word_cache=word_cache,
                    )
    else:
        aligned_words = []

    db.save_page_alignment(paper_id, page_num, aligned_words, api_cfg.model)
    return PageWordsResponse(
        paper_id=paper_id,
        page_num=page_num,
        page_width=page_w,
        page_height=page_h,
        words=aligned_words,
        missing_words=[],
        alignment_mode="ai_cached",
        alignment_model=api_cfg.model,
    )


@router.post(
    "/papers/{paper_id}/enrich-words",
    response_model=EnrichWordsResponse,
)
async def post_enrich_paper_words(
    paper_id: str,
    body: EnrichWordsRequest,
    request: Request,
) -> EnrichWordsResponse:
    db = _get_db(request)
    settings = _get_settings(request)
    record = db.get_paper_record(paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")

    cleaned = list(
        dict.fromkeys(
            normalize_apostrophes(w).strip().lower() for w in body.words if w.strip()
        )
    )[:80]
    if not cleaned:
        return EnrichWordsResponse(resolved={}, newly_cached=0)

    cached = db.get_word_cache(cleaned)
    resolved: dict[str, str] = {}
    uncached: list[str] = []
    for word in cleaned:
        if word in cached:
            zh, src = cached[word]
            if zh and src != "skip":
                resolved[word] = zh
        else:
            uncached.append(word)

    newly_cached = 0
    if uncached:
        api_cfg = _resolve_api_config(
            settings,
            use_server_default=body.use_server_default,
            base_url=body.base_url,
            api_key=body.api_key,
            model=body.model,
        )
        try:
            fetched = await enrich_words_via_api(
                uncached,
                str(record["title"]),
                api_cfg,
            )
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"生词补全请求失败：{exc}") from exc

        newly_cached = db.upsert_word_cache(fetched, source="api")
        for key, zh in fetched.items():
            if zh:
                resolved[key] = zh

    return EnrichWordsResponse(resolved=resolved, newly_cached=newly_cached)


# ----------------------------------------------------------------------
# Universal External-AI Translation Relay (Export / Import / Watch / Sample / API)
# ----------------------------------------------------------------------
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


# ----------------------------------------------------------------------
# Sentence Updates, Mode 2 Reveal Persistence & Mode 3 Word Glossing
# ----------------------------------------------------------------------
@router.patch(
    "/papers/{paper_id}/sentences/{seq_id}",
    response_model=SentenceSingleResponse,
)
def patch_sentence(
    paper_id: str,
    seq_id: str,
    body: SentencePatchRequest,
    request: Request,
) -> SentenceSingleResponse:
    db = _get_db(request)
    updated = db.patch_sentence(
        paper_id,
        seq_id.upper(),
        translated_text=body.translated_text,
        update_translated_text="translated_text" in body.model_fields_set,
        is_revealed=body.is_revealed,
    )
    if updated is None:
        raise HTTPException(status_code=404, detail="未找到指定论文或句子。")
    return SentenceSingleResponse(sentence=updated)


@router.post(
    "/papers/{paper_id}/reveal-batch",
    response_model=RevealBatchResponse,
)
def post_reveal_batch(
    paper_id: str,
    body: RevealBatchRequest,
    request: Request,
) -> RevealBatchResponse:
    db = _get_db(request)
    if db.get_paper_record(paper_id) is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    normalized_ids = [sid.upper() for sid in body.seq_ids if sid.strip()]
    updated_count = db.reveal_batch(paper_id, normalized_ids, body.is_revealed)
    return RevealBatchResponse(updated_count=updated_count)


@router.post(
    "/papers/{paper_id}/sentences/{seq_id}/gloss",
    response_model=GlossResponse,
)
async def post_sentence_gloss(
    paper_id: str,
    seq_id: str,
    request: Request,
    body: GlossRequest | None = None,
) -> GlossResponse:
    db = _get_db(request)
    settings = _get_settings(request)
    seq_upper = seq_id.upper()
    sentence = db.get_sentence(paper_id, seq_upper)
    if sentence is None:
        raise HTTPException(status_code=404, detail="未找到指定论文或句子。")

    req = body or GlossRequest()
    target_text = (req.text or "").strip() or sentence.source_text
    is_full_sentence = target_text.strip() == sentence.source_text.strip()

    effective_api: ApiConfig | None = req.api_config
    if effective_api is None and req.use_server_default_api:
        effective_api = _resolve_api_config(
            settings,
            use_server_default=True,
            base_url=None,
            api_key=None,
            model=req.model,
        )

    if is_full_sentence and not req.force_refresh and sentence.word_glosses:
        needs_heal = any(
            _is_enrichable_missing_token(tok) for tok in sentence.word_glosses
        ) or _has_broken_apostrophe_split(sentence.word_glosses)
        if not needs_heal:
            if effective_api is None:
                return GlossResponse(seq_id=seq_upper, tokens=sentence.word_glosses)
            if any(tok.source == "api" for tok in sentence.word_glosses):
                return GlossResponse(seq_id=seq_upper, tokens=sentence.word_glosses)

    glossary = db.list_glossary()
    word_cache = db.get_word_cache()

    if effective_api is not None:
        try:
            tokens = await gloss_sentence_via_api(target_text, glossary, effective_api)
        except Exception as exc:
            raise HTTPException(
                status_code=502, detail=f"大模型词注调用失败：{exc}"
            ) from exc

        glossary_single = {
            normalize_apostrophes(t.en).strip().lower(): t.zh.strip()
            for t in glossary
            if t.en.strip() and t.zh.strip() and " " not in t.en.strip()
        }
        known_words = (
            set(OFFLINE_LEXICON.keys()) | set(glossary_single.keys()) | set(word_cache.keys())
        )
        cache_to_persist: dict[str, str] = {}
        for idx, tok in enumerate(tokens):
            if tok.is_punctuation:
                continue
            norm_w = normalize_apostrophes(tok.word).strip().lower()
            if not tok.zh.strip():
                if norm_w in ABBR_GLOSS:
                    tokens[idx] = tok.model_copy(
                        update={"zh": ABBR_GLOSS[norm_w], "source": "dict"}
                    )
                else:
                    fb_lemma, fb_zh, fb_src = _lookup_single_word(
                        tok.word, glossary_single, known_words, word_cache=word_cache
                    )
                    if fb_zh:
                        tokens[idx] = tok.model_copy(
                            update={
                                "lemma": fb_lemma,
                                "zh": fb_zh,
                                "source": _normalize_gloss_source(fb_src),
                            }
                        )
            elif (
                tok.source == "api"
                and " " not in norm_w
                and len(norm_w) >= 2
                and _ENRICHABLE_GLOSS_WORD_RE.fullmatch(norm_w)
            ):
                cache_to_persist[norm_w] = tok.zh.strip()

        if cache_to_persist:
            db.upsert_word_cache(cache_to_persist, source="api")

        if is_full_sentence and not req.force_refresh and sentence.word_glosses:
            tokens = _preserve_manual_and_api_glosses(
                tokens, sentence.word_glosses, preserve_api=False
            )
    else:
        tokens = gloss_sentence_offline(target_text, glossary, word_cache=word_cache)
        if is_full_sentence and not req.force_refresh and sentence.word_glosses:
            tokens = _preserve_manual_and_api_glosses(tokens, sentence.word_glosses)

        # On-demand server-hosted LLM gap-fill for any still-missing English content words.
        normalized_cache_lookup = {
            normalize_apostrophes(k).strip().lower(): v for k, v in word_cache.items()
        }
        missing_words: list[str] = []
        seen_missing: set[str] = set()
        for tok in tokens:
            if not _is_enrichable_missing_token(tok):
                continue
            key = normalize_apostrophes(tok.word).strip().lower()
            if key in seen_missing:
                continue
            cached_entry = normalized_cache_lookup.get(key)
            if cached_entry is not None and cached_entry[1] == "skip":
                continue
            seen_missing.add(key)
            missing_words.append(key)

        if missing_words and req.allow_gap_fill:
            server_cfg = load_server_llm_config(settings.env_file)
            if server_cfg.configured and server_cfg.api_key:
                gap_api_cfg = ApiConfig(
                    base_url=server_cfg.base_url,
                    api_key=server_cfg.api_key,
                    model=(req.model or server_cfg.default_model).strip(),
                )
                paper_record = db.get_paper_record(paper_id)
                paper_title = str(paper_record["title"]) if paper_record else ""
                try:
                    fetched = await enrich_words_via_api(
                        missing_words[:40],
                        paper_title,
                        gap_api_cfg,
                    )
                except Exception as exc:
                    err_msg = str(exc)
                    if server_cfg.api_key and server_cfg.api_key in err_msg:
                        err_msg = err_msg.replace(server_cfg.api_key, "***")
                    logger.warning(
                        "On-demand gloss gap-fill failed for %s/%s; keeping offline gloss: %s",
                        paper_id,
                        seq_upper,
                        err_msg[:200],
                    )
                    fetched = {}

                if fetched:
                    db.upsert_word_cache(fetched, source="api")
                    for idx, tok in enumerate(tokens):
                        if not _is_enrichable_missing_token(tok):
                            continue
                        key = normalize_apostrophes(tok.word).strip().lower()
                        resolved_zh = fetched.get(key, "").strip()
                        if resolved_zh:
                            tokens[idx] = tok.model_copy(
                                update={"zh": resolved_zh, "source": "api"}
                            )

    if is_full_sentence:
        db.save_word_glosses(paper_id, seq_upper, tokens)

    return GlossResponse(seq_id=seq_upper, tokens=tokens)


@router.put(
    "/papers/{paper_id}/sentences/{seq_id}/gloss",
    response_model=GlossResponse,
)
def put_sentence_gloss(
    paper_id: str,
    seq_id: str,
    body: GlossUpdateRequest,
    request: Request,
) -> GlossResponse:
    db = _get_db(request)
    seq_upper = seq_id.upper()
    saved = db.save_word_glosses(paper_id, seq_upper, body.tokens)
    if not saved:
        raise HTTPException(status_code=404, detail="未找到指定论文或句子。")
    return GlossResponse(seq_id=seq_upper, tokens=body.tokens)


# ----------------------------------------------------------------------
# Notes, Offline iPad HTML Export & Zotero Note Push
# ----------------------------------------------------------------------
@router.get("/papers/{paper_id}/note", response_model=NoteSingleResponse)
def read_note(paper_id: str, request: Request) -> NoteSingleResponse:
    note = _get_db(request).get_note(paper_id)
    if not note:
        raise HTTPException(404, "论文不存在。")
    return NoteSingleResponse(note=note)


@router.post("/papers/{paper_id}/note/append", response_model=NoteSingleResponse)
def append_note(paper_id: str, body: AppendNoteRequest, request: Request) -> NoteSingleResponse:
    if not body.entry_md.strip():
        raise HTTPException(400, "速记内容不能为空。")
    note = _get_db(request).upsert_note(paper_id, body.entry_md, append_id=body.operation_id)
    if not note:
        raise HTTPException(404, "论文不存在。")
    return NoteSingleResponse(note=note)


@router.put("/papers/{paper_id}/note", response_model=NoteSingleResponse)
def put_paper_note(
    paper_id: str,
    body: NoteUpdateRequest,
    request: Request,
) -> NoteSingleResponse:
    db = _get_db(request)
    try:
        note = db.upsert_note(paper_id, body.content_md, expected_updated_at=body.expected_updated_at)
    except NoteConflict as exc:
        raise HTTPException(409, "其他窗口已更新这篇笔记，请核对两个版本。") from exc
    if note is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    return NoteSingleResponse(note=note)


def _build_paper_digest_excerpt(sentences: list[SentenceItem], *, max_chars: int = 4500) -> str:
    """Collect first ~45 + last ~15 sentences into a compact ~4500-char paper context."""
    if not sentences:
        return ""
    if len(sentences) <= 60:
        head_sents = sentences
        tail_sents: list[SentenceItem] = []
    else:
        head_sents = sentences[:45]
        tail_sents = sentences[-15:]

    def _fmt(s: SentenceItem) -> str:
        return f"[P.{s.page_num}] {s.source_text.strip()}"

    head_budget = max_chars if not tail_sents else int(max_chars * 0.72)
    tail_budget = max_chars - head_budget

    head_lines: list[str] = []
    used = 0
    for s in head_sents:
        line = _fmt(s)
        if used + len(line) + 1 > head_budget and head_lines:
            break
        head_lines.append(line)
        used += len(line) + 1

    tail_lines: list[str] = []
    used_tail = 0
    for s in tail_sents:
        line = _fmt(s)
        if used_tail + len(line) + 1 > tail_budget and tail_lines:
            break
        tail_lines.append(line)
        used_tail += len(line) + 1

    if tail_lines:
        return "\n".join(head_lines) + "\n...\n" + "\n".join(tail_lines)
    return "\n".join(head_lines)


@router.post(
    "/papers/{paper_id}/ai-note-summary",
    response_model=AiNoteSummaryResponse,
)
async def post_ai_note_summary(
    paper_id: str,
    body: AiNoteSummaryRequest,
    request: Request,
) -> AiNoteSummaryResponse:
    db = _get_db(request)
    settings = _get_settings(request)
    record = db.get_paper_record(paper_id)
    if record is None:
        raise HTTPException(status_code=404, detail="论文不存在。")

    if body.scope == "excerpt":
        source_text = (body.text or "").strip()
        if not source_text:
            raise HTTPException(
                status_code=400,
                detail="提炼段落摘录时请提供非空文本内容。",
            )
    else:
        source_text = (body.text or "").strip()
        if not source_text:
            sentences = db.list_sentences(paper_id)
            source_text = _build_paper_digest_excerpt(sentences, max_chars=4500)
        if not source_text:
            source_text = str(record["title"])

    api_cfg = _resolve_api_config(
        settings,
        use_server_default=body.use_server_default,
        base_url=body.base_url,
        api_key=body.api_key,
        model=body.model,
    )

    try:
        markdown, bullets = await summarize_note_via_api(
            str(record["title"]),
            body.scope,
            source_text,
            body.translated_text,
            body.page_num,
            api_cfg,
        )
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"AI 笔记提炼失败：{exc}",
        ) from exc

    return AiNoteSummaryResponse(
        markdown=markdown,
        bullets=bullets,
        model=api_cfg.model,
    )


@router.get("/papers/{paper_id}/export-offline-html")
def export_offline_html(paper_id: str, request: Request) -> Response:
    db = _get_db(request)
    settings = _get_settings(request)

    paper = db.get_paper_summary(paper_id)
    if paper is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    blocks = db.list_blocks(paper_id)
    sentences = db.list_sentences(paper_id)
    note = db.get_note(paper_id)
    if note is None:
        raise HTTPException(status_code=404, detail="论文笔记不存在。")
    glossary = db.list_glossary()

    html_doc = build_offline_reader_html(
        paper=paper,
        blocks=blocks,
        sentences=sentences,
        note=note,
        glossary=glossary,
        figures_dir=settings.figures_dir,
    )
    ascii_slug = slugify_title(paper.title or Path(paper.filename).stem, max_len=48)
    utf8_name = f"{paper.title[:48].strip() or ascii_slug}_paperlens_offline.html"
    fallback_name = f"{ascii_slug}_paperlens_offline.html"
    disposition = (
        f'attachment; filename="{fallback_name}"; '
        f"filename*=UTF-8''{quote(utf8_name)}"
    )
    return Response(
        content=html_doc,
        media_type="text/html; charset=utf-8",
        headers={"Content-Disposition": disposition},
    )


@router.post(
    "/papers/{paper_id}/sync-note-zotero",
    response_model=ZoteroNoteSyncResponse,
)
async def post_sync_note_zotero(
    paper_id: str,
    body: ZoteroNoteSyncRequest,
    request: Request,
) -> ZoteroNoteSyncResponse:
    db = _get_db(request)
    paper = db.get_paper_summary(paper_id)
    if paper is None:
        raise HTTPException(status_code=404, detail="论文不存在。")
    note = db.get_note(paper_id)
    if note is None or not note.content_md.strip():
        raise HTTPException(status_code=400, detail="当前论文笔记为空，请先填写笔记后再同步。")

    note_html = (
        f"<h3>PaperLens 笔记 · {html.escape(paper.title)}</h3>\n"
        f"{markdown_to_html(note.content_md)}"
    )
    try:
        zotero_note_key = await push_child_note(
            user_id=body.user_id,
            api_key=body.api_key,
            parent_item_key=body.parent_item_key,
            note_html=note_html,
        )
    except ZoteroSyncError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    return ZoteroNoteSyncResponse(ok=True, zotero_note_key=zotero_note_key)
