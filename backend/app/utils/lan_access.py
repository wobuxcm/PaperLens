"""LAN-only pairing. Protect private data while keeping the existing QR flow."""
from __future__ import annotations

import ipaddress
import secrets
from urllib.parse import urlsplit

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

COOKIE = "pl_reader_access"


def on_host(request: Request) -> bool:
    try:
        return bool(request.client and ipaddress.ip_address(request.client.host).is_loopback)
    except ValueError:
        return False


def configure_lan(application: FastAPI) -> None:
    # Kept only in memory. Stopping LAN mode invalidates every shared link.
    token = secrets.token_urlsafe(24)
    application.state.pair_token = token

    @application.middleware("http")
    async def gate(request: Request, call_next):
        path = request.url.path
        if not path.startswith(("/api/", "/data/", "/docs", "/redoc", "/openapi.json")):
            return await call_next(request)

        host = on_host(request)
        origin = request.headers.get("origin", "")
        if origin and origin != str(request.base_url).rstrip("/"):
            dev = {"http://localhost:5173", "http://127.0.0.1:5173"}
            if not (host and origin in dev):
                return JSONResponse({"detail": "请在 PaperLens 页面内操作。"}, status_code=403)
        if host and urlsplit(str(request.url)).hostname not in {"127.0.0.1", "localhost", "::1"}:
            host = False
        if path == "/api/network/pair" and request.method == "POST":
            provided = request.headers.get("x-paperlens-pair", "")
            if not secrets.compare_digest(provided.encode(), token.encode()):
                return JSONResponse({"detail": "连接已过期，请在电脑上重新扫码。"}, status_code=401)
            response = JSONResponse({"ok": True}, headers={"Cache-Control": "no-store"})
            response.set_cookie(COOKIE, token, httponly=True, samesite="lax")
            return response
        if not host:
            if not secrets.compare_digest(request.cookies.get(COOKIE, "").encode(), token.encode()):
                return JSONResponse({"detail": "请扫描电脑端「iPad / 离线」中的二维码连接。"}, status_code=401)
            if path.rstrip("/") == "/api/papers/open-local-path" or path.startswith("/api/zotero/"):
                return JSONResponse({"detail": "请在电脑本机使用本地文件或 Zotero 导入。"}, status_code=403)
        response = await call_next(request)
        if path.startswith("/api/network/") or path.startswith("/api/llm/"):
            response.headers["Cache-Control"] = "no-store"
        elif path.startswith("/data/") or path.endswith("/page-crop"):
            response.headers["Cache-Control"] = "private, max-age=0, must-revalidate"
        return response
