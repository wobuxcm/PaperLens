"""Page word extraction, alignment, enrichment routes & gloss preservation helpers."""

from __future__ import annotations

import logging
import re
from pathlib import Path

from fastapi import APIRouter, HTTPException, Query, Request

from app.dictionary.gloss import normalize_apostrophes
from app.dictionary.pdf_words import (
    build_aligned_word_items,
    extract_page_words,
    extract_raw_page_tokens,
    find_uncovered_body_words,
    supplement_cached_apostrophe_words,
)
from app.schemas import (
    AlignPageWordsRequest,
    EnrichWordsRequest,
    EnrichWordsResponse,
    PageWordsResponse,
    WordGlossToken,
)
from app.services.ingest import ensure_page_sizes
from app.storage.db import Database
from app.translator.api_client import align_page_words_via_api, enrich_words_via_api
from app.api.deps import _get_db, _get_settings, _resolve_api_config


router = APIRouter()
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
