"""FastAPI application factory, static mounts, watchdog lifecycle, and CLI runner."""

from __future__ import annotations

import argparse
from contextlib import asynccontextmanager
from pathlib import Path
from typing import AsyncIterator

import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from app import __version__
from app.api.routes import router as api_router
from app.api.research import router as research_router
from app.config import Settings, build_settings, load_server_auth_password
from app.services.ingest import backfill_all_page_sizes
from app.storage.db import Database
from app.translator.watcher import TranslationExchangeWatcher
from app.zotero.importer import FileHashCache
from app.utils.lan_access import configure_lan, configure_local_guard, configure_server_auth


def create_app(
    settings: Settings | None = None,
    *,
    enable_watcher: bool = True,
) -> FastAPI:
    """Create and configure the PaperLens FastAPI application."""
    resolved_settings = settings or build_settings()
    resolved_settings.ensure_directories()

    db = Database(resolved_settings.db_path, data_dir=resolved_settings.data_dir)
    backfill_all_page_sizes(db)
    watcher = TranslationExchangeWatcher(db, resolved_settings.translated_dir)
    hash_cache = FileHashCache()

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        if enable_watcher:
            watcher.start()
        try:
            yield
        finally:
            if enable_watcher:
                watcher.stop()

    application = FastAPI(
        title="PaperLens API",
        version=__version__,
        description="PaperLens — Dual-View Academic Paper Reader Backend",
        lifespan=lifespan,
    )
    application.state.settings = resolved_settings
    application.state.db = db
    application.state.watcher = watcher
    application.state.hash_cache = hash_cache

    @application.exception_handler(RequestValidationError)
    async def validation_error(_request, exc: RequestValidationError):
        # Model-level validation may attach the complete request, including an
        # API key, as Pydantic's "input". Only expose field names and reasons.
        details = [{key: err[key] for key in ("type", "loc", "msg")} for err in exc.errors()]
        return JSONResponse({"detail": details}, status_code=422)

    allowed_origins = [
        "http://localhost:5173", "http://127.0.0.1:5173",
        f"http://localhost:{resolved_settings.port}", f"http://127.0.0.1:{resolved_settings.port}",
    ]
    application.add_middleware(
        CORSMiddleware,
        allow_origins=allowed_origins,
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    server_password = load_server_auth_password(resolved_settings.env_file)
    application.state.server_mode = bool(server_password)
    if server_password:
        configure_server_auth(application, server_password)
    elif resolved_settings.lan_mode:
        configure_lan(application)
    else:
        configure_local_guard(application)

    application.include_router(api_router)
    application.include_router(research_router)

    application.mount(
        "/data/figures",
        StaticFiles(directory=str(resolved_settings.figures_dir)),
        name="data-figures",
    )
    application.mount(
        "/data/pdfs",
        StaticFiles(directory=str(resolved_settings.pdfs_dir)),
        name="data-pdfs",
    )
    application.mount(
        "/data/translated_pdfs",
        StaticFiles(directory=str(resolved_settings.translated_pdfs_dir)),
        name="data-translated-pdfs",
    )

    frontend_dist = resolved_settings.frontend_dist_dir

    @application.get("/{full_path:path}", include_in_schema=False)
    def serve_frontend(full_path: str):
        if full_path.startswith(("api/", "data/")) or full_path in ("api", "data"):
            raise HTTPException(status_code=404, detail="Not Found")

        if not frontend_dist.exists():
            return JSONResponse(
                {
                    "app": "PaperLens",
                    "version": __version__,
                    "message": "Frontend bundle not built yet (frontend/dist missing). API is ready at /api/health.",
                }
            )

        dist_root = frontend_dist.resolve()
        if full_path:
            candidate = (dist_root / full_path).resolve()
            if candidate.is_relative_to(dist_root) and candidate.is_file():
                return FileResponse(str(candidate))

        index_file = dist_root / "index.html"
        if index_file.is_file():
            return FileResponse(
                str(index_file),
                headers={
                    "Cache-Control": "no-cache, no-store, must-revalidate",
                    "Pragma": "no-cache",
                    "Expires": "0",
                },
            )

        raise HTTPException(status_code=404, detail="Frontend index.html not found.")

    return application


def __getattr__(name: str) -> FastAPI:
    # Importing create_app from tests or developer utilities must not open or
    # migrate the live library. Retain compatibility with uvicorn app.main:app.
    if name != "app":
        raise AttributeError(name)
    application = create_app()
    globals()["app"] = application
    return application


def main() -> None:
    parser = argparse.ArgumentParser(description="Run PaperLens backend server")
    parser.add_argument("--lan", action="store_true", help="Bind to 0.0.0.0 for LAN / iPad access")
    parser.add_argument("--host", default=None, help="Bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=None, help="Bind port (default: 8765)")
    args = parser.parse_args()

    host = "0.0.0.0" if args.lan else (args.host or None)
    settings = build_settings(host=host, port=args.port)
    application = create_app(settings=settings)
    uvicorn.run(application, host=settings.host, port=settings.port)


if __name__ == "__main__":
    main()
