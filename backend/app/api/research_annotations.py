"""OCR recognition, page supplements, highlights, and ink stroke annotation routes."""
from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, HTTPException, Query, Request

from app.api.research_deps import NOT_FOUND, _model, _paper
from app.api.routes import _get_db, _get_settings
from app.research_models import (
    HighlightCreate,
    HighlightItem,
    HighlightPatch,
    InkBulkDeleteResponse,
    InkLayer,
    InkStrokeBatchCreate,
    InkStrokeBulkDelete,
    InkStrokeItem,
    RecognitionResult,
    RecognizeRequest,
    SaveSupplement,
    Supplement,
)
from app.schemas import OkResponse
from app.services.reading_assistant import ResearchModelError
from app.services.visual import recognize, windows_languages
from app.storage import research

router = APIRouter()


@router.get("/recognition/languages")
def languages() -> list[str]:
    return windows_languages()


@router.post("/papers/{paper_id}/recognize")
async def recognize_page(request: Request, paper_id: str, body: RecognizeRequest) -> RecognitionResult:
    db = _get_db(request)
    record = db.get_paper_record(paper_id)
    if not record or not Path(record["file_path"]).is_file():
        raise HTTPException(404, "未找到这篇论文的 PDF 副本。")
    if body.page_num > record["page_count"]:
        raise HTTPException(400, "页码超出论文范围。")
    model = _model(request, body) if body.method == "vision" else None
    try:
        return await recognize(Path(record["file_path"]), _get_settings(request).tmp_dir, body, model)
    except ResearchModelError as exc:
        raise HTTPException(502, str(exc)) from exc
    except (LookupError, ValueError) as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("/papers/{paper_id}/supplements")
def supplements(request: Request, paper_id: str) -> list[Supplement]:
    db = _get_db(request)
    _paper(db, paper_id)
    return research.list_supplements(db, paper_id)


@router.post("/papers/{paper_id}/supplements")
def add_supplement(request: Request, paper_id: str, body: SaveSupplement) -> Supplement:
    try:
        return research.save_supplement(_get_db(request), paper_id, body)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(404, NOT_FOUND) from exc


@router.delete("/papers/{paper_id}/supplements/{block_id}")
def delete_supplement(request: Request, paper_id: str, block_id: str) -> OkResponse:
    if not research.remove_supplement(_get_db(request), paper_id, block_id):
        raise HTTPException(404, "未找到对应的补充内容。")
    return OkResponse()


@router.get("/papers/{paper_id}/highlights")
def get_highlights(request: Request, paper_id: str) -> list[HighlightItem]:
    db = _get_db(request)
    _paper(db, paper_id)
    return research.list_highlights(db, paper_id)


@router.post("/papers/{paper_id}/highlights")
def add_highlight(request: Request, paper_id: str, body: HighlightCreate) -> HighlightItem:
    try:
        return research.create_highlight(_get_db(request), paper_id, body)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(404, NOT_FOUND) from exc


@router.patch("/papers/{paper_id}/highlights/{highlight_id}")
def update_highlight(
    request: Request, paper_id: str, highlight_id: str, body: HighlightPatch
) -> HighlightItem:
    updated = research.patch_highlight(_get_db(request), paper_id, highlight_id, body)
    if updated is None:
        raise HTTPException(404, "未找到对应的高亮标注。")
    return updated


@router.delete("/papers/{paper_id}/highlights/{highlight_id}")
def remove_highlight(request: Request, paper_id: str, highlight_id: str) -> OkResponse:
    if not research.delete_highlight(_get_db(request), paper_id, highlight_id):
        raise HTTPException(404, "未找到对应的高亮标注。")
    return OkResponse()


@router.get("/papers/{paper_id}/ink")
def get_ink_strokes(
    request: Request,
    paper_id: str,
    layer: InkLayer | None = Query(default=None),
    page_num: int | None = Query(default=None, ge=1),
) -> list[InkStrokeItem]:
    db = _get_db(request)
    _paper(db, paper_id)
    return research.list_ink_strokes(db, paper_id, layer=layer, page_num=page_num)


@router.post("/papers/{paper_id}/ink")
def add_ink_strokes(
    request: Request, paper_id: str, body: InkStrokeBatchCreate
) -> list[InkStrokeItem]:
    try:
        return research.create_ink_strokes(_get_db(request), paper_id, body.strokes)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(404, NOT_FOUND) from exc
    except research.InkStrokeConflict as exc:
        raise HTTPException(409, str(exc)) from exc


@router.post("/papers/{paper_id}/ink/bulk-delete")
def bulk_remove_ink_strokes(
    request: Request, paper_id: str, body: InkStrokeBulkDelete
) -> InkBulkDeleteResponse:
    try:
        deleted = research.bulk_delete_ink_strokes(_get_db(request), paper_id, body)
    except LookupError as exc:
        raise HTTPException(404, NOT_FOUND) from exc
    return InkBulkDeleteResponse(deleted=deleted)


@router.delete("/papers/{paper_id}/ink/{stroke_id}")
def remove_ink_stroke(request: Request, paper_id: str, stroke_id: str) -> OkResponse:
    if not research.delete_ink_stroke(_get_db(request), paper_id, stroke_id):
        raise HTTPException(404, "未找到对应的墨迹笔画。")
    return OkResponse()
