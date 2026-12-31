"""Paper companion chat, local file extraction, reader profile, and speech transcription routes."""
from __future__ import annotations

import base64
from pathlib import Path

import pymupdf
from fastapi import APIRouter, File, HTTPException, Request, UploadFile
from fastapi.responses import StreamingResponse
from starlette.concurrency import run_in_threadpool

from app.api.research_deps import _model, _paper, _sse_event
from app.api.routes import _get_db, _get_settings
from app.config import load_server_llm_config
from app.parser.references import render_page_crop_png
from app.research_models import (
    ChatCompactRequest,
    ChatCompactResponse,
    ChatSendRequest,
    ChatSessionCreate,
    ChatSessionDetail,
    ChatSessionSummary,
    LocalFileExtractResponse,
    MAX_CHAT_LOCAL_FILE_CHARS,
    ReaderProfileResponse,
    ReaderProfileUpdate,
    SpeechTranscribeRequest,
    SpeechTranscribeResponse,
)
from app.schemas import OkResponse, PaperSummary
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
from app.services.reading_assistant import ResearchModelError
from app.services.speech import transcribe_audio
from app.storage import research

router = APIRouter()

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
    _paper(db, paper_id)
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
            data_url = f"data:image/png;base64,{base64.b64encode(png_bytes).decode('ascii')}"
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
