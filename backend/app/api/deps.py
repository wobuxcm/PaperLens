"""Shared FastAPI request dependencies and API config helpers."""

from __future__ import annotations

from pathlib import Path

from fastapi import HTTPException, Request

from app.config import Settings, load_server_llm_config
from app.schemas import ApiConfig
from app.storage.db import Database
from app.translator.watcher import TranslationExchangeWatcher
from app.zotero.importer import FileHashCache

def _get_db(request: Request) -> Database:
    return request.app.state.db


def _get_settings(request: Request) -> Settings:
    return request.app.state.settings


def _get_watcher(request: Request) -> TranslationExchangeWatcher:
    return request.app.state.watcher


def _get_hash_cache(request: Request) -> FileHashCache:
    return request.app.state.hash_cache


def _decode_uploaded_text(raw: bytes) -> str:
    for encoding in ("utf-8-sig", "utf-8", "gb18030"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def _safe_unlink_under(file_path: str | None, allowed_dir: Path) -> None:
    if not file_path:
        return
    target = Path(file_path)
    try:
        if target.exists() and target.resolve().is_relative_to(allowed_dir.resolve()):
            target.unlink(missing_ok=True)
    except OSError:
        pass


def _resolve_api_config(
    settings: Settings,
    *,
    use_server_default: bool,
    base_url: str | None,
    api_key: str | None,
    model: str | None,
) -> ApiConfig:
    """Resolve effective OpenAI-compatible API config from explicit fields or server defaults."""
    explicit_key = (api_key or "").strip()
    server_cfg = load_server_llm_config(settings.env_file)

    if explicit_key:
        resolved_url = (base_url or server_cfg.base_url).strip()
        resolved_model = (model or server_cfg.default_model).strip()
        if not resolved_url or not resolved_model:
            raise HTTPException(
                status_code=400,
                detail="使用自定义 API Key 时请同时填写 Base URL 和模型名称。",
            )
        return ApiConfig(
            base_url=resolved_url,
            api_key=explicit_key,
            model=resolved_model,
        )

    if use_server_default:
        if not server_cfg.configured or not server_cfg.api_key:
            raise HTTPException(
                status_code=400,
                detail="后端尚未检测到可用的默认大模型密钥，请检查 backend/.env 或改用自定义 API。",
            )
        if base_url and base_url.strip().rstrip("/") != server_cfg.base_url.strip().rstrip("/"):
            raise HTTPException(status_code=400, detail="自定义 API 地址请同时提供对应的密钥。")
        resolved_model = (model or server_cfg.default_model).strip()
        return ApiConfig(
            base_url=server_cfg.base_url.strip(),
            api_key=server_cfg.api_key,
            model=resolved_model,
        )

    raise HTTPException(
        status_code=400,
        detail="请提供 API Key，或启用后端默认大模型配置。",
    )
