"""Push a PaperLens Markdown note to Zotero as a child note via the Zotero Web API v3.

The API key is used only for the outgoing request and is never logged or persisted.
"""

from __future__ import annotations

import re

import httpx


ZOTERO_API_BASE = "https://api.zotero.org"
ITEM_KEY_RE = re.compile(r"^[A-Z0-9]{8}$")


class ZoteroSyncError(Exception):
    """Raised when the Zotero Web API rejects or fails a note push."""


async def push_child_note(
    *,
    user_id: str,
    api_key: str,
    parent_item_key: str,
    note_html: str,
    timeout_s: float = 30.0,
) -> str:
    """Create a child note under ``parent_item_key`` and return the new note key."""
    user_id_clean = user_id.strip()
    parent_key_clean = parent_item_key.strip().upper()
    if not user_id_clean.isdigit():
        raise ZoteroSyncError("Zotero User ID 应为纯数字（见 zotero.org/settings/keys）。")
    if not ITEM_KEY_RE.match(parent_key_clean):
        raise ZoteroSyncError("Parent Item Key 应为 8 位大写字母或数字。")

    url = f"{ZOTERO_API_BASE}/users/{user_id_clean}/items"
    headers = {
        "Zotero-API-Key": api_key.strip(),
        "Zotero-API-Version": "3",
        "Content-Type": "application/json",
    }
    payload = [
        {
            "itemType": "note",
            "parentItem": parent_key_clean,
            "note": note_html,
            "tags": [{"tag": "PaperLens"}],
        }
    ]

    async with httpx.AsyncClient(timeout=timeout_s) as client:
        try:
            response = await client.post(url, headers=headers, json=payload)
        except httpx.HTTPError as exc:
            raise ZoteroSyncError(f"无法连接 Zotero Web API：{exc}") from exc

    if response.status_code in (401, 403):
        raise ZoteroSyncError("Zotero API Key 无效或没有该库的写入权限。")
    if response.status_code >= 400:
        raise ZoteroSyncError(f"Zotero Web API 返回 {response.status_code}：{response.text[:200]}")

    data = response.json()
    successful = data.get("successful") or {}
    first = successful.get("0")
    if first and first.get("key"):
        return str(first["key"])

    failed = data.get("failed") or {}
    failure = failed.get("0") or {}
    message = failure.get("message") or "未知错误"
    raise ZoteroSyncError(f"Zotero 拒绝创建笔记：{message}")
