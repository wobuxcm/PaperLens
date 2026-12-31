"""REST API routes facade aggregating domain sub-routers under /api."""

from __future__ import annotations

from fastapi import APIRouter

from app.api.deps import (
    _decode_uploaded_text,
    _get_db,
    _get_hash_cache,
    _get_settings,
    _get_watcher,
    _resolve_api_config,
    _safe_unlink_under,
)
from app.api.routes_notes import router as notes_router
from app.api.routes_papers import router as papers_router
from app.api.routes_sentences import router as sentences_router
from app.api.routes_system import router as system_router
from app.api.routes_translation import router as translation_router
from app.api.routes_words import (
    _CURLY_APOSTROPHE_ONLY,
    _ENRICHABLE_GLOSS_WORD_RE,
    _has_broken_apostrophe_split,
    _is_enrichable_missing_token,
    _preserve_manual_and_api_glosses,
    router as words_router,
)
from app.translator.api_client import translate_sentences_via_api

router = APIRouter(prefix="/api")
router.include_router(system_router)
router.include_router(papers_router)
router.include_router(words_router)
router.include_router(translation_router)
router.include_router(sentences_router)
router.include_router(notes_router)

__all__ = [
    "router",
    "_CURLY_APOSTROPHE_ONLY",
    "_ENRICHABLE_GLOSS_WORD_RE",
    "_decode_uploaded_text",
    "_get_db",
    "_get_hash_cache",
    "_get_settings",
    "_get_watcher",
    "_has_broken_apostrophe_split",
    "_is_enrichable_missing_token",
    "_preserve_manual_and_api_glosses",
    "_resolve_api_config",
    "_safe_unlink_under",
    "translate_sentences_via_api",
]
