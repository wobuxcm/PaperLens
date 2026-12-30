"""Reader research tools. All persistent state belongs to the PaperLens library."""
from __future__ import annotations

from pathlib import Path
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import PlainTextResponse
from starlette.concurrency import run_in_threadpool

from app.api.routes import _get_db, _get_settings, _resolve_api_config
from app.config import load_server_llm_config
from app.parser.references import (
    extract_paper_outline, extract_paper_references, render_page_crop_png,
)
from app.research_models import (
    Answer, AskHistoryItem, AskRequest, CompareRequest, CompareResponse,
    GlobalSearchResponse, GlobalSearchScope,
    HighlightCreate, HighlightItem, HighlightPatch,
    InkBulkDeleteResponse, InkLayer, InkStrokeBatchCreate,
    InkStrokeBulkDelete, InkStrokeItem,
    LibraryFields, ModelOptions, PaperArchiveExportResponse,
    PaperDigestRequest, PaperDigestResponse, PaperSymbolsResponse,
    RecognitionResult, RecognizeRequest, SaveSupplement,
    SeminarBriefRequest, SeminarBriefResponse,
    SpeechTranscribeRequest, SpeechTranscribeResponse,
    Supplement, VocabularyEdit,
    VocabularyItem, VocabularyLog,
)
from app.schemas import ApiConfig, OkResponse, PageSize, PaperSummary
from app.services.archive_export import build_paper_archive_markdown
from app.services.digest import build_paper_digest
from app.services.ingest import ensure_page_sizes
from app.services.reading_assistant import (
    ResearchModelError, answer_question, compare_papers, generate_seminar_brief,
)
from app.services.speech import transcribe_audio
from app.services.symbols import extract_paper_symbols
from app.services.visual import recognize, windows_languages
from app.storage import research
from app.storage.db import Database
from app.translator.exchange import slugify_title

router = APIRouter(prefix="/api")
NOT_FOUND = "论文不存在。"


def _paper(db: Database, paper_id: str) -> PaperSummary:
    paper = db.get_paper_summary(paper_id)
    if not paper:
        raise HTTPException(404, NOT_FOUND)
    return paper


def _model(request: Request, data: ModelOptions) -> ApiConfig:
    return _resolve_api_config(_get_settings(request), use_server_default=data.use_server_default,
                               api_key=data.api_key, base_url=data.base_url, model=data.model)


@router.put("/papers/{paper_id}/library")
def library(request: Request, paper_id: str, body: LibraryFields) -> PaperSummary:
    db = _get_db(request)
    if not research.update_library(db, paper_id, body):
        raise HTTPException(404, NOT_FOUND)
    return _paper(db, paper_id)


@router.get("/search")
def search(
    request: Request,
    q: str = Query(default="", max_length=200),
    scope: GlobalSearchScope = Query(default="all"),
    limit: int = Query(default=80, ge=1, le=200),
) -> GlobalSearchResponse:
    return research.search_library(_get_db(request), q, scope=scope, limit=limit)


@router.get("/vocabulary")
def words(request: Request) -> list[VocabularyItem]:
    return research.vocabulary(_get_db(request))


@router.get("/vocabulary/mastered")
def mastered(request: Request) -> list[str]:
    return research.mastered_terms(_get_db(request))


@router.post("/papers/{paper_id}/vocabulary")
def log_words(request: Request, paper_id: str, body: VocabularyLog) -> dict[str, int]:
    try:
        return {"accepted": research.record_words(_get_db(request), paper_id, body.hits)}
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(404, NOT_FOUND) from exc


@router.patch("/vocabulary")
def edit_word(request: Request, body: VocabularyEdit) -> OkResponse:
    if not research.edit_vocabulary(_get_db(request), body):
        raise HTTPException(404, "未找到生词。")
    return OkResponse()


@router.post("/papers/{paper_id}/ask")
async def ask(request: Request, paper_id: str, body: AskRequest) -> Answer:
    db = _get_db(request)
    paper = await run_in_threadpool(_paper, db, paper_id)
    model = _model(request, body) if body.use_ai else None
    sentences = await run_in_threadpool(db.body_sentences, paper_id)
    try:
        image = None
        if body.image_data_url is None and body.image_bbox is not None and model is not None:
            record = db.get_paper_record(paper_id)
            if not record or not Path(record["file_path"]).is_file() or body.page_num > paper.page_count:
                raise HTTPException(404, "无法读取选段所在的原页。")
            image = await run_in_threadpool(render_page_crop_png, Path(record["file_path"]),
                                            body.page_num, *body.image_bbox, dpi=200)
        result = await answer_question(paper, sentences, body, model, image=image)
        if body.save_history:
            bbox = body.anchor_bbox if body.anchor_bbox is not None else body.image_bbox
            result.history_item = await run_in_threadpool(
                research.save_ask_history,
                db,
                paper_id=paper_id,
                page_num=body.page_num,
                mode=body.mode,
                question=body.question,
                excerpt=body.excerpt,
                seq_id=body.seq_id,
                bbox=bbox,
                image_data_url=body.image_data_url,
                answer=result.answer,
                sources=result.sources,
                model=result.model,
            )
        return result
    except ResearchModelError as exc:
        raise HTTPException(502, str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(404, NOT_FOUND) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.get("/papers/{paper_id}/ask-history")
def get_ask_history(request: Request, paper_id: str) -> list[AskHistoryItem]:
    db = _get_db(request)
    _paper(db, paper_id)
    return research.list_ask_history(db, paper_id)


@router.delete("/papers/{paper_id}/ask-history/{entry_id}")
def remove_ask_history_item(
    request: Request, paper_id: str, entry_id: str
) -> OkResponse:
    db = _get_db(request)
    _paper(db, paper_id)
    if not research.delete_ask_history_item(db, paper_id, entry_id):
        raise HTTPException(404, "未找到对应的问答历史记录。")
    return OkResponse()


@router.delete("/papers/{paper_id}/ask-history")
def clear_ask_history(request: Request, paper_id: str) -> OkResponse:
    db = _get_db(request)
    _paper(db, paper_id)
    research.clear_ask_history(db, paper_id)
    return OkResponse()


@router.post("/compare")
async def compare(request: Request, body: CompareRequest) -> CompareResponse:
    db = _get_db(request)
    model = _model(request, body) if body.use_ai else None
    inputs = await run_in_threadpool(lambda: [(_paper(db, pid), db.body_sentences(pid)) for pid in body.paper_ids])
    try:
        return await compare_papers(inputs, model)
    except ResearchModelError as exc:
        raise HTTPException(502, str(exc)) from exc


@router.post("/speech/transcribe", response_model=SpeechTranscribeResponse)
async def speech_transcribe(
    request: Request, body: SpeechTranscribeRequest
) -> SpeechTranscribeResponse:
    settings = _get_settings(request)
    default_asr_model = load_server_llm_config(settings.env_file).asr_model
    config = _model(
        request,
        body if body.model else body.model_copy(update={"model": default_asr_model}),
    )
    try:
        return await transcribe_audio(
            config, body, default_asr_model=default_asr_model
        )
    except ResearchModelError as exc:
        raise HTTPException(502, str(exc)) from exc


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


@router.get("/papers/{paper_id}/symbols", response_model=PaperSymbolsResponse)
def get_paper_symbols(request: Request, paper_id: str) -> PaperSymbolsResponse:
    db = _get_db(request)
    _paper(db, paper_id)
    return extract_paper_symbols(paper_id, db.body_sentences(paper_id), db.list_glossary())


@router.post("/papers/{paper_id}/seminar-brief")
async def seminar_brief(
    request: Request, paper_id: str, body: SeminarBriefRequest
) -> SeminarBriefResponse:
    db = _get_db(request)
    paper = await run_in_threadpool(_paper, db, paper_id)
    model = _model(request, body) if body.use_ai else None

    def _load_context():
        sentences = db.list_sentences(paper_id)
        note = db.get_note(paper_id)
        note_md = note.content_md if note else ""
        highlights = research.list_highlights(db, paper_id) if body.include_highlights else []
        record = db.get_paper_record(paper_id)
        references = None
        if record is not None:
            file_path_str = str(record["file_path"])
            pdf_path = Path(file_path_str)
            blocks = db.list_blocks(paper_id)
            page_sizes = ensure_page_sizes(db, paper_id, file_path_str)
            references = extract_paper_references(
                paper_id,
                pdf_path if pdf_path.is_file() else None,
                blocks,
                sentences,
                page_sizes,
            )
        return sentences, note_md, highlights, references

    sentences, note_md, highlights, references = await run_in_threadpool(_load_context)
    try:
        return await generate_seminar_brief(
            paper, sentences, note_md, highlights, references, body, model
        )
    except ResearchModelError as exc:
        raise HTTPException(502, str(exc)) from exc


def _load_paper_analysis_context(db: Database, paper: PaperSummary):
    """Load local zero-token structures shared by digest generation and archive export."""
    paper_id = paper.id
    blocks = db.list_blocks(paper_id)
    all_sentences = db.list_sentences(paper_id)
    body_sentences = db.body_sentences(paper_id)
    glossary = db.list_glossary()
    record = db.get_paper_record(paper_id)
    pdf_path: Path | None = None
    page_sizes: dict[str, PageSize] = {}
    if record is not None:
        file_path_str = str(record["file_path"])
        candidate = Path(file_path_str)
        if candidate.is_file():
            pdf_path = candidate
        page_sizes = ensure_page_sizes(db, paper_id, file_path_str)
    references = extract_paper_references(paper_id, pdf_path, blocks, all_sentences, page_sizes)
    symbols = extract_paper_symbols(paper_id, body_sentences, glossary)
    stats = {
        "pages": paper.page_count,
        "figures": len(references.figures),
        "equations": len(references.equations),
        "symbols": len(symbols.items),
        "sentences": len(body_sentences),
        "translated": sum(1 for s in body_sentences if s.translated_text and s.translated_text.strip()),
    }
    return pdf_path, blocks, all_sentences, body_sentences, page_sizes, references, symbols, stats


@router.get("/papers/{paper_id}/digest", response_model=PaperDigestResponse)
async def get_digest(request: Request, paper_id: str) -> PaperDigestResponse:
    db = _get_db(request)
    paper = await run_in_threadpool(_paper, db, paper_id)
    cached = await run_in_threadpool(research.get_paper_digest, db, paper_id)
    if cached is not None:
        return cached

    _, blocks, _, body_sentences, page_sizes, _, _, stats = await run_in_threadpool(
        _load_paper_analysis_context, db, paper
    )
    digest = await build_paper_digest(
        paper,
        body_sentences,
        stats=stats,
        model=None,
        blocks=blocks,
        page_sizes=page_sizes,
    )
    try:
        return await run_in_threadpool(research.save_paper_digest, db, digest)
    except LookupError as exc:
        raise HTTPException(404, NOT_FOUND) from exc


@router.post("/papers/{paper_id}/digest", response_model=PaperDigestResponse)
async def create_or_refresh_digest(
    request: Request, paper_id: str, body: PaperDigestRequest
) -> PaperDigestResponse:
    db = _get_db(request)
    paper = await run_in_threadpool(_paper, db, paper_id)
    if not body.force_refresh and not body.use_ai:
        cached = await run_in_threadpool(research.get_paper_digest, db, paper_id)
        if cached is not None:
            return cached

    model = _model(request, body) if body.use_ai else None
    _, blocks, _, body_sentences, page_sizes, _, _, stats = await run_in_threadpool(
        _load_paper_analysis_context, db, paper
    )
    try:
        digest = await build_paper_digest(
            paper,
            body_sentences,
            stats=stats,
            model=model,
            blocks=blocks,
            page_sizes=page_sizes,
        )
    except ResearchModelError as exc:
        raise HTTPException(502, str(exc)) from exc

    try:
        return await run_in_threadpool(research.save_paper_digest, db, digest)
    except LookupError as exc:
        raise HTTPException(404, NOT_FOUND) from exc


@router.get("/papers/{paper_id}/export-archive", response_model=None)
async def export_paper_archive(
    request: Request,
    paper_id: str,
    download: bool = Query(default=False),
) -> PaperArchiveExportResponse | PlainTextResponse:
    db = _get_db(request)
    paper = await run_in_threadpool(_paper, db, paper_id)

    def _load_archive_inputs():
        pdf_path, blocks, all_sentences, body_sentences, page_sizes, references, symbols, stats = (
            _load_paper_analysis_context(db, paper)
        )
        outline = extract_paper_outline(pdf_path, blocks, paper.page_count)
        note = db.get_note(paper_id)
        note_md = note.content_md if note else ""
        highlights = research.list_highlights(db, paper_id)
        cached_digest = research.get_paper_digest(db, paper_id)
        return (
            blocks,
            all_sentences,
            body_sentences,
            page_sizes,
            outline,
            references,
            symbols,
            stats,
            note_md,
            highlights,
            cached_digest,
        )

    (
        blocks,
        all_sentences,
        body_sentences,
        page_sizes,
        outline,
        references,
        symbols,
        stats,
        note_md,
        highlights,
        digest,
    ) = await run_in_threadpool(_load_archive_inputs)

    if digest is None:
        digest = await build_paper_digest(
            paper,
            body_sentences,
            stats=stats,
            model=None,
            blocks=blocks,
            page_sizes=page_sizes,
        )

    archive = build_paper_archive_markdown(
        paper=paper,
        blocks=blocks,
        sentences=all_sentences,
        note_md=note_md,
        highlights=highlights,
        outline=outline,
        references=references,
        symbols=symbols,
        digest=digest,
        page_sizes=page_sizes,
    )

    if download:
        ascii_slug = slugify_title(paper.title or Path(paper.filename).stem, max_len=48)
        fallback_name = f"{ascii_slug}-PaperLens-archive.md"
        disposition = (
            f'attachment; filename="{fallback_name}"; '
            f"filename*=UTF-8''{quote(archive.filename)}"
        )
        return PlainTextResponse(
            content=archive.markdown,
            media_type="text/markdown; charset=utf-8",
            headers={"Content-Disposition": disposition},
        )
    return archive
