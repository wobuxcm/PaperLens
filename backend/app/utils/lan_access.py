"""LAN pairing and optional server-mode password authentication gate."""
from __future__ import annotations

import hashlib
import hmac
import ipaddress
import json
import re
import secrets
import time
from urllib.parse import parse_qs, urlsplit

from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse

COOKIE = "pl_reader_access"
SERVER_AUTH_COOKIE = "pl_server_auth"
SERVER_AUTH_TTL_SECONDS = 30 * 24 * 3600
_RATE_LIMIT_WINDOW_SECONDS = 600
_RATE_LIMIT_MAX_FAILURES = 8
_RATE_LIMIT_MAX_TRACKED_IPS = 4096
_MUTATING_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
_LOCAL_DEV_ORIGINS = {"http://localhost:5173", "http://127.0.0.1:5173"}
_IPV6_HOST_RE = re.compile(r"^\[([^\]]+)\](?::(\d+))?$")
_HOST_PORT_RE = re.compile(r"^([^:\s/@?#\[\]]+)(?::(\d+))?$")
_PROTECTED_NON_PAGE_PREFIXES = (
    "/api/",
    "/data/",
    "/assets/",
    "/pdfjs/",
    "/docs",
    "/redoc",
    "/openapi.json",
)


def _render_login_html(error_message: str = "") -> str:
    error_block = (
        f'<p class="err" role="alert">{error_message}</p>' if error_message else ""
    )
    return f"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
<meta name="robots" content="noindex,nofollow" />
<meta name="apple-mobile-web-app-capable" content="yes" />
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
<title>Sign In</title>
<style>
  :root {{ color-scheme: dark; }}
  * {{ box-sizing: border-box; }}
  body {{
    margin: 0; min-height: 100dvh; display: grid; place-items: center;
    background: #121417; color: #e6e9ef;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    padding: 20px;
  }}
  form {{
    width: 100%; max-width: 340px; padding: 28px 24px;
    background: #1b1f25; border: 1px solid #2b313c; border-radius: 14px;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.35);
  }}
  h1 {{ margin: 0 0 18px; font-size: 18px; font-weight: 600; text-align: center; }}
  input[type="password"] {{
    width: 100%; padding: 12px 14px; font-size: 16px; border-radius: 10px;
    border: 1px solid #353d4b; background: #12151a; color: #f3f5f8;
    outline: none;
  }}
  input[type="password"]:focus {{ border-color: #5b8cff; }}
  button {{
    width: 100%; margin-top: 14px; padding: 12px; font-size: 15px; font-weight: 600;
    border: 0; border-radius: 10px; background: #3b6ff5; color: #fff; cursor: pointer;
  }}
  button:active {{ opacity: 0.9; }}
  .err {{ margin: 12px 0 0; color: #ff7b7b; font-size: 13px; text-align: center; }}
</style>
</head>
<body>
  <form method="post" action="/_auth/login">
    <h1>Sign In</h1>
    <input type="text" name="username" value="reader" autocomplete="username" hidden />
    <input type="password" name="password" placeholder="Access Password" autocomplete="current-password" required autofocus />
    <button type="submit">Continue</button>
    {error_block}
  </form>
</body>
</html>"""


def on_host(request: Request) -> bool:
    try:
        return bool(request.client and ipaddress.ip_address(request.client.host).is_loopback)
    except ValueError:
        return False


def _request_is_https(request: Request) -> bool:
    forwarded = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
    return request.url.scheme == "https" or forwarded == "https"


def _extract_client_ip(request: Request) -> str:
    if on_host(request):
        forwarded_header = ",".join(request.headers.getlist("x-forwarded-for"))
        forwarded_parts = [part.strip() for part in forwarded_header.split(",") if part.strip()]
        if forwarded_parts:
            return forwarded_parts[-1]
        real_ip = request.headers.get("x-real-ip", "").strip()
        if real_ip:
            return real_ip
    return request.client.host if request.client else "unknown"


def _is_valid_port(port_str: str | None) -> bool:
    if port_str is None:
        return True
    if not port_str.isdigit():
        return False
    port = int(port_str)
    return 1 <= port <= 65535


def _is_allowed_local_host_header(host_header: str, request: Request) -> bool:
    """Validate Host header against loopback names to block DNS rebinding."""
    cleaned = host_header.strip()
    if not cleaned:
        return False

    ipv6_match = _IPV6_HOST_RE.match(cleaned)
    if ipv6_match:
        host_part, port_str = ipv6_match.group(1), ipv6_match.group(2)
        if not _is_valid_port(port_str):
            return False
        try:
            return ipaddress.IPv6Address(host_part).is_loopback
        except ValueError:
            return False

    host_match = _HOST_PORT_RE.match(cleaned)
    if not host_match:
        return False
    host_part = host_match.group(1).lower()
    port_str = host_match.group(2)
    if not _is_valid_port(port_str):
        return False
    if host_part in {"localhost", "127.0.0.1"}:
        return True
    # Allow Starlette's in-process TestClient default ("testserver") only when
    # the synthetic testclient transport is in use, never on real sockets.
    if host_part == "testserver" and request.client and request.client.host == "testclient":
        return True
    return False


def configure_local_guard(application: FastAPI) -> None:
    """Guard default loopback mode against DNS rebinding and cross-origin writes."""

    @application.middleware("http")
    async def local_guard(request: Request, call_next):
        host_header = request.headers.get("host", "").strip()
        if not _is_allowed_local_host_header(host_header, request):
            return JSONResponse({"detail": "Invalid Host header."}, status_code=403)

        origin = request.headers.get("origin", "").strip().rstrip("/")
        if origin and request.method in _MUTATING_METHODS:
            expected_origin = f"{request.url.scheme}://{host_header}".lower()
            origin_lower = origin.lower()
            if origin_lower != expected_origin and origin_lower not in _LOCAL_DEV_ORIGINS:
                return JSONResponse({"detail": "请在 PaperLens 页面内操作。"}, status_code=403)

        return await call_next(request)


def configure_server_auth(application: FastAPI, password: str) -> None:
    """Require a fixed password cookie for all routes when hosted on a remote server."""
    signing_key = hashlib.sha256(
        b"paperlens-server-auth-v1:" + password.encode("utf-8")
    ).digest()
    failures: dict[str, list[float]] = {}

    def issue_cookie_value() -> str:
        expires = int(time.time()) + SERVER_AUTH_TTL_SECONDS
        nonce = secrets.token_hex(12)
        payload = f"{expires}.{nonce}"
        sig = hmac.new(signing_key, payload.encode("ascii"), hashlib.sha256).hexdigest()
        return f"{payload}.{sig}"

    def verify_cookie_value(raw: str) -> bool:
        parts = raw.split(".")
        if len(parts) != 3:
            return False
        expires_str, nonce, provided_sig = parts
        if not expires_str.isdigit() or not nonce or not provided_sig:
            return False
        payload = f"{expires_str}.{nonce}"
        expected_sig = hmac.new(signing_key, payload.encode("ascii"), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(provided_sig.encode("ascii"), expected_sig.encode("ascii")):
            return False
        return int(expires_str) > int(time.time())

    def prune_and_check_limit(client_ip: str, now: float) -> bool:
        cutoff = now - _RATE_LIMIT_WINDOW_SECONDS
        recent = [ts for ts in failures.get(client_ip, []) if ts > cutoff]
        if recent:
            failures[client_ip] = recent
        else:
            failures.pop(client_ip, None)
        return len(recent) >= _RATE_LIMIT_MAX_FAILURES

    def record_failure(client_ip: str, now: float) -> None:
        if client_ip not in failures and len(failures) >= _RATE_LIMIT_MAX_TRACKED_IPS:
            oldest_key = next(iter(failures))
            failures.pop(oldest_key, None)
        failures.setdefault(client_ip, []).append(now)

    def apply_security_headers(response, path: str) -> None:
        response.headers.setdefault("X-Robots-Tag", "noindex, nofollow")
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
        if path.startswith(("/api/network/", "/api/llm/", "/_auth/")):
            response.headers["Cache-Control"] = "no-store"
        elif path.startswith("/data/") or path.endswith("/page-crop"):
            response.headers["Cache-Control"] = "private, max-age=0, must-revalidate"

    @application.middleware("http")
    async def server_auth_gate(request: Request, call_next):
        path = request.url.path
        is_https = _request_is_https(request)

        if path == "/_auth/logout" and request.method == "POST":
            wants_json = "application/json" in request.headers.get("accept", "").lower()
            response = (
                JSONResponse({"ok": True})
                if wants_json
                else RedirectResponse("/", status_code=303)
            )
            response.delete_cookie(SERVER_AUTH_COOKIE, path="/")
            apply_security_headers(response, path)
            return response

        if path == "/_auth/login" and request.method == "POST":
            wants_json = (
                "application/json" in request.headers.get("accept", "").lower()
                or "application/json" in request.headers.get("content-type", "").lower()
            )
            client_ip = _extract_client_ip(request)
            now = time.time()
            if prune_and_check_limit(client_ip, now):
                response = (
                    JSONResponse({"detail": "Too many attempts. Try again later."}, status_code=429)
                    if wants_json
                    else HTMLResponse(_render_login_html("尝试次数过多，请 10 分钟后再试。"), status_code=429)
                )
                apply_security_headers(response, path)
                return response

            raw_body = await request.body()
            if len(raw_body) > 4096:
                response = JSONResponse({"detail": "Payload too large."}, status_code=413)
                apply_security_headers(response, path)
                return response

            provided = ""
            content_type = request.headers.get("content-type", "").lower()
            if "application/json" in content_type:
                try:
                    data = json.loads(raw_body.decode("utf-8"))
                    if isinstance(data, dict) and isinstance(data.get("password"), str):
                        provided = data["password"]
                except (UnicodeDecodeError, json.JSONDecodeError):
                    provided = ""
            else:
                parsed = parse_qs(raw_body.decode("utf-8", errors="ignore"), keep_blank_values=False)
                provided = (parsed.get("password") or [""])[0]

            if not provided or not hmac.compare_digest(
                provided.encode("utf-8"), password.encode("utf-8")
            ):
                record_failure(client_ip, now)
                response = (
                    JSONResponse({"detail": "Invalid password."}, status_code=401)
                    if wants_json
                    else HTMLResponse(_render_login_html("密码错误，请重试。"), status_code=401)
                )
                apply_security_headers(response, path)
                return response

            failures.pop(client_ip, None)
            response = (
                JSONResponse({"ok": True})
                if wants_json
                else RedirectResponse("/", status_code=303)
            )
            response.set_cookie(
                SERVER_AUTH_COOKIE,
                issue_cookie_value(),
                max_age=SERVER_AUTH_TTL_SECONDS,
                httponly=True,
                secure=is_https,
                samesite="lax",
                path="/",
            )
            apply_security_headers(response, path)
            return response

        authenticated = verify_cookie_value(request.cookies.get(SERVER_AUTH_COOKIE, ""))
        if not authenticated:
            if request.method != "GET" or path.startswith(_PROTECTED_NON_PAGE_PREFIXES):
                response = JSONResponse({"detail": "Authentication required."}, status_code=401)
            else:
                response = HTMLResponse(_render_login_html(), status_code=200)
            response.headers["Cache-Control"] = "no-store"
            apply_security_headers(response, path)
            return response

        origin = request.headers.get("origin", "").rstrip("/")
        if origin and request.method in _MUTATING_METHODS:
            host_header = request.headers.get("host", "").strip()
            expected_proto = "https" if is_https else request.url.scheme
            expected_origin = f"{expected_proto}://{host_header}" if host_header else ""
            if expected_origin and origin != expected_origin:
                response = JSONResponse({"detail": "请在 PaperLens 页面内操作。"}, status_code=403)
                apply_security_headers(response, path)
                return response

        if path.rstrip("/") == "/api/papers/open-local-path" or path.startswith("/api/zotero/"):
            response = JSONResponse(
                {"detail": "服务器模式下不支持读取服务端本地路径，请直接在浏览器上传 PDF。"},
                status_code=403,
            )
            apply_security_headers(response, path)
            return response

        response = await call_next(request)
        apply_security_headers(response, path)
        return response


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
