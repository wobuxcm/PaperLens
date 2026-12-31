"""Paper CRUD, upload, reading state, outline, references & translated PDF mount routes."""

from __future__ import annotations

import shutil
import uuid
from pathlib import Path

from fastapi import APIRouter, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import Response

from app.parser.noise import classify_paper_noise
from app.parser.pdf_parser import extract_page_sentence_rects
from app.parser.references import (
    extract_paper_outline,
    extract_paper_references,
    reference_lines,
    render_page_crop_png,
)
from app.parser.sample_paper import SAMPLE_FILENAME, ensure_sample_pdf
from app.schemas import (
    MountTranslatedPdfResponse,
    OkResponse,
    OpenLocalPathRequest,
    OpenLocalPathResponse,
    PageSentenceRectsResponse,
    PaperDetailResponse,
    PaperListResponse,
    PaperOutlineResponse,
    PaperReferencesResponse,
    PaperSingleResponse,
    PdfReferenceLine,
    ReadingStateItem,
    ReadingStateUpdateRequest,
    SentenceRectItem,
    UnmountTranslatedPdfResponse,
)
from app.services.ingest import (
    PdfIngestError,
    ensure_page_sizes,
    ingest_pdf,
    is_pdf_file,
    sanitize_pdf_filename,
)
from app.storage.db import pdf_url_for
from app.zotero.importer import lookup_storage_pdf
from app.api.deps import _get_db, _get_settings, _safe_unlink_under


router = APIRouter()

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
