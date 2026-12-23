"""Zero-token Obsidian / Markdown study archive exporter for PaperLens."""

from __future__ import annotations

import json
import re
import unicodedata
from datetime import datetime, timezone
from pathlib import Path

from app.research_models import (
    ArchiveExportStats,
    HighlightItem,
    PaperArchiveExportResponse,
    PaperDigestResponse,
    PaperSymbolsResponse,
)
from app.schemas import (
    BlockItem,
    OutlineItem,
    PageSize,
    PaperReferencesResponse,
    PaperSummary,
    SentenceItem,
)

_HIGHLIGHT_COLOR_LABELS: dict[str, str] = {
    "yellow": "重点",
    "green": "方法",
    "blue": "公式",
    "red": "疑问",
}

_HL_COMMENT_RE = re.compile(r"[ \t]*<!--\s*hl:[^>]*-->", re.IGNORECASE)
_ILLEGAL_FILENAME_CHARS_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]+')
_TOKEN_RE = re.compile(r"[a-z0-9]+|[\u4e00-\u9fff]")


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _clean_ws(text: str | None) -> str:
    """Collapse whitespace while preserving CJK full-width punctuation."""
    return re.sub(r"\s+", " ", text or "").strip()


def _clean_caption(display_label: str, caption: str | None, limit: int = 180) -> str:
    cleaned = _clean_ws(caption)
    if not cleaned:
        return ""
    if display_label:
        pattern = re.compile(
            rf"^{re.escape(display_label)}\s*[.:|｜\-–—、]?\s*",
            re.IGNORECASE,
        )
        stripped = pattern.sub("", cleaned).strip()
        if stripped:
            cleaned = stripped
    return _trim(cleaned, limit)


def _trim(text: str | None, limit: int) -> str:
    cleaned = _clean_ws(text)
    if len(cleaned) <= limit:
        return cleaned
    return cleaned[: limit - 1].rstrip() + "…"


def _yaml_scalar(value: str) -> str:
    cleaned = _clean_ws(value)
    return json.dumps(cleaned, ensure_ascii=False)


def _escape_md_cell(value: str | None) -> str:
    cleaned = _clean_ws(value)
    if not cleaned:
        return "—"
    return cleaned.replace("|", "\\|")


def _sanitize_archive_slug(paper: PaperSummary, *, max_len: int = 48) -> str:
    raw = (paper.title or "").strip() or Path(paper.filename or "").stem
    normalized = unicodedata.normalize("NFKC", raw)
    cleaned = _ILLEGAL_FILENAME_CHARS_RE.sub(" ", normalized)
    cleaned = re.sub(r"[\s_]+", "-", cleaned)
    cleaned = re.sub(r"-{2,}", "-", cleaned).strip("-. ")
    if not cleaned:
        cleaned = re.sub(r"[^A-Za-z0-9_-]+", "", paper.id)[:12] or "paper"
    if len(cleaned) > max_len:
        cut = cleaned[:max_len]
        last_sep = cut.rfind("-")
        if last_sep >= max_len // 2:
            cut = cut[:last_sep]
        cleaned = cut.rstrip("-. ")
    return cleaned or "paper"


def _strip_highlight_comments(note_md: str) -> str:
    """Strip internal <!-- hl:... --> anchor comments while keeping user Markdown intact."""
    if not note_md:
        return ""
    cleaned_lines: list[str] = []
    for line in note_md.splitlines():
        without_anchor = _HL_COMMENT_RE.sub("", line).rstrip()
        cleaned_lines.append(without_anchor)
    joined = "\n".join(cleaned_lines)
    joined = re.sub(r"\n{3,}", "\n\n", joined)
    return joined.strip()


def _tokenize_for_match(text: str) -> set[str]:
    return set(_TOKEN_RE.findall(_clean_ws(text).lower()))


def _find_matching_translation(
    hl: HighlightItem,
    sentences_by_block: dict[str, list[SentenceItem]],
    sentences_by_page: dict[int, list[SentenceItem]],
) -> str:
    """Find the best matching Chinese translation on the highlight's block/page (0-token)."""
    quote_norm = _clean_ws(hl.quote_text).lower()
    quote_tokens = _tokenize_for_match(quote_norm) if quote_norm else set()

    def _pick_from_pool(pool: list[SentenceItem]) -> str:
        translated_pool = [s for s in pool if s.translated_text and s.translated_text.strip()]
        if not translated_pool:
            return ""
        if not quote_norm:
            return _clean_ws(translated_pool[0].translated_text)

        # 1. Direct substring containment (single or multi-sentence span)
        contained: list[SentenceItem] = []
        for s in translated_pool:
            src_norm = _clean_ws(s.source_text).lower()
            if not src_norm:
                continue
            if quote_norm in src_norm:
                return _clean_ws(s.translated_text)
            if len(src_norm) >= 12 and src_norm in quote_norm:
                contained.append(s)
        if contained:
            return " ".join(_clean_ws(s.translated_text) for s in contained[:3])

        # 2. Token overlap scoring
        if not quote_tokens:
            return ""
        best_sent: SentenceItem | None = None
        best_score = 0.0
        for s in translated_pool:
            s_tokens = _tokenize_for_match(s.source_text)
            if not s_tokens:
                continue
            shared = len(quote_tokens & s_tokens)
            if shared < 2 and len(quote_tokens) >= 3:
                continue
            containment = shared / max(1, min(len(quote_tokens), len(s_tokens)))
            jaccard = shared / max(1, len(quote_tokens | s_tokens))
            score = containment * 0.7 + jaccard * 0.3
            if score > best_score:
                best_score = score
                best_sent = s
        if best_sent is not None and best_score >= 0.42:
            return _clean_ws(best_sent.translated_text)
        return ""

    if hl.block_id and hl.block_id in sentences_by_block:
        matched = _pick_from_pool(sentences_by_block[hl.block_id])
        if matched:
            return matched

    return _pick_from_pool(sentences_by_page.get(hl.page_num, []))


def _group_highlights_by_section(
    highlights: list[HighlightItem],
    outline: list[OutlineItem],
    blocks: list[BlockItem],
    sentences: list[SentenceItem],
    page_sizes: dict[str, PageSize] | None = None,
) -> list[tuple[str, list[HighlightItem]]]:
    """Group highlights under their nearest preceding outline section."""
    if not highlights:
        return []

    ordered_highlights = sorted(
        highlights,
        key=lambda h: (h.page_num, h.rects[0][1] if h.rects else 0.0, h.created_at, h.id),
    )
    if not outline:
        return [("全文摘录", ordered_highlights)]

    block_by_id = {b.id: b for b in blocks}
    page_max_y: dict[int, float] = {}
    for blk in blocks:
        if len(blk.bbox) >= 4:
            page_max_y[blk.page_num] = max(page_max_y.get(blk.page_num, 0.0), float(blk.bbox[3]))

    def _page_height(page_num: int) -> float:
        if page_sizes:
            ps = page_sizes.get(str(page_num))
            if ps is not None and ps.height > 0:
                return float(ps.height)
        return max(792.0, page_max_y.get(page_num, 792.0))

    def _block_y0_norm(blk: BlockItem) -> float:
        if len(blk.bbox) >= 4:
            return max(0.0, min(1.0, float(blk.bbox[1]) / _page_height(blk.page_num)))
        return 0.0

    # Anchor every outline section with (page_num, y0_norm, block_index, title)
    section_anchors: list[tuple[int, float, int, str]] = []
    for item in outline:
        blk = block_by_id.get(item.block_id) if item.block_id else None
        if blk is not None:
            section_anchors.append((blk.page_num, _block_y0_norm(blk), blk.block_index, item.title))
        else:
            section_anchors.append((item.page_num, 0.0, -1, item.title))
    section_anchors.sort(key=lambda a: (a[0], a[1], a[2]))

    # Index sentences by page for quote->block fallback when block_id is absent
    sents_by_page: dict[int, list[SentenceItem]] = {}
    for s in sentences:
        sents_by_page.setdefault(s.page_num, []).append(s)

    def _highlight_pos(hl: HighlightItem) -> tuple[int, float, int]:
        if hl.block_id and hl.block_id in block_by_id:
            blk = block_by_id[hl.block_id]
            return (blk.page_num, _block_y0_norm(blk), blk.block_index)
        if hl.rects:
            y0 = min(r[1] for r in hl.rects)
            return (hl.page_num, y0, 10**6)
        quote_norm = _clean_ws(hl.quote_text).lower()
        if quote_norm:
            for s in sents_by_page.get(hl.page_num, []):
                if quote_norm in _clean_ws(s.source_text).lower() and s.block_id in block_by_id:
                    blk = block_by_id[s.block_id]
                    return (blk.page_num, _block_y0_norm(blk), blk.block_index)
        return (hl.page_num, 1.0, 10**6)

    unassigned_label = "未分章节 / 文首摘录"
    grouped: dict[str, list[HighlightItem]] = {}
    section_order: list[str] = [unassigned_label]
    for _, _, _, title in section_anchors:
        if title not in section_order:
            section_order.append(title)

    for hl in ordered_highlights:
        h_page, h_y, h_bidx = _highlight_pos(hl)
        matched_section = unassigned_label
        for s_page, s_y, s_bidx, s_title in section_anchors:
            if s_page < h_page:
                matched_section = s_title
            elif s_page == h_page:
                if s_bidx >= 0 and h_bidx < 10**6:
                    if s_bidx <= h_bidx:
                        matched_section = s_title
                elif s_y <= h_y + 0.02:
                    matched_section = s_title
            else:
                break
        grouped.setdefault(matched_section, []).append(hl)

    return [(title, grouped[title]) for title in section_order if title in grouped]


def build_paper_archive_markdown(
    *,
    paper: PaperSummary,
    blocks: list[BlockItem],
    sentences: list[SentenceItem],
    note_md: str,
    highlights: list[HighlightItem],
    outline: list[OutlineItem],
    references: PaperReferencesResponse | None,
    symbols: PaperSymbolsResponse | None,
    digest: PaperDigestResponse | None,
    page_sizes: dict[str, PageSize] | None = None,
) -> PaperArchiveExportResponse:
    """Assemble a complete, Obsidian-compatible Markdown study archive (0 Token)."""
    exported_at = _utc_now_iso()
    slug = _sanitize_archive_slug(paper)
    filename = f"{slug}-PaperLens-精读归档.md"

    # 1. YAML Frontmatter
    fm_lines = [
        "---",
        f"title: {_yaml_scalar(paper.title)}",
        f"paper_id: {_yaml_scalar(paper.id)}",
        f"source_file: {_yaml_scalar(paper.filename)}",
        f"pages: {paper.page_count}",
        f"reading_status: {_yaml_scalar(paper.reading_status)}",
        f"group: {_yaml_scalar(paper.group_name)}",
    ]
    if paper.tags:
        fm_lines.append("tags:")
        for tag in paper.tags:
            if tag.strip():
                fm_lines.append(f"  - {_yaml_scalar(tag)}")
    else:
        fm_lines.append("tags: []")
    fm_lines.extend(
        [
            f"translated_sentences: {paper.translated_sentences}",
            f"total_sentences: {paper.total_sentences}",
            f"exported_at: {_yaml_scalar(exported_at)}",
            "tool: PaperLens",
            "---",
        ]
    )

    parts: list[str] = ["\n".join(fm_lines), f"# {_clean_ws(paper.title) or paper.filename}"]

    # 2. 30-Second Structured Digest
    has_digest = bool(digest and (digest.one_liner or any(s.bullets for s in digest.sections)))
    digest_lines = ["## 30 秒结构化速览"]
    if digest is not None and has_digest:
        if digest.one_liner:
            digest_lines.append("")
            digest_lines.append(f"> **一句话速览**：{_clean_ws(digest.one_liner)}")
        for sec in digest.sections:
            digest_lines.append("")
            digest_lines.append(f"### {sec.title}")
            if not sec.bullets:
                digest_lines.append("- （暂未提取到相关句段）")
                continue
            for bullet in sec.bullets:
                anchor = ""
                if bullet.page_num is not None and bullet.seq_id:
                    anchor = f" [P.{bullet.page_num} · {bullet.seq_id}]"
                elif bullet.page_num is not None:
                    anchor = f" [P.{bullet.page_num}]"
                digest_lines.append(f"- {_clean_ws(bullet.text)}{anchor}")
    else:
        digest_lines.append("")
        digest_lines.append("暂无结构化速览内容。")
    parts.append("\n".join(digest_lines))

    # 3. Highlights grouped by outline section
    sentences_by_block: dict[str, list[SentenceItem]] = {}
    sentences_by_page: dict[int, list[SentenceItem]] = {}
    for sent in sentences:
        sentences_by_block.setdefault(sent.block_id, []).append(sent)
        sentences_by_page.setdefault(sent.page_num, []).append(sent)

    hl_lines = ["## 荧光高亮摘录（按章节）"]
    grouped_hls = _group_highlights_by_section(
        highlights, outline, blocks, sentences, page_sizes=page_sizes
    )
    if not grouped_hls:
        hl_lines.append("")
        hl_lines.append("暂无荧光高亮摘录。")
    else:
        for sec_title, sec_hls in grouped_hls:
            hl_lines.append("")
            hl_lines.append(f"### {_clean_ws(sec_title)}")
            for hl in sec_hls:
                color_label = _HIGHLIGHT_COLOR_LABELS.get(hl.color, "重点")
                hl_lines.append("")
                hl_lines.append(f"- **[{color_label} · P.{hl.page_num}]**")
                quote = _clean_ws(hl.quote_text)
                if quote:
                    hl_lines.append(f"  > {quote}")
                matched_zh = _find_matching_translation(hl, sentences_by_block, sentences_by_page)
                if matched_zh:
                    hl_lines.append(f"  - **对应译文**：{matched_zh}")
                note_text = _clean_ws(hl.note_text)
                if note_text:
                    hl_lines.append(f"  - **批注**：{note_text}")
    parts.append("\n".join(hl_lines))

    # 4. Personal Notes (strip internal <!-- hl:... --> comments)
    cleaned_notes = _strip_highlight_comments(note_md)
    has_notes = bool(cleaned_notes)
    note_lines = ["## 研读速记与个人笔记", ""]
    note_lines.append(cleaned_notes if has_notes else "暂无研读速记与个人笔记。")
    parts.append("\n".join(note_lines))

    # 5. Figures, Tables & Equations Index
    figures = references.figures if references else []
    equations = references.equations if references else []
    idx_lines = ["## 关键图表与公式索引"]
    if not figures and not equations:
        idx_lines.append("")
        idx_lines.append("暂未识别到编号图表或公式。")
    else:
        if figures:
            idx_lines.append("")
            idx_lines.append("### 图表（Figures & Tables）")
            for fig in figures:
                caption = _clean_caption(fig.display_label, fig.caption, 180)
                suffix = f"：{caption}" if caption else ""
                idx_lines.append(f"- **{fig.display_label}** (P.{fig.page_num}){suffix}")
        if equations:
            idx_lines.append("")
            idx_lines.append("### 公式（Equations）")
            for eq in equations:
                eq_text = _trim(eq.text, 120).replace("`", "'")
                suffix = f"：`{eq_text}`" if eq_text else ""
                idx_lines.append(f"- **{eq.display_label}** (P.{eq.page_num}){suffix}")
    parts.append("\n".join(idx_lines))

    # 6. Symbol & Abbreviation Glossary Table
    symbol_items = symbols.items if symbols else []
    sym_lines = ["## 本文符号与缩写速查"]
    if not symbol_items:
        sym_lines.append("")
        sym_lines.append("暂未提取到符号或缩写定义。")
    else:
        sym_lines.append("")
        sym_lines.append("| 符号/缩写 | 类型 | 英文定义 | 中文释义 | 首现页 | 频次 |")
        sym_lines.append("| --- | --- | --- | --- | --- | --- |")
        for item in symbol_items:
            kind_label = "缩写" if item.category == "acronym" else "符号"
            sym_code = _escape_md_cell(item.symbol).replace("`", "'")
            def_en = _escape_md_cell(item.definition_en)
            def_zh = _escape_md_cell(item.definition_zh)
            sym_lines.append(
                f"| `{sym_code}` | {kind_label} | {def_en} | {def_zh} | P.{item.first_page} | {item.occurrence_count} |"
            )
    parts.append("\n".join(sym_lines))

    markdown = "\n\n".join(parts) + "\n"
    stats = ArchiveExportStats(
        highlights_count=len(highlights),
        symbols_count=len(symbol_items),
        figures_count=len(figures),
        equations_count=len(equations),
        has_digest=has_digest,
        has_notes=has_notes,
    )
    return PaperArchiveExportResponse(
        paper_id=paper.id,
        filename=filename,
        markdown=markdown,
        stats=stats,
    )
