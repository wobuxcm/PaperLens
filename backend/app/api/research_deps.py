"""Shared helpers and constants for PaperLens research API routers."""
from __future__ import annotations

import json

from fastapi import HTTPException, Request

from app.api.routes import _get_settings, _resolve_api_config
from app.research_models import ModelOptions
from app.schemas import ApiConfig, PaperSummary
from app.storage.db import Database

NOT_FOUND = "论文不存在。"


def _paper(db: Database, paper_id: str) -> PaperSummary:
    paper = db.get_paper_summary(paper_id)
    if not paper:
        raise HTTPException(404, NOT_FOUND)
    return paper


def _model(request: Request, data: ModelOptions) -> ApiConfig:
    return _resolve_api_config(
        _get_settings(request),
        use_server_default=data.use_server_default,
        api_key=data.api_key,
        base_url=data.base_url,
        model=data.model,
    )


def _sse_event(payload: dict[str, object]) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"
