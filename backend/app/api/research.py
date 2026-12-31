"""Reader research tools. All persistent state belongs to the PaperLens library."""
from __future__ import annotations

from pathlib import Path
from urllib.parse import quote

from fastapi import APIRouter, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import PlainTextResponse, StreamingResponse
from starlette.concurrency import run_in_threadpool
import pymupdf

from app.api.routes import _get_db, _get_settings, _resolve_api_config
from app.config import load_server_llm_config
from app.parser.references import (
    extract_paper_outline, extract_paper_references, render_page_crop_png,
)
from app.research_models import (
    Answer, AskHistoryItem, AskRequest,
    ChatCompactRequest, ChatCompactResponse, ChatSendRequest,
    ChatSessionCreate, ChatSessionDetail, ChatSessionSummary,
    CompareRequest, CompareResponse,
    GlobalSearchResponse, GlobalSearchScope,
    HighlightCreate, HighlightItem, HighlightPatch,
    InkBulkDeleteResponse, InkLayer, InkStrokeBatchCreate,
    InkStrokeBulkDelete, InkStrokeItem,
    LibraryFields, LocalFileExtractResponse, MAX_CHAT_LOCAL_FILE_CHARS,
    ModelOptions, PaperArchiveExportResponse,
    PaperDigestRequest, PaperDigestResponse, PaperSymbolsResponse,
    ReaderProfileResponse, ReaderProfileUpdate,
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
from app.services.paper_chat import (
    FULL_PAPER_CHAR_LIMIT,
    build_paper_context,
    build_reference_papers_context,
    compact_chat_history,
    resolve_chat_model,
    select_active_history,
    stream_paper_chat_reply,
)
from app.services.paper_chat_tools import LibraryReadOnlyToolExecutor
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


def _sse_event(payload: dict[str, object]) -> str:
    import json as _json
    return f"data: {_json.dumps(payload, ensure_ascii=False)}\n\n"


_MAX_LOCAL_CHAT_UPLOAD_BYTES = 10 * 1024 * 1024


def _extract_local_file_bytes(filename: str, raw: bytes) -> LocalFileExtractResponse:
    safe_name = (Path(filename or "file").name or "file")[:180]
    suffix = Path(safe_name).suffix.lower()
    if suffix == ".pdf":
        try:
            with pymupdf.open(stream=raw, filetype="pdf") as doc:
                page_count = len(doc)
                parts: list[str] = []
                used = 0
                truncated = False
                for idx in range(page_count):
                    page_text = (doc[idx].get_text("text") or "").strip()
                    if not page_text:
                        continue
                    block = f"[P.{idx + 1}]\n{page_text}"
                    if used + len(block) > MAX_CHAT_LOCAL_FILE_CHARS:
                        remain = MAX_CHAT_LOCAL_FILE_CHARS - used
                        if remain > 120:
                            parts.append(block[:remain].rstrip() + "…")
                        truncated = True
                        break
                    parts.append(block)
                    used += len(block) + 2
        except Exception as exc:
            raise HTTPException(400, f"无法解析该 PDF 文件：{safe_name}") from exc
        extracted = "\n\n".join(parts).strip()
        if not extracted:
            raise HTTPException(400, f"PDF 文件「{safe_name}」未提取到可用文本（可能是纯扫描件）。")
        return LocalFileExtractResponse(
            name=safe_name,
            content_text=extracted,
            char_count=len(extracted),
            page_count=page_count,
            truncated=truncated,
        )

    try:
        decoded = raw.decode("utf-8")
    except UnicodeDecodeError:
        try:
            decoded = raw.decode("gb18030")
        except UnicodeDecodeError as exc:
            raise HTTPException(400, f"文件「{safe_name}」不是受支持的 PDF 或纯文本文件。") from exc
    cleaned = decoded.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not cleaned:
        raise HTTPException(400, f"文件「{safe_name}」内容为空。")
    truncated = len(cleaned) > MAX_CHAT_LOCAL_FILE_CHARS
    if truncated:
        cleaned = cleaned[: MAX_CHAT_LOCAL_FILE_CHARS - 1].rstrip() + "…"
    return LocalFileExtractResponse(
        name=safe_name,
        content_text=cleaned,
        char_count=len(cleaned),
        page_count=None,
        truncated=truncated,
    )


@router.post("/chat/extract-local-file", response_model=LocalFileExtractResponse)
async def extract_local_chat_file(
    file: UploadFile = File(...),
) -> LocalFileExtractResponse:
    """In-memory read-only text extraction for local PDF/text attachments (never saved to disk or library)."""
    raw = await file.read(_MAX_LOCAL_CHAT_UPLOAD_BYTES + 1)
    if not raw:
        raise HTTPException(400, "上传文件为空。")
    if len(raw) > _MAX_LOCAL_CHAT_UPLOAD_BYTES:
        raise HTTPException(413, "单个文件大小不能超过 10 MB。")
    return await run_in_threadpool(_extract_local_file_bytes, file.filename or "document.pdf", raw)


@router.get("/reader-profile")
def get_reader_profile(request: Request) -> ReaderProfileResponse:
    return research.get_reader_profile(_get_db(request))


@router.put("/reader-profile")
def update_reader_profile(
    request: Request, body: ReaderProfileUpdate
) -> ReaderProfileResponse:
    return research.save_reader_profile(_get_db(request), body.content)


@router.get("/papers/{paper_id}/chat/sessions")
def list_paper_chat_sessions(request: Request, paper_id: str) -> list[ChatSessionSummary]:
    db = _get_db(request)
    _paper(db, paper_id)
    return research.list_chat_sessions(db, paper_id)


@router.post("/papers/{paper_id}/chat/sessions")
def create_paper_chat_session(
    request: Request, paper_id: str, body: ChatSessionCreate | None = None
) -> ChatSessionSummary:
    db = _get_db(request)
    _paper(db, paper_id)
    return research.create_chat_session(db, paper_id, title=body.title if body else "")


@router.get("/papers/{paper_id}/chat/sessions/{session_id}")
def get_paper_chat_session(
    request: Request, paper_id: str, session_id: str
) -> ChatSessionDetail:
    db = _get_db(request)
    paper = _paper(db, paper_id)
    record = research.get_chat_session_record(db, paper_id, session_id)
    if record is None:
        raise HTTPException(404, "对话会话不存在。")
    summary, messages, _, _ = record
    sentences = db.body_sentences(paper_id)
    total_chars = sum(len(s.source_text or "") for s in sentences)
    context_mode = "full" if total_chars <= FULL_PAPER_CHAR_LIMIT else "focused"
    return ChatSessionDetail(
        session=summary,
        messages=messages,
        context_mode=context_mode,
        paper_char_count=total_chars,
    )


@router.delete("/papers/{paper_id}/chat/sessions/{session_id}")
def delete_paper_chat_session(
    request: Request, paper_id: str, session_id: str
) -> OkResponse:
    db = _get_db(request)
    _paper(db, paper_id)
    if not research.delete_chat_session(db, paper_id, session_id):
        raise HTTPException(404, "对话会话不存在。")
    return OkResponse()


@router.post("/papers/{paper_id}/chat/sessions/{session_id}/compact")
async def compact_paper_chat_session(
    request: Request, paper_id: str, session_id: str, body: ChatCompactRequest
) -> ChatCompactResponse:
    db = _get_db(request)
    paper = await run_in_threadpool(_paper, db, paper_id)
    record = await run_in_threadpool(research.get_chat_session_record, db, paper_id, session_id)
    if record is None:
        raise HTTPException(404, "对话会话不存在。")
    _, messages, prior_summary, compacted_until_msg_id = record
    active_messages = select_active_history(messages, compacted_until_msg_id)
    if len(active_messages) < 2:
        raise HTTPException(400, "当前会话轮次较少，至少需要 1 轮完整问答后再压缩。")
    model = _model(request, body)
    try:
        summary_text = await compact_chat_history(
            paper=paper,
            prior_summary=prior_summary,
            active_messages=active_messages,
            config=model,
        )
        until_id = active_messages[-1].id
        updated_session, summary_msg = await run_in_threadpool(
            research.save_chat_compaction,
            db,
            paper_id=paper_id,
            session_id=session_id,
            summary_text=summary_text,
            until_msg_id=until_id,
            model=model.model,
        )
        return ChatCompactResponse(
            session=updated_session,
            summary_message=summary_msg,
            compacted_count=len(active_messages),
        )
    except ResearchModelError as exc:
        raise HTTPException(502, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post("/papers/{paper_id}/chat/sessions/{session_id}/messages/stream")
async def stream_paper_chat_message(
    request: Request, paper_id: str, session_id: str, body: ChatSendRequest
) -> StreamingResponse:
    import base64 as _b64

    db = _get_db(request)
    paper = await run_in_threadpool(_paper, db, paper_id)
    record = await run_in_threadpool(research.get_chat_session_record, db, paper_id, session_id)
    if record is None:
        raise HTTPException(404, "对话会话不存在。")
    _, history_messages, compacted_summary, compacted_until_msg_id = record

    for att in body.attachments:
        if att.page_num > paper.page_count:
            raise HTTPException(400, f"附件页码 P.{att.page_num} 超出论文总页数。")

    base_model = _model(request, body)
    server_cfg = load_server_llm_config(_get_settings(request).env_file)

    # Resolve full-res images for attachments (client annotated image or server PDF crop)
    resolved_images: list[str] = []
    rendered_for_storage: list[str | None] = []
    pdf_path: Path | None = None
    if any(not att.image_data_url and att.bbox is not None for att in body.attachments):
        paper_rec = await run_in_threadpool(db.get_paper_record, paper_id)
        if paper_rec and Path(paper_rec["file_path"]).is_file():
            pdf_path = Path(paper_rec["file_path"])

    for att in body.attachments:
        if att.image_data_url:
            resolved_images.append(att.image_data_url)
            rendered_for_storage.append(None)
        elif att.bbox is not None and pdf_path is not None:
            png_bytes = await run_in_threadpool(
                render_page_crop_png, pdf_path, att.page_num, *att.bbox, dpi=200
            )
            data_url = f"data:image/png;base64,{_b64.b64encode(png_bytes).decode('ascii')}"
            resolved_images.append(data_url)
            rendered_for_storage.append(data_url)
        else:
            rendered_for_storage.append(None)

    active_model, route_notice = resolve_chat_model(
        base_model,
        server_cfg.available_models if body.use_server_default else [],
        has_images=bool(resolved_images),
    )

    sentences = await run_in_threadpool(db.body_sentences, paper_id)
    focus_pages = [body.current_page] + [att.page_num for att in body.attachments]
    query_for_focus = " ".join([body.content] + [att.quote_text for att in body.attachments])
    paper_context, context_mode, paper_char_count = build_paper_context(
        paper, sentences, focus_pages=focus_pages, query=query_for_focus
    )

    # Load bounded reference paper excerpts (deduped, skipping current paper already in system prompt)
    ref_paper_ids: list[str] = []
    seen_ref_ids: set[str] = {paper_id}
    for raw_rid in body.context_paper_ids:
        rid = raw_rid.strip()
        if rid and rid not in seen_ref_ids:
            seen_ref_ids.add(rid)
            ref_paper_ids.append(rid)

    def _load_ref_papers() -> tuple[str, list[str]]:
        if not ref_paper_ids:
            return "", []
        loaded: list[tuple[PaperSummary, list]] = []
        for rid in ref_paper_ids:
            ref_summary = db.get_paper_summary(rid)
            if ref_summary is None:
                continue
            ref_sents = db.body_sentences(rid)
            loaded.append((ref_summary, ref_sents))
        return build_reference_papers_context(loaded)

    reference_papers_context, ref_titles = await run_in_threadpool(_load_ref_papers)

    # Store compact reference badge line in persisted user message without storing raw attached file contents
    meta_badges: list[str] = []
    if ref_titles:
        meta_badges.append("参考论文：" + "、".join(f"《{t}》" for t in ref_titles))
    if body.local_files:
        meta_badges.append(
            "本地文件：" + "、".join((lf.relative_path or lf.name) for lf in body.local_files)
        )
    stored_user_content = body.content.strip()
    if meta_badges:
        badge_line = "> " + " | ".join(meta_badges)
        stored_user_content = (
            f"{badge_line}\n\n{stored_user_content}" if stored_user_content else badge_line
        )

    user_msg, updated_session = await run_in_threadpool(
        research.append_chat_message,
        db,
        paper_id=paper_id,
        session_id=session_id,
        role="user",
        content=stored_user_content,
        attachments=body.attachments,
        rendered_images=rendered_for_storage,
        model=None,
        auto_title=True,
    )

    reader_profile_res = await run_in_threadpool(research.get_reader_profile, db)
    active_ids = {
        m.id for m in select_active_history(history_messages, compacted_until_msg_id)
    }
    active_ids.add(user_msg.id)
    tool_executor = LibraryReadOnlyToolExecutor(
        db,
        current_paper_id=paper_id,
        current_session_id=session_id,
        active_message_ids=active_ids,
    )

    async def event_stream():
        yield _sse_event(
            {
                "type": "meta",
                "user_message": user_msg.model_dump(),
                "session": updated_session.model_dump(),
                "context_mode": context_mode,
                "paper_char_count": paper_char_count,
                "model": active_model.model,
                "notice": route_notice,
            }
        )
        chunks: list[str] = []
        latest_usage: dict[str, int] | None = None
        try:
            async for ev in stream_paper_chat_reply(
                config=active_model,
                paper_context=paper_context,
                compacted_summary=compacted_summary,
                history_messages=history_messages,
                compacted_until_msg_id=compacted_until_msg_id,
                user_content=body.content,
                current_attachments=body.attachments,
                current_images=resolved_images,
                tool_executor=tool_executor,
                thinking_effort=body.thinking_effort,
                current_page=body.current_page,
                reader_profile=reader_profile_res.content,
                reference_papers_context=reference_papers_context,
                local_files=body.local_files,
            ):
                if ev["type"] == "notice":
                    yield _sse_event({"type": "notice", "message": ev["message"]})
                elif ev["type"] == "thinking":
                    yield _sse_event({"type": "thinking", "delta": ev["delta"]})
                elif ev["type"] == "tool_status":
                    yield _sse_event(
                        {
                            "type": "tool_status",
                            "tool": ev["tool"],
                            "label": ev["label"],
                            "status": ev["status"],
                            "round": ev["round"],
                        }
                    )
                elif ev["type"] == "usage":
                    latest_usage = ev["usage"]
                elif ev["type"] == "delta":
                    chunks.append(ev["delta"])
                    yield _sse_event({"type": "delta", "delta": ev["delta"]})
            full_answer = "".join(chunks).strip()
            if not full_answer:
                yield _sse_event({"type": "error", "message": "模型未返回有效回答，请重试。"})
                return
            assistant_msg, final_session = await run_in_threadpool(
                research.append_chat_message,
                db,
                paper_id=paper_id,
                session_id=session_id,
                role="assistant",
                content=full_answer,
                model=active_model.model,
            )
            yield _sse_event(
                {
                    "type": "done",
                    "assistant_message": assistant_msg.model_dump(),
                    "session": final_session.model_dump(),
                    "token_usage": latest_usage,
                }
            )
        except ResearchModelError as exc:
            partial = "".join(chunks).strip()
            if partial:
                assistant_msg, final_session = await run_in_threadpool(
                    research.append_chat_message,
                    db,
                    paper_id=paper_id,
                    session_id=session_id,
                    role="assistant",
                    content=partial + "\n\n*(回复因网络或模型中断而提前结束)*",
                    model=active_model.model,
                )
                yield _sse_event(
                    {
                        "type": "done",
                        "assistant_message": assistant_msg.model_dump(),
                        "session": final_session.model_dump(),
                    }
                )
            yield _sse_event({"type": "error", "message": str(exc)})
        except Exception:
            yield _sse_event({"type": "error", "message": "对话流发生异常，请稍后重试。"})

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream; charset=utf-8",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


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
