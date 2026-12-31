"""Health, network LAN info, LLM status/test, glossary & Zotero routes."""

from __future__ import annotations

from pathlib import Path
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Request

from app import __version__
from app.config import load_server_llm_config
from app.schemas import (
    GlossaryListResponse,
    GlossaryUpdateRequest,
    GlossaryUpdateResponse,
    HealthResponse,
    LanInfoResponse,
    LlmTestRequest,
    LlmTestResponse,
    ServerLlmStatusResponse,
    ZoteroImportFailure,
    ZoteroImportRequest,
    ZoteroImportResponse,
    ZoteroPdfPreview,
    ZoteroStatusResponse,
)
from app.services.ingest import PdfIngestError, ingest_pdf
from app.translator.api_client import ping_llm_api
from app.utils.network import detect_lan_ipv4_addresses
from app.utils.lan_access import on_host
from app.zotero.importer import scan_zotero_library
from app.api.deps import _get_db, _get_hash_cache, _get_settings, _resolve_api_config


router = APIRouter()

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
