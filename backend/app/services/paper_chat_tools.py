"""Read-only cross-library Function Calling tools for PaperLens companion chat."""
from __future__ import annotations

import asyncio
import json
import re
from dataclasses import dataclass
from typing import Any, Literal

from app.schemas import PaperSummary, SentenceItem
from app.services.academic_search import (
    AcademicSource,
    MAX_RESULTS_LIMIT,
    format_academic_results,
    search_academic_literature,
)
from app.storage import research
from app.storage.db import Database

MAX_TOOL_ROUNDS = 4
MAX_TOOL_CALLS_PER_ROUND = 4
MAX_TOOL_OUTPUT_CHARS = 6_000
MAX_PAGES_PER_READ = 4

ToolStatus = Literal["running", "done", "error"]

_SOURCE_LABELS: dict[str, str] = {
    "title": "标题",
    "sentence": "原文",
    "translation": "译文",
    "note": "笔记",
    "highlight": "高亮",
}

LIBRARY_READONLY_TOOLS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "list_library_papers",
            "description": (
                "列出用户 PaperLens 文库中的论文清单（含 paper_id、标题、页数、分组、标签与阅读状态）。"
                "当用户询问库里有哪些论文、或想找某篇论文来做跨论文对比时调用。"
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "可选，按标题、分组或标签关键词过滤（空格分隔多个词）。留空则列出最近论文。",
                    },
                    "limit": {
                        "type": "integer",
                        "description": "返回论文条数上限，默认 30，最大 60。",
                    },
                },
                "required": [],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_library",
            "description": (
                "在用户整个 PaperLens 文库中跨论文检索关键词，覆盖所有论文标题、英文原文、中文译文、个人笔记与历史高亮。"
                "用于寻找其他论文中的相关方法、实验数据、术语定义或个人笔记。"
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "必填，检索关键词（支持中英文，空格分隔多词）。建议使用简短精准的核心词。",
                    },
                    "scope": {
                        "type": "string",
                        "enum": ["all", "papers", "notes", "highlights"],
                        "description": "检索范围：all（全部，默认）、papers（仅论文标题与正文）、notes（仅个人笔记）、highlights（仅历史高亮）。",
                    },
                    "limit": {
                        "type": "integer",
                        "description": "返回命中条数上限，默认 15，最大 25。",
                    },
                },
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "read_paper_pages",
            "description": (
                "按页码范围精读指定论文的正文内容（支持读取文库中其他论文做对比，也支持读取当前超长论文未载入上下文的页码）。"
                "单次最多读取 4 页。"
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "paper_id": {
                        "type": "string",
                        "description": "目标论文的 paper_id（可先通过 list_library_papers 或 search_library 获取；读取当前论文可填 current）。",
                    },
                    "start_page": {
                        "type": "integer",
                        "description": "起始页码（从 1 开始）。",
                    },
                    "end_page": {
                        "type": "integer",
                        "description": "结束页码（含，单次最多跨越 4 页；留空则仅读取 start_page 这一页）。",
                    },
                    "include_translation": {
                        "type": "boolean",
                        "description": "是否附带中文译文，默认 false（仅返回英文原文以节省上下文）。",
                    },
                },
                "required": ["paper_id", "start_page"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "read_paper_notes",
            "description": (
                "纯只读查阅指定论文（默认当前论文）的个人 Markdown 笔记与高亮摘录/批注。"
                "当用户询问自己记过什么笔记、高亮了哪些重点或希望结合个人笔记总结时调用。"
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "paper_id": {
                        "type": "string",
                        "description": "目标论文的 paper_id，默认为 current（当前正在阅读的论文），也支持文库其他论文 ID。",
                    },
                    "include_highlights": {
                        "type": "boolean",
                        "description": "是否同时返回该论文的高亮摘录与批注，默认 true。",
                    },
                },
                "required": [],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_academic_web",
            "description": (
                "通过官方免费学术数据库（OpenAlex 与 arXiv）联网检索外部论文元数据与摘要。"
                "仅当用户询问参考文献详细信息、外部相关工作、最新研究进展或本地文库没有的论文时调用。"
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "必填，论文标题、作者+关键词、DOI 或 arXiv ID（如 2401.12345）。",
                    },
                    "source": {
                        "type": "string",
                        "enum": ["auto", "openalex", "arxiv"],
                        "description": "检索来源：auto（默认，arXiv ID 直查 arXiv，其余先查 OpenAlex 不足 3 条再补 arXiv）、openalex、arxiv。",
                    },
                    "limit": {
                        "type": "integer",
                        "description": "返回论文条数上限，默认 5，最大 8。",
                    },
                },
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_chat_history",
            "description": (
                "纯只读检索用户在 PaperLens 历史对话中讨论过的相关问答记录（默认排除当前会话已在活跃上下文里的消息，"
                "但可召回其他论文、当前论文的历史会话以及当前会话 /compact 压缩前的早期讨论）。"
                "仅当用户明确提及之前聊过的内容、跨论文/跨会话思路衔接或追溯被压缩前细节时调用。"
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "必填，要检索历史对话的主题词或关键词（空格分隔多词，如 'KL散度 推导'）。",
                    },
                    "scope": {
                        "type": "string",
                        "enum": ["all", "current_paper", "other_papers"],
                        "description": "检索范围：all（默认，全库历史会话）、current_paper（仅当前论文的历史讨论）、other_papers（仅其他论文的历史讨论）。",
                    },
                    "limit": {
                        "type": "integer",
                        "description": "返回命中条数上限，默认 8，最大 15。",
                    },
                },
                "required": ["query"],
            },
        },
    },
]

_HTML_COMMENT_RE = re.compile(r"<!--.*?-->", re.S)
_MD_DATA_IMAGE_RE = re.compile(
    r"!\[[^\]]*\]\(data:image/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+\)",
    re.I,
)
_RAW_DATA_IMAGE_RE = re.compile(
    r"data:image/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+",
    re.I,
)


def _sanitize_note_markdown(md: str) -> str:
    cleaned = _HTML_COMMENT_RE.sub("", md or "")
    cleaned = _MD_DATA_IMAGE_RE.sub("[附带截图]", cleaned)
    cleaned = _RAW_DATA_IMAGE_RE.sub("[附带截图]", cleaned)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned)
    return cleaned.strip()


def _table_exists(conn: Any, table_name: str) -> bool:
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=? LIMIT 1",
        (table_name,),
    ).fetchone()
    return row is not None


def _clean_text(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def _short_title(title: str, max_len: int = 26) -> str:
    cleaned = _clean_text(title)
    if len(cleaned) <= max_len:
        return cleaned
    return cleaned[: max_len - 1] + "…"


def _truncate_output(text: str, limit: int = MAX_TOOL_OUTPUT_CHARS) -> str:
    if len(text) <= limit:
        return text
    suffix = "\n…（工具返回超过 6000 字符上限已截断，请缩小页码范围或关键词继续检索）"
    keep = max(0, limit - len(suffix))
    return text[:keep].rstrip() + suffix


def _parse_int(value: Any, default: int) -> int:
    if isinstance(value, bool):
        return default
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return int(value)
    if isinstance(value, str):
        try:
            return int(value.strip())
        except ValueError:
            return default
    return default


@dataclass
class ToolExecResult:
    output: str
    done_label: str
    status: Literal["done", "error"] = "done"


class LibraryReadOnlyToolExecutor:
    """Executes the 6 read-only tools against PaperLens SQLite storage and official academic APIs."""

    def __init__(
        self,
        db: Database,
        *,
        current_paper_id: str,
        current_session_id: str | None = None,
        active_message_ids: set[str] | frozenset[str] | None = None,
    ) -> None:
        self.db = db
        self.current_paper_id = current_paper_id
        self.current_session_id = current_session_id
        self.active_message_ids: frozenset[str] = (
            frozenset(active_message_ids) if active_message_ids else frozenset()
        )
        self._title_cache: dict[str, str] = {}

    @staticmethod
    def parse_arguments(raw_arguments: str) -> tuple[dict[str, Any], str | None]:
        raw = (raw_arguments or "").strip()
        if not raw:
            return {}, None
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError as exc:
            return {}, f"工具参数不是合法 JSON（{exc.msg}），请修正参数格式后重试。"
        if not isinstance(parsed, dict):
            return {}, "工具参数必须是 JSON 对象（dict），请修正参数格式后重试。"
        return parsed, None

    def running_label(self, name: str, args: dict[str, Any]) -> str:
        if name == "list_library_papers":
            q = _clean_text(str(args.get("query") or ""))
            if q:
                return f"正在文库中查找「{_short_title(q, 20)}」相关论文…"
            return "正在浏览论文库清单…"
        if name == "search_library":
            q = _clean_text(str(args.get("query") or ""))
            if q:
                return f"正在跨库检索「{_short_title(q, 22)}」…"
            return "正在跨库检索论文与笔记…"
        if name == "read_paper_pages":
            pid = _clean_text(str(args.get("paper_id") or ""))
            sp = max(1, _parse_int(args.get("start_page"), 1))
            ep_val = args.get("end_page")
            ep = max(sp, _parse_int(ep_val, sp)) if ep_val is not None else sp
            ep = min(ep, sp + MAX_PAGES_PER_READ - 1)
            page_span = f"P.{sp}" if ep == sp else f"P.{sp}–P.{ep}"
            if not pid or pid.lower() == "current" or pid == self.current_paper_id:
                return f"正在翻阅当前论文 {page_span}…"
            cached = self._title_cache.get(pid)
            if cached:
                return f"正在翻阅《{_short_title(cached, 20)}》{page_span}…"
            return f"正在翻阅文库论文 {page_span}…"
        if name == "read_paper_notes":
            pid = _clean_text(str(args.get("paper_id") or ""))
            if not pid or pid.lower() == "current" or pid == self.current_paper_id:
                return "正在查阅当前论文的个人笔记与高亮…"
            cached = self._title_cache.get(pid)
            if cached:
                return f"正在查阅《{_short_title(cached, 20)}》的个人笔记与高亮…"
            return "正在查阅文库论文的个人笔记与高亮…"
        if name == "search_academic_web":
            q = _clean_text(str(args.get("query") or ""))
            if q:
                return f"正在检索外部学术文献「{_short_title(q, 22)}」…"
            return "正在检索外部学术文献…"
        if name == "search_chat_history":
            q = _clean_text(str(args.get("query") or ""))
            if q:
                return f"正在检索历史对话「{_short_title(q, 22)}」…"
            return "正在检索历史对话…"
        return f"正在执行工具 {name}…"

    def execute(self, name: str, raw_arguments: str) -> ToolExecResult:
        args, parse_err = self.parse_arguments(raw_arguments)
        if parse_err is not None:
            return ToolExecResult(
                output=parse_err,
                done_label=f"工具 {name} 参数解析失败",
                status="error",
            )
        if name == "list_library_papers":
            return self._exec_list_library_papers(args)
        if name == "search_library":
            return self._exec_search_library(args)
        if name == "read_paper_pages":
            return self._exec_read_paper_pages(args)
        if name == "read_paper_notes":
            return self._exec_read_paper_notes(args)
        if name == "search_chat_history":
            return self._exec_search_chat_history(args)
        if name == "search_academic_web":
            return ToolExecResult(
                output="search_academic_web 为异步联网工具，请通过 execute_async 调用。",
                done_label="外部学术检索需异步执行",
                status="error",
            )
        return ToolExecResult(
            output=(
                f"未知只读工具：{name}。可用工具仅限 "
                "list_library_papers、search_library、read_paper_pages、"
                "read_paper_notes、search_academic_web、search_chat_history。"
            ),
            done_label=f"未识别的工具 {name}",
            status="error",
        )

    async def execute_async(self, name: str, raw_arguments: str) -> ToolExecResult:
        args, parse_err = self.parse_arguments(raw_arguments)
        if parse_err is not None:
            return ToolExecResult(
                output=parse_err,
                done_label=f"工具 {name} 参数解析失败",
                status="error",
            )
        if name == "search_academic_web":
            return await self._exec_search_academic_web(args)
        return await asyncio.to_thread(self.execute, name, raw_arguments)

    def _exec_list_library_papers(self, args: dict[str, Any]) -> ToolExecResult:
        query = _clean_text(str(args.get("query") or ""))
        limit = max(1, min(60, _parse_int(args.get("limit"), 30)))

        papers = self.db.list_papers()
        for p in papers:
            self._title_cache[p.id] = p.title

        matched: list[PaperSummary] = papers
        if query:
            terms = [t.casefold() for t in re.split(r"\s+", query) if t]

            def haystack(p: PaperSummary) -> str:
                return " ".join(
                    [p.title, p.filename, p.group_name, " ".join(p.tags)]
                ).casefold()

            and_hits = [p for p in papers if all(t in haystack(p) for t in terms)]
            if and_hits or len(terms) <= 1:
                matched = and_hits
            else:
                scored = [
                    (sum(1 for t in terms if t in haystack(p)), p)
                    for p in papers
                ]
                scored = [(cnt, p) for cnt, p in scored if cnt > 0]
                scored.sort(key=lambda item: item[0], reverse=True)
                matched = [p for _, p in scored]

        if not matched:
            msg = (
                f"文库中未找到与「{query}」匹配的论文（文库共 {len(papers)} 篇）。可换用更短关键词或留空列出全部论文。"
                if query
                else "当前论文库为空。"
            )
            return ToolExecResult(
                output=msg,
                done_label=f"文库中未找到「{_short_title(query, 18)}」相关论文" if query else "论文库为空",
                status="done",
            )

        shown = matched[:limit]
        lines = [
            f"【文库论文清单（共匹配 {len(matched)} 篇，展示前 {len(shown)} 篇，文库总计 {len(papers)} 篇）】"
        ]
        for idx, p in enumerate(shown, start=1):
            cur_tag = " [当前论文]" if p.id == self.current_paper_id else ""
            meta_parts = [f"paper_id: {p.id}", f"{p.page_count}页"]
            if p.group_name:
                meta_parts.append(f"分组: {p.group_name}")
            if p.tags:
                meta_parts.append("标签: " + ", ".join(p.tags[:6]))
            meta_parts.append(f"状态: {p.reading_status}")
            lines.append(f"{idx}.{cur_tag} 《{p.title}》 | " + " | ".join(meta_parts))

        done_label = (
            f"文库中找到 {len(matched)} 篇「{_short_title(query, 16)}」相关论文"
            if query
            else f"已浏览文库清单（共 {len(papers)} 篇）"
        )
        return ToolExecResult(
            output=_truncate_output("\n".join(lines)),
            done_label=done_label,
            status="done",
        )

    def _exec_search_library(self, args: dict[str, Any]) -> ToolExecResult:
        query = _clean_text(str(args.get("query") or ""))
        if not query:
            return ToolExecResult(
                output="参数 query 不能为空，请提供要检索的关键词。",
                done_label="跨库检索缺少关键词",
                status="error",
            )

        raw_scope = _clean_text(str(args.get("scope") or "all")).lower()
        scope: Literal["all", "papers", "notes", "highlights"] = (
            raw_scope
            if raw_scope in ("all", "papers", "notes", "highlights")
            else "all"
        )  # type: ignore[assignment]
        limit = max(1, min(25, _parse_int(args.get("limit"), 15)))

        res = research.search_library(self.db, query, scope=scope, limit=limit)
        for hit in res.hits:
            self._title_cache[hit.paper_id] = hit.paper_title

        if res.total == 0 or not res.hits:
            return ToolExecResult(
                output=(
                    f"跨库检索「{query}」（范围：{scope}）未找到匹配片段。"
                    "建议尝试更核心的英文术语、缩写或拆分关键词重新检索。"
                ),
                done_label=f"跨库检索「{_short_title(query, 18)}」无命中",
                status="done",
            )

        lines = [
            f"【跨库检索结果：关键词「{query}」，范围：{scope}，共命中 {res.paper_count} 篇论文 / {res.total} 处，展示前 {len(res.hits)} 处】"
        ]
        for idx, hit in enumerate(res.hits, start=1):
            cur_tag = " [当前论文]" if hit.paper_id == self.current_paper_id else ""
            src_label = _SOURCE_LABELS.get(hit.source, hit.source)
            lines.append(
                f"{idx}. 《{hit.paper_title}》{cur_tag} (paper_id: {hit.paper_id}) | {src_label} | P.{hit.page_num}"
            )
            lines.append(f"   片段：{_clean_text(hit.snippet)}")
            sec = _clean_text(hit.secondary)
            if sec:
                lines.append(f"   对照：{sec}")

        return ToolExecResult(
            output=_truncate_output("\n".join(lines)),
            done_label=f"跨库检索「{_short_title(query, 16)}」命中 {res.paper_count} 篇共 {len(res.hits)} 处",
            status="done",
        )

    def _resolve_paper_for_read(self, raw_paper_id: str) -> tuple[PaperSummary | None, str | None]:
        pid = _clean_text(raw_paper_id)
        if not pid or pid.lower() == "current":
            pid = self.current_paper_id

        summary = self.db.get_paper_summary(pid)
        if summary is not None:
            return summary, None

        # Safe read-only fallback: match unique title/filename substring if model passed a title
        papers = self.db.list_papers()
        for p in papers:
            self._title_cache[p.id] = p.title
        pid_cf = pid.casefold()
        candidates = [
            p for p in papers
            if pid_cf in p.title.casefold() or pid_cf in p.filename.casefold()
        ]
        if len(candidates) == 1:
            return candidates[0], None
        if len(candidates) > 1:
            opts = "\n".join(
                f"- 《{p.title}》 | paper_id: {p.id} | {p.page_count}页"
                for p in candidates[:8]
            )
            return None, (
                f"参数 paper_id=「{pid}」匹配到多篇论文，请使用下方精确的 paper_id 重新调用 read_paper_pages：\n{opts}"
            )
        return None, (
            f"未找到 paper_id=「{pid}」对应的论文。请先调用 list_library_papers 或 search_library 获取准确的 paper_id。"
        )

    def _exec_read_paper_pages(self, args: dict[str, Any]) -> ToolExecResult:
        raw_pid = str(args.get("paper_id") or "")
        summary, resolve_err = self._resolve_paper_for_read(raw_pid)
        if summary is None:
            is_multi = resolve_err is not None and "匹配到多篇论文" in resolve_err
            return ToolExecResult(
                output=resolve_err or "未找到指定论文。",
                done_label="需确认精确论文 ID" if is_multi else "未找到指定论文",
                status="done" if is_multi else "error",
            )

        self._title_cache[summary.id] = summary.title
        total_pages = max(1, summary.page_count)
        sp = max(1, min(total_pages, _parse_int(args.get("start_page"), 1)))
        ep_raw = args.get("end_page")
        ep = max(sp, min(total_pages, _parse_int(ep_raw, sp))) if ep_raw is not None else sp
        clamped_note = ""
        if ep - sp + 1 > MAX_PAGES_PER_READ:
            ep = sp + MAX_PAGES_PER_READ - 1
            clamped_note = f"（单次最多读取 {MAX_PAGES_PER_READ} 页，已自动截取 P.{sp}–P.{ep}）"
        include_tr = bool(args.get("include_translation", False))

        body_sents = self.db.body_sentences(summary.id)
        selected = [s for s in body_sents if sp <= s.page_num <= ep]
        if not selected:
            # Fallback to full sentence list (e.g., if user asks to inspect References pages)
            all_sents = self.db.list_sentences(summary.id)
            selected = [s for s in all_sents if sp <= s.page_num <= ep]

        page_span = f"P.{sp}" if ep == sp else f"P.{sp}–P.{ep}"
        cur_tag = " [当前论文]" if summary.id == self.current_paper_id else ""

        if not selected:
            return ToolExecResult(
                output=(
                    f"【只读资料：《{summary.title}》{cur_tag} (paper_id: {summary.id}, 共 {total_pages} 页) {page_span}】\n"
                    "该页码范围内未提取到文本句子（可能为纯图页或扫描件）。"
                ),
                done_label=f"《{_short_title(summary.title, 18)}》{page_span} 无文本层",
                status="done",
            )

        by_page: dict[int, list[SentenceItem]] = {}
        for s in selected:
            by_page.setdefault(s.page_num, []).append(s)

        lines = [
            f"【只读资料：《{summary.title}》{cur_tag} (paper_id: {summary.id}, 共 {total_pages} 页) {page_span}{clamped_note}】"
        ]
        for p_num in sorted(by_page.keys()):
            lines.append(f"=== Page {p_num} ===")
            for s in by_page[p_num]:
                src = _clean_text(s.source_text)
                if not src:
                    continue
                lines.append(f"[P.{p_num} · {s.seq_id}] {src}")
                if include_tr and s.translated_text:
                    tr = _clean_text(s.translated_text)
                    if tr:
                        lines.append(f"  译：{tr}")

        return ToolExecResult(
            output=_truncate_output("\n".join(lines)),
            done_label=f"已翻阅《{_short_title(summary.title, 18)}》{page_span}",
            status="done",
        )

    def _exec_read_paper_notes(self, args: dict[str, Any]) -> ToolExecResult:
        raw_pid = str(args.get("paper_id") or "current")
        summary, resolve_err = self._resolve_paper_for_read(raw_pid)
        if summary is None:
            is_multi = resolve_err is not None and "匹配到多篇论文" in resolve_err
            return ToolExecResult(
                output=resolve_err or "未找到指定论文。",
                done_label="需确认精确论文 ID" if is_multi else "未找到指定论文",
                status="done" if is_multi else "error",
            )

        self._title_cache[summary.id] = summary.title
        include_highlights = bool(args.get("include_highlights", True))

        note_md = ""
        note_updated_at = ""
        highlight_rows: list[Any] = []
        # Strictly read-only SQLite queries: never call db.get_note(), which may insert a row on miss.
        with self.db.connect() as conn:
            if _table_exists(conn, "notes"):
                row = conn.execute(
                    "SELECT content_md, updated_at FROM notes WHERE paper_id = ?",
                    (summary.id,),
                ).fetchone()
                if row is not None:
                    note_md = _sanitize_note_markdown(str(row["content_md"] or ""))
                    note_updated_at = str(row["updated_at"] or "")
            if include_highlights and _table_exists(conn, "paper_highlights"):
                highlight_rows = conn.execute(
                    """
                    SELECT page_num, color, COALESCE(quote_text, '') AS quote_text,
                           COALESCE(note_text, '') AS note_text
                    FROM paper_highlights
                    WHERE paper_id = ?
                    ORDER BY page_num, created_at, id
                    """,
                    (summary.id,),
                ).fetchall()

        hl_count = len(highlight_rows)
        cur_tag = " [当前论文]" if summary.id == self.current_paper_id else ""
        if not note_md and hl_count == 0:
            msg = (
                f"【只读笔记与高亮：《{summary.title}》{cur_tag} (paper_id: {summary.id})】\n"
                "该论文暂无个人笔记与高亮记录。"
                if include_highlights
                else f"【只读笔记：《{summary.title}》{cur_tag} (paper_id: {summary.id})】\n"
                "该论文暂无个人笔记记录。"
            )
            return ToolExecResult(
                output=msg,
                done_label="该论文暂无个人笔记与高亮" if include_highlights else "该论文暂无个人笔记",
                status="done",
            )

        lines = [
            f"【只读个人笔记与高亮：《{summary.title}》{cur_tag} (paper_id: {summary.id})】"
        ]
        if note_md:
            ts_note = f"（更新于 {note_updated_at}）" if note_updated_at else ""
            lines.append(f"=== 个人笔记{ts_note} ===")
            lines.append(note_md)
        else:
            lines.append("=== 个人笔记 ===\n（暂无正文笔记）")

        if include_highlights:
            lines.append(f"=== 高亮摘录与批注（共 {hl_count} 条） ===")
            if hl_count == 0:
                lines.append("（暂无高亮记录）")
            else:
                for idx, hrow in enumerate(highlight_rows, start=1):
                    page_num = int(hrow["page_num"])
                    color = str(hrow["color"] or "yellow")
                    quote = _clean_text(_sanitize_note_markdown(str(hrow["quote_text"] or "")))
                    hnote = _clean_text(_sanitize_note_markdown(str(hrow["note_text"] or "")))
                    entry = f"{idx}. [P.{page_num} · {color}]"
                    if quote:
                        entry += f" 摘录：{quote[:400]}"
                    if hnote:
                        entry += f" | 批注：{hnote[:300]}"
                    lines.append(entry)

        if include_highlights:
            done_label = f"已读取个人笔记与 {hl_count} 条高亮"
        else:
            done_label = "已读取个人笔记"
        return ToolExecResult(
            output=_truncate_output("\n".join(lines)),
            done_label=done_label,
            status="done",
        )

    async def _exec_search_academic_web(self, args: dict[str, Any]) -> ToolExecResult:
        query = _clean_text(str(args.get("query") or ""))
        if not query:
            return ToolExecResult(
                output="参数 query 不能为空，请提供论文标题、作者关键词、DOI 或 arXiv ID。",
                done_label="外部学术检索缺少关键词",
                status="error",
            )
        raw_source = _clean_text(str(args.get("source") or "auto")).lower()
        source: AcademicSource = (
            raw_source if raw_source in ("auto", "openalex", "arxiv") else "auto"
        )  # type: ignore[assignment]
        limit = max(1, min(MAX_RESULTS_LIMIT, _parse_int(args.get("limit"), 5)))

        res = await search_academic_literature(query, source=source, limit=limit)
        formatted = format_academic_results(res)
        count = len(res.papers)
        if count > 0:
            done_label = f"已检索到 {count} 篇外部学术文献"
            status: Literal["done", "error"] = "done"
        elif res.errors:
            done_label = "外部学术检索暂不可用"
            status = "error"
        else:
            done_label = "未检索到匹配的外部学术文献"
            status = "done"
        return ToolExecResult(
            output=_truncate_output(formatted),
            done_label=done_label,
            status=status,
        )

    @staticmethod
    def _extract_attachment_quotes(attachments_json: str) -> str:
        raw = (attachments_json or "").strip()
        if not raw or raw == "[]":
            return ""
        try:
            items = json.loads(raw)
        except json.JSONDecodeError:
            return ""
        if not isinstance(items, list):
            return ""
        quotes: list[str] = []
        for item in items:
            if not isinstance(item, dict):
                continue
            qt = _clean_text(str(item.get("quote_text") or ""))
            if qt:
                quotes.append(qt[:200])
        return " | ".join(quotes)

    @staticmethod
    def _snippet_around(text: str, terms: list[str], *, max_len: int = 320) -> str:
        compact = _clean_text(text)
        if not compact:
            return ""
        if len(compact) <= max_len:
            return compact
        folded = compact.casefold()
        pos = -1
        for term in terms:
            idx = folded.find(term)
            if idx >= 0 and (pos < 0 or idx < pos):
                pos = idx
        if pos < 0:
            return compact[: max_len - 1].rstrip() + "…"
        before = max(40, max_len // 3)
        start = max(0, pos - before)
        end = min(len(compact), start + max_len)
        if end - start < max_len:
            start = max(0, end - max_len)
        prefix = "…" if start > 0 else ""
        suffix = "…" if end < len(compact) else ""
        return f"{prefix}{compact[start:end].strip()}{suffix}"

    def _exec_search_chat_history(self, args: dict[str, Any]) -> ToolExecResult:
        query = _clean_text(str(args.get("query") or ""))
        if not query:
            return ToolExecResult(
                output="参数 query 不能为空，请提供要检索历史对话的关键词或主题。",
                done_label="历史对话检索缺少关键词",
                status="error",
            )
        raw_scope = _clean_text(str(args.get("scope") or "all")).lower()
        scope = raw_scope if raw_scope in ("all", "current_paper", "other_papers") else "all"
        limit = max(1, min(15, _parse_int(args.get("limit"), 8)))
        terms = [t.casefold() for t in re.split(r"\s+", query) if t][:8]

        scope_label = {
            "all": "全库历史会话",
            "current_paper": "当前论文历史讨论",
            "other_papers": "其他论文历史讨论",
        }[scope]

        with self.db.connect() as conn:
            if not (
                _table_exists(conn, "paper_chat_messages")
                and _table_exists(conn, "paper_chat_sessions")
            ):
                return ToolExecResult(
                    output="当前论文库尚未记录任何历史对话。",
                    done_label="历史对话中未找到相关讨论",
                    status="done",
                )

            where_parts = ["m.role IN ('user', 'assistant')"]
            params: list[Any] = []
            if scope == "current_paper":
                where_parts.append("m.paper_id = ?")
                params.append(self.current_paper_id)
            elif scope == "other_papers":
                where_parts.append("m.paper_id != ?")
                params.append(self.current_paper_id)

            sql = f"""
                SELECT
                    m.id, m.session_id, m.paper_id, m.role, m.content,
                    m.attachments_json, m.created_at,
                    s.title AS session_title,
                    p.title AS paper_title
                FROM paper_chat_messages m
                JOIN paper_chat_sessions s ON s.id = m.session_id
                JOIN papers p ON p.id = m.paper_id
                WHERE {' AND '.join(where_parts)}
                ORDER BY m.created_at DESC
                LIMIT 1500
            """
            rows = conn.execute(sql, params).fetchall()

            candidates: list[tuple[int, int, Any, str]] = []
            for idx, row in enumerate(rows):
                msg_id = str(row["id"])
                sess_id = str(row["session_id"])
                if self.active_message_ids:
                    if msg_id in self.active_message_ids:
                        continue
                elif self.current_session_id and sess_id == self.current_session_id:
                    continue

                body_text = _sanitize_note_markdown(str(row["content"] or ""))
                quote_text = self._extract_attachment_quotes(str(row["attachments_json"] or ""))
                combined = body_text
                if quote_text:
                    combined = f"{body_text}\n[附带圈选摘录：{quote_text}]" if body_text else f"[附带圈选摘录：{quote_text}]"
                if not combined.strip():
                    continue

                haystack = f"{row['session_title'] or ''} {combined}".casefold()
                matched_cnt = sum(1 for t in terms if t in haystack)
                if matched_cnt == 0:
                    continue
                candidates.append((matched_cnt, -idx, row, combined))

            if not candidates:
                return ToolExecResult(
                    output=(
                        f"在{scope_label}中未找到与「{query}」相关的历史对话（已自动跳过当前活跃对话轮次）。"
                        "可尝试换用更短关键词或切换 scope='all'。"
                    ),
                    done_label=f"历史对话中未找到与「{_short_title(query, 16)}」相关的讨论",
                    status="done",
                )

            and_hits = [item for item in candidates if item[0] == len(terms)]
            ranked = and_hits if and_hits else sorted(
                candidates, key=lambda x: (x[0], x[1]), reverse=True
            )
            selected = ranked[:limit]

            # Fetch paired neighbor messages for the matched sessions (strictly read-only)
            session_ids = sorted({str(item[2]["session_id"]) for item in selected})
            session_msgs: dict[str, list[tuple[str, str, str]]] = {}
            if session_ids:
                placeholders = ",".join("?" for _ in session_ids)
                pair_rows = conn.execute(
                    f"""
                    SELECT id, session_id, role, content
                    FROM paper_chat_messages
                    WHERE session_id IN ({placeholders})
                      AND role IN ('user', 'assistant')
                    ORDER BY created_at ASC
                    """,
                    session_ids,
                ).fetchall()
                for prow in pair_rows:
                    sid = str(prow["session_id"])
                    session_msgs.setdefault(sid, []).append(
                        (
                            str(prow["id"]),
                            str(prow["role"]),
                            _sanitize_note_markdown(str(prow["content"] or "")),
                        )
                    )

        lines = [
            f"在{scope_label}中找到 {len(selected)} 条与「{query}」相关的历史讨论"
            "（仅作回顾参考，关键论文细节与结论仍请以原文为准）："
        ]
        for rank, (_, _, row, combined) in enumerate(selected, start=1):
            pid = str(row["paper_id"])
            ptitle = str(row["paper_title"] or pid)
            self._title_cache[pid] = ptitle
            origin = "当前论文" if pid == self.current_paper_id else "文库他篇"
            stitle = _short_title(str(row["session_title"] or "未命名会话"), 28)
            date_str = str(row["created_at"] or "")[:10]
            role = str(row["role"])
            role_zh = "用户提问" if role == "user" else "AI 回答"
            snippet = self._snippet_around(combined, terms, max_len=320)

            lines.append(
                f"{rank}. 《{ptitle}》（{origin}）| paper_id={pid} | 会话「{stitle}」| {date_str}"
            )
            lines.append(f"   [{role_zh}] {snippet}")

            # Attach adjacent turn context if available and not in active window
            sid = str(row["session_id"])
            mid = str(row["id"])
            seq = session_msgs.get(sid, [])
            for i, (m_id, _m_role, _m_txt) in enumerate(seq):
                if m_id != mid:
                    continue
                if role == "user" and i + 1 < len(seq):
                    n_id, n_role, n_txt = seq[i + 1]
                    if n_role == "assistant" and n_txt.strip() and n_id not in self.active_message_ids:
                        lines.append(
                            f"   [当时回答摘要] {_clean_text(n_txt)[:240]}{'…' if len(_clean_text(n_txt)) > 240 else ''}"
                        )
                elif role == "assistant" and i - 1 >= 0:
                    p_id, p_role, p_txt = seq[i - 1]
                    if p_role == "user" and p_txt.strip() and p_id not in self.active_message_ids:
                        lines.append(
                            f"   [对应提问] {_clean_text(p_txt)[:140]}{'…' if len(_clean_text(p_txt)) > 140 else ''}"
                        )
                break

        return ToolExecResult(
            output=_truncate_output("\n".join(lines)),
            done_label=f"已检索历史对话，找到 {len(selected)} 条相关讨论",
            status="done",
        )

