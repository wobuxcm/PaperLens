"""Paper notes, AI summary, offline iPad HTML export & Zotero note sync routes."""

from __future__ import annotations

import html
from pathlib import Path
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response

from app.schemas import (
    AiNoteSummaryRequest,
    AiNoteSummaryResponse,
    AppendNoteRequest,
    NoteSingleResponse,
    NoteUpdateRequest,
    SentenceItem,
    ZoteroNoteSyncRequest,
    ZoteroNoteSyncResponse,
)
from app.services.offline_export import build_offline_reader_html
from app.storage.db import NoteConflict
from app.translator.api_client import summarize_note_via_api
from app.translator.exchange import slugify_title
from app.utils.markdown_html import markdown_to_html
from app.zotero.web_api import ZoteroSyncError, push_child_note
from app.api.deps import _get_db, _get_settings, _resolve_api_config


router = APIRouter()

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
