"""Sentence patching, Mode 2 reveal persistence & Mode 3 word glossing routes."""

from __future__ import annotations

import logging

from fastapi import APIRouter, HTTPException, Request

from app.config import load_server_llm_config
from app.dictionary.gloss import (
    ABBR_GLOSS,
    _lookup_single_word,
    _normalize_gloss_source,
    gloss_sentence_offline,
    normalize_apostrophes,
)
from app.dictionary.lexicon import OFFLINE_LEXICON
from app.schemas import (
    ApiConfig,
    GlossRequest,
    GlossResponse,
    GlossUpdateRequest,
    RevealBatchRequest,
    RevealBatchResponse,
    SentencePatchRequest,
    SentenceSingleResponse,
)
from app.translator.api_client import enrich_words_via_api, gloss_sentence_via_api
from app.api.deps import _get_db, _get_settings, _resolve_api_config
from app.api.routes_words import (
    _ENRICHABLE_GLOSS_WORD_RE,
    _has_broken_apostrophe_split,
    _is_enrichable_missing_token,
    _preserve_manual_and_api_glosses,
)


router = APIRouter()
logger = logging.getLogger("paperlens.routes")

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
