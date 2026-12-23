"""Local zero-token PDF outline, figure/table, equation, citation extraction and crop renderer."""

from __future__ import annotations

import math
import re
import unicodedata
from pathlib import Path

import pymupdf

from app.schemas import (
    BlockItem,
    CitationRefItem,
    EquationRefItem,
    FigureRefItem,
    OutlineItem,
    PageSize,
    PaperReferencesResponse,
    PaperSummary,
    SentenceItem,
)

MAX_CROP_DIM_PX = 2200
MIN_CROP_SPAN = 0.005
MIN_CROP_AREA = 1e-4
MAX_CITATION_LEN = 500

_STANDARD_HEADING_EXACT = {
    "abstract",
    "introduction",
    "background",
    "related work",
    "related works",
    "method",
    "methods",
    "methodology",
    "materials and methods",
    "theory",
    "theoretical framework",
    "design",
    "design principles",
    "simulation",
    "simulations",
    "fabrication",
    "experiment",
    "experiments",
    "experimental",
    "experimental setup",
    "results",
    "results and discussion",
    "discussion",
    "discussions",
    "conclusion",
    "conclusions",
    "summary",
    "acknowledgment",
    "acknowledgments",
    "acknowledgement",
    "acknowledgements",
    "references",
    "bibliography",
    "appendix",
    "appendices",
    "supplementary information",
    "supplementary material",
    "supplementary materials",
    "funding",
    "data availability",
    "author contributions",
    "competing interests",
    "conflict of interest",
    "摘要",
    "引言",
    "绪论",
    "背景",
    "相关工作",
    "研究方法",
    "方法",
    "理论",
    "理论分析",
    "原理",
    "仿真",
    "实验",
    "实验方法",
    "实验设置",
    "结果",
    "结果与讨论",
    "讨论",
    "结论",
    "总结",
    "致谢",
    "参考文献",
    "附录",
    "补充材料",
}

_REFERENCES_HEADING_RE = re.compile(
    r"^(?:(?:\d+\.?|[IVXLCDM]+\.)\s+)?(?:references|bibliography|参考文献)\s*[:：]?$",
    re.IGNORECASE,
)

_APPENDIX_HEADING_RE = re.compile(
    r"^(?:appendix(?:\s+[A-Z0-9]+)?|supplementary(?:\s+(?:information|materials?))?|acknowledg(?:e)?ments?|附录|补充材料|致谢)\s*[:：]?$",
    re.IGNORECASE,
)

_NUMBERED_SECTION_RE = re.compile(r"^(\d+(?:\.\d+){0,3})\.?\s+(.+)$")
_ROMAN_SECTION_RE = re.compile(r"^([IVXLCDM]+)\.\s+([A-Z\u4e00-\u9fff].+)$")
_CN_CHAPTER_RE = re.compile(r"^第\s*[一二三四五六七八九十百\d]+\s*章(?:\s+.+)?$")
_CN_SECTION_RE = re.compile(r"^第\s*[一二三四五六七八九十百\d]+\s*节(?:\s+.+)?$")
_CN_NUM_L1_RE = re.compile(r"^[一二三四五六七八九十]+[、.]\s*.+$")
_CN_NUM_L2_RE = re.compile(r"^[（(][一二三四五六七八九十]+[）)]\s*.+$")

_NON_OUTLINE_PREFIX_RE = re.compile(
    r"^(?:fig(?:ure)?s?\.?\s*\d|tab(?:le)?\.?\s*\d|eq(?:uation)?s?\.?\s*[(\[]?\d|图\s*\d|表\s*\d|式\s*[(\（]?\d|\[\d)",
    re.IGNORECASE,
)

_FIG_CAPTION_RE = re.compile(
    r"^(?:Fig(?:ure)?s?\.?|图)\s*([SsEe]?\d+(?:[-.\u2013]\d+)?[A-Za-z]?)\s*([.:|｜\-–—、])?\s*(.*)$"
)
_TABLE_CAPTION_RE = re.compile(
    r"^(?:Tab(?:le)?\.?|表)\s*([SsEe]?\d+(?:[-.\u2013]\d+)?[A-Za-z]?)\s*([.:|｜\-–—、])?\s*(.*)$"
)

_PROSE_VERBS_AFTER_REF = {
    "show",
    "shows",
    "showed",
    "shown",
    "illustrate",
    "illustrates",
    "illustrated",
    "demonstrate",
    "demonstrates",
    "demonstrated",
    "compare",
    "compares",
    "compared",
    "present",
    "presents",
    "presented",
    "depict",
    "depicts",
    "depicted",
    "list",
    "lists",
    "listed",
    "summarize",
    "summarizes",
    "summarized",
    "reveal",
    "reveals",
    "revealed",
    "indicate",
    "indicates",
    "indicated",
    "display",
    "displays",
    "displayed",
    "plot",
    "plots",
    "plotted",
    "give",
    "gives",
    "gave",
    "report",
    "reports",
    "reported",
    "is",
    "are",
    "was",
    "were",
    "can",
    "also",
    "and",
    "or",
    "in",
    "at",
    "of",
    "to",
    "with",
    "for",
    "from",
    "as",
    "has",
    "have",
    "we",
}
_CN_PROSE_AFTER_REF_RE = re.compile(r"^(?:所示|表明|显示|中|给出|列出|对比|可见|说明)")

_EQ_LABEL_END_RE = re.compile(
    r"[(\uff08]\s*(\d{1,3}(?:\.\d{1,2})?|[A-Z]\.\d{1,2})\s*[)\uff09]\s*$"
)
_EQ_LABEL_ONLY_RE = re.compile(
    r"^[(\uff08]\s*(\d{1,3}(?:\.\d{1,2})?|[A-Z]\.\d{1,2})\s*[)\uff09]$"
)
_MATH_CHARS = set("=∑∫∂∇λφπ√±×≈≤≥∝∞θωμϵεΔΩ→←↔+*/^_∈∉⊂⊃∪∩∀∃·∙∥⊥≠≡≃∼≪≫〈〉⟨⟩")
_EXTRA_MATH_RE = re.compile(r"[\u0370-\u03ff\u2200-\u22ff\u2190-\u21ff]")

_CITATION_BRACKET_START_RE = re.compile(r"^\[(\d{1,3})\]\s*(.*)$")
_CITATION_NUMBERED_START_RE = re.compile(r"^(\d{1,3})\.\s+([A-Z\u4e00-\u9fff].*)$")
_CITATION_NUMBERED_ONLY_RE = re.compile(r"^(\d{1,3})\.$")
_CITATION_BRACKET_SPLIT_RE = re.compile(r"(?:^|\s+)\[(\d{1,3})\]\s+")
_BIB_YEAR_RE = re.compile(r"\b(?:19|20)\d{2}[a-z]?\b")
_AUTHOR_HINT_RE = re.compile(r"(?:[A-Z]\.\s|[A-Z][a-z]+,\s|et\s+al\.|doi:|arXiv:|vol\.|pp\.)", re.IGNORECASE)


def _clean_ws(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def _natural_label_key(label: str) -> tuple[int, str, int, str]:
    """Sort labels like 1, 2, 10, 2.1, S1, S2 naturally."""
    cleaned = label.strip()
    m = re.fullmatch(r"([A-Za-z]*)(\d+)(?:[-.](\d+))?(.*)", cleaned)
    if not m:
        return (2, cleaned.lower(), 0, cleaned)
    prefix, major, minor, suffix = m.groups()
    group = 0 if not prefix else 1
    return (group, prefix.lower(), int(major) * 1000 + (int(minor) if minor else 0), suffix.lower())


def _normalize_bbox(
    bbox: list[float] | tuple[float, float, float, float] | None,
    page_w: float,
    page_h: float,
) -> list[float] | None:
    if not bbox or len(bbox) < 4 or page_w <= 0 or page_h <= 0:
        return None
    x0 = max(0.0, min(1.0, float(bbox[0]) / page_w))
    y0 = max(0.0, min(1.0, float(bbox[1]) / page_h))
    x1 = max(0.0, min(1.0, float(bbox[2]) / page_w))
    y1 = max(0.0, min(1.0, float(bbox[3]) / page_h))
    if x1 <= x0 or y1 <= y0:
        return None
    return [round(x0, 4), round(y0, 4), round(x1, 4), round(y1, 4)]


def _pad_bbox(bbox: list[float], pad_x: float = 0.015, pad_y: float = 0.015) -> list[float]:
    x0 = max(0.0, bbox[0] - pad_x)
    y0 = max(0.0, bbox[1] - pad_y)
    x1 = min(1.0, bbox[2] + pad_x)
    y1 = min(1.0, bbox[3] + pad_y)
    if x1 - x0 < MIN_CROP_SPAN:
        cx = (x0 + x1) / 2.0
        x0 = max(0.0, cx - MIN_CROP_SPAN)
        x1 = min(1.0, cx + MIN_CROP_SPAN)
    if y1 - y0 < MIN_CROP_SPAN:
        cy = (y0 + y1) / 2.0
        y0 = max(0.0, cy - MIN_CROP_SPAN)
        y1 = min(1.0, cy + MIN_CROP_SPAN)
    return [round(x0, 4), round(y0, 4), round(x1, 4), round(y1, 4)]


def _union_bboxes(a: list[float], b: list[float]) -> list[float]:
    return [
        round(min(a[0], b[0]), 4),
        round(min(a[1], b[1]), 4),
        round(max(a[2], b[2]), 4),
        round(max(a[3], b[3]), 4),
    ]


def _build_crop_url(paper_id: str, page_num: int, bbox: list[float]) -> str:
    return (
        f"/api/papers/{paper_id}/page-crop"
        f"?page={page_num}&x0={bbox[0]:.4f}&y0={bbox[1]:.4f}&x1={bbox[2]:.4f}&y1={bbox[3]:.4f}"
    )


def _page_dims(
    page_num: int,
    page_sizes: dict[str, PageSize],
    doc: pymupdf.Document | None,
) -> tuple[float, float]:
    size = page_sizes.get(str(page_num))
    if size is not None and size.width > 0 and size.height > 0:
        return float(size.width), float(size.height)
    if doc is not None and 1 <= page_num <= doc.page_count:
        rect = doc[page_num - 1].rect
        if rect.width > 0 and rect.height > 0:
            return float(rect.width), float(rect.height)
    return 612.0, 792.0


def _match_block_for_title(blocks: list[BlockItem], page_num: int, title: str) -> str | None:
    norm_title = _clean_ws(title).lower()
    if not norm_title:
        return None
    for blk in blocks:
        if blk.page_num != page_num:
            continue
        blk_text = _clean_ws(blk.source_text).lower()
        if not blk_text:
            continue
        if blk_text == norm_title or blk_text.startswith(norm_title) or norm_title.startswith(blk_text):
            return blk.id
    return None


def _classify_heading_level(text: str, *, is_heading_block: bool) -> int | None:
    """Return heading level 1..3 if text looks like an outline section, else None."""
    cleaned = _clean_ws(text)
    if len(cleaned) < 2 or len(cleaned) > 120:
        return None
    if _NON_OUTLINE_PREFIX_RE.match(cleaned):
        return None
    # Printed tables of contents, legacy Symbol fonts and page furniture often
    # share the fonts of real section headings in converted theses and journals.
    if re.search(r"(?:\.{3,}|…{2,}|·{4,}|[\ue000-\uf8ff]|[\x00-\x08])", cleaned):
        return None
    if re.match(r"^(?:doi\s*:|vol(?:ume)?\.?\s+\d|ISSN\b|关键词\s*[:：])", cleaned, re.I):
        return None

    # Exact standard English / Chinese headings (with optional trailing colon)
    bare = re.sub(r"[\s:：]+$", "", cleaned)
    compact_zh = re.sub(r"\s+", "", bare)
    if bare.lower() in _STANDARD_HEADING_EXACT or compact_zh in _STANDARD_HEADING_EXACT:
        return 1

    if _CN_CHAPTER_RE.match(cleaned):
        return 1
    if _CN_SECTION_RE.match(cleaned):
        return 2
    if _CN_NUM_L1_RE.match(cleaned) and not cleaned.endswith(("。", "；", ";")):
        return 1
    if _CN_NUM_L2_RE.match(cleaned) and not cleaned.endswith(("。", "；", ";")):
        return 2

    m_num = _NUMBERED_SECTION_RE.match(cleaned)
    if m_num:
        num_part, rest = m_num.groups()
        rest_clean = rest.strip()
        parts = num_part.split(".")
        # Reject years (e.g. "2024 Something") or numbers > 50 at top level
        if parts[0].isdigit() and int(parts[0]) > 50:
            return None
        if not rest_clean or len(rest_clean) < 2:
            return None
        if re.search(r"[，。；：]|(?:[.;,]$)", rest_clean) or not re.search(r"[a-zA-Z\u4e00-\u9fff]{2}", rest_clean):
            return None
        if not is_heading_block and len(parts) == 1 and len(rest_clean) > 60:
            return None
        if not is_heading_block:
            # Stricter checks for prose blocks to avoid numbered list items or citations
            if len(cleaned) > 85 or cleaned.endswith((".", "。", ",", ";")):
                return None
            if rest_clean[0].islower() or _AUTHOR_HINT_RE.search(rest_clean) or _BIB_YEAR_RE.search(rest_clean):
                return None
        return max(1, min(3, len(parts)))

    m_rom = _ROMAN_SECTION_RE.match(cleaned)
    if m_rom:
        rest_clean = m_rom.group(2).strip()
        if is_heading_block or (len(cleaned) <= 85 and not cleaned.endswith((".", "。"))):
            if len(rest_clean) >= 2 and not _AUTHOR_HINT_RE.search(rest_clean):
                return 1

    if is_heading_block:
        # Keep genuine unnumbered headings while filtering sentence-like fragments
        if cleaned.endswith((".", "。", ";", "；", ",")):
            return None
        if re.fullmatch(r"[\d\s.,\-–—+/=()\[\]]+", cleaned):
            return None
        return 1

    return None


def extract_paper_outline(
    pdf_path: Path | None,
    blocks: list[BlockItem],
    page_count: int,
) -> list[OutlineItem]:
    """Extract document outline from embedded PDF TOC bookmarks, falling back to heading blocks."""
    safe_page_count = max(1, int(page_count or 1))
    if blocks:
        safe_page_count = max(safe_page_count, max(b.page_num for b in blocks))

    if pdf_path is not None and pdf_path.is_file():
        try:
            with pymupdf.open(str(pdf_path)) as doc:
                if doc.page_count > 0:
                    safe_page_count = max(1, doc.page_count)
                toc = doc.get_toc(simple=True)
        except Exception:
            toc = []

        toc_items: list[OutlineItem] = []
        for idx, entry in enumerate(toc):
            if not isinstance(entry, (list, tuple)) or len(entry) < 3:
                continue
            raw_level, raw_title, raw_page = entry[0], entry[1], entry[2]
            title = _clean_ws(str(raw_title or ""))
            if not title:
                continue
            try:
                level = max(1, min(3, int(raw_level)))
            except (TypeError, ValueError):
                level = 1
            try:
                page_num = max(1, min(safe_page_count, int(raw_page)))
            except (TypeError, ValueError):
                page_num = 1
            toc_items.append(
                OutlineItem(
                    id=f"toc-{idx + 1}",
                    title=title,
                    level=level,
                    page_num=page_num,
                    block_id=_match_block_for_title(blocks, page_num, title),
                    source="pdf_toc",
                )
            )
        if toc_items:
            return toc_items

    items: list[OutlineItem] = []
    seen: set[tuple[str, int]] = set()
    in_references = False

    for blk in blocks:
        if blk.block_type in ("figure", "equation"):
            continue
        text = _clean_ws(blk.source_text)
        if not text:
            continue

        if _REFERENCES_HEADING_RE.match(text):
            in_references = True
            key = (text.lower(), blk.page_num)
            if key not in seen:
                seen.add(key)
                items.append(
                    OutlineItem(
                        id=f"hd-{len(items) + 1}",
                        title=text,
                        level=1,
                        page_num=max(1, min(safe_page_count, blk.page_num)),
                        block_id=blk.id,
                        source="headings",
                    )
                )
            continue

        if in_references:
            if not _APPENDIX_HEADING_RE.match(text):
                continue
            in_references = False

        level = _classify_heading_level(text, is_heading_block=(blk.block_type == "heading"))
        if level is None:
            continue
        key = (text.lower(), blk.page_num)
        if key in seen:
            continue
        seen.add(key)
        items.append(
            OutlineItem(
                id=f"hd-{len(items) + 1}",
                title=text,
                level=level,
                page_num=max(1, min(safe_page_count, blk.page_num)),
                block_id=blk.id,
                source="headings",
            )
        )

    # If numbered chapters are present, prefer structural markers over every
    # bold fragment. Keep the first physical chapter and discard running heads.
    structured = [it for it in items if _NUMBERED_SECTION_RE.match(it.title)
                  or _CN_CHAPTER_RE.match(it.title) or _ROMAN_SECTION_RE.match(it.title)]
    has_chapters = any(_CN_CHAPTER_RE.match(it.title) for it in structured)
    normalized: list[OutlineItem] = []
    unique: set[str] = set()
    by_id = {b.id: b for b in blocks}
    for it in sorted(items, key=lambda it: (it.page_num, 1 if _NUMBERED_SECTION_RE.match(it.title) and has_chapters else 0)):
        title = it.title
        compact = re.sub(r"[\s:：]+", "", title).lower()
        number = _NUMBERED_SECTION_RE.match(title)
        chapter = _CN_CHAPTER_RE.match(title)
        standard = (title.lower().strip(": ") in _STANDARD_HEADING_EXACT
                    or compact in _STANDARD_HEADING_EXACT
                    or compact in {"目录", "contents", "tableofcontents"}
                    or _APPENDIX_HEADING_RE.match(title) or _REFERENCES_HEADING_RE.match(title))
        if has_chapters and number and "." not in number.group(1):
            continue
        if len(structured) >= 2 and not (number or chapter or standard or _ROMAN_SECTION_RE.match(title)
                                        or _CN_SECTION_RE.match(title) or _CN_NUM_L1_RE.match(title)):
            continue
        if chapter:
            compact = re.sub(r"章.*$", "章", compact)
            complete = max((other.title for other in items if other.title.startswith(title)), key=len)
            # Prefer the actual heading block to the page header on the same page.
            same = [other for other in items if other.page_num == it.page_num
                    and other.title == title and other.block_id in by_id]
            if same:
                it = max(same, key=lambda other: by_id[other.block_id].bbox[3] - by_id[other.block_id].bbox[1])
            it = it.model_copy(update={"title": complete})
        if compact in unique and (standard or chapter or number or len(title) > 18):
            continue
        unique.add(compact)
        normalized.append(it)
    return normalized


def _parse_caption_match(text: str, *, is_full_block: bool) -> tuple[str, str, str] | None:
    """Return (kind, label, caption) if text starts with a figure/table caption."""
    cleaned = _clean_ws(text)
    if not cleaned:
        return None

    for kind, pattern in (("figure", _FIG_CAPTION_RE), ("table", _TABLE_CAPTION_RE)):
        match = pattern.match(cleaned)
        if not match:
            continue
        label, delim, rest = match.groups()
        rest_clean = rest.strip()
        if not delim:
            if not rest_clean:
                continue
            if _CN_PROSE_AFTER_REF_RE.match(rest_clean) or re.match(
                r"^[（(][a-zA-Z0-9]+[)）]\s*(?:show|depict|demonstrat|illustrat|is\b|are\b|中|所示)", rest_clean, re.I
            ):
                continue
            first_word_match = re.match(r"([A-Za-z]+)", rest_clean)
            if first_word_match and first_word_match.group(1).lower() in _PROSE_VERBS_AFTER_REF:
                continue
            # Require a delimiter when scanning inside a multi-sentence block without a clear caption separator
            if not is_full_block:
                continue
            if len(cleaned) > 220 and not re.match(r"^(?:[\u4e00-\u9fff]|[(（a-zA-Z0-9])", rest_clean):
                continue
        return kind, label.strip(), cleaned
    return None


def _find_vector_cluster_bbox(
    page: pymupdf.Page | None,
    cap_pts: list[float],
    kind: str,
    page_w: float,
    page_h: float,
) -> list[float] | None:
    """Detect nearby vector graphic / table line drawings adjacent to a caption (PDF points)."""
    if page is None or len(cap_pts) < 4:
        return None
    try:
        drawings = page.get_drawings()
    except Exception:
        return None
    if not drawings:
        return None

    cx0, cy0, cx1, cy1 = cap_pts[0], cap_pts[1], cap_pts[2], cap_pts[3]
    cap_mid_x = (cx0 + cx1) / 2.0
    is_full_col = (cx1 - cx0) >= page_w * 0.56
    col_x0 = 0.0 if is_full_col else (0.0 if cap_mid_x < page_w / 2.0 else page_w * 0.46)
    col_x1 = page_w if is_full_col else (page_w * 0.54 if cap_mid_x < page_w / 2.0 else page_w)

    rects: list[tuple[float, float, float, float]] = []
    for d in drawings:
        r = d.get("rect")
        if r is None:
            continue
        rx0, ry0, rx1, ry1 = float(r.x0), float(r.y0), float(r.x1), float(r.y1)
        rw, rh = rx1 - rx0, ry1 - ry0
        # Ignore full-page background borders
        if rw >= page_w * 0.94 and rh >= page_h * 0.9:
            continue
        if rw < 6 and rh < 6:
            continue
        if rx1 < col_x0 or rx0 > col_x1:
            continue
        if kind == "figure":
            if ry1 <= cy0 + 8 and cy0 - ry1 <= 360:
                rects.append((rx0, ry0, rx1, ry1))
        else:
            if ry0 >= cy1 - 8 and ry0 - cy1 <= 260:
                rects.append((rx0, ry0, rx1, ry1))

    if not rects:
        return None

    # Keep a contiguous vertical cluster closest to the caption so unrelated headers/rules are excluded.
    if kind == "figure":
        rects.sort(key=lambda r: r[3], reverse=True)
        anchor = rects[0]
        if cy0 - anchor[3] > 65:
            return None
        cluster = [anchor]
        min_y = anchor[1]
        for r in rects[1:]:
            if min_y - r[3] <= 38:
                cluster.append(r)
                min_y = min(min_y, r[1])
            else:
                break
    else:
        rects.sort(key=lambda r: r[1])
        anchor = rects[0]
        if anchor[1] - cy1 > 55:
            return None
        cluster = [anchor]
        max_y = anchor[3]
        for r in rects[1:]:
            if r[1] - max_y <= 120:
                cluster.append(r)
                max_y = max(max_y, r[3])
            else:
                break

    ux0 = min(r[0] for r in cluster)
    uy0 = min(r[1] for r in cluster)
    ux1 = max(r[2] for r in cluster)
    uy1 = max(r[3] for r in cluster)
    if (ux1 - ux0) < 35 or (uy1 - uy0) < 20:
        return None
    return [ux0, uy0, ux1, uy1]


def _extract_figures_and_tables(
    paper_id: str,
    blocks: list[BlockItem],
    sentences: list[SentenceItem],
    page_sizes: dict[str, PageSize],
    doc: pymupdf.Document | None,
) -> list[FigureRefItem]:
    fig_blocks_by_page: dict[int, list[BlockItem]] = {}
    blocks_by_id: dict[str, BlockItem] = {}
    for blk in blocks:
        blocks_by_id[blk.id] = blk
        if blk.block_type == "figure":
            fig_blocks_by_page.setdefault(blk.page_num, []).append(blk)

    candidates: list[tuple[str, str, str, int, str, list[float]]] = []
    seen_block_labels: set[tuple[str, str]] = set()

    for blk in blocks:
        if blk.block_type == "figure":
            continue
        parsed = _parse_caption_match(blk.source_text, is_full_block=True)
        if parsed is None:
            continue
        kind, label, caption = parsed
        key = (kind, label.lower())
        seen_block_labels.add(key)
        candidates.append((kind, label, caption, blk.page_num, blk.id, blk.bbox))

    for sent in sentences:
        parsed = _parse_caption_match(sent.source_text, is_full_block=False)
        if parsed is None:
            continue
        kind, label, caption = parsed
        key = (kind, label.lower())
        if key in seen_block_labels:
            continue
        blk = blocks_by_id.get(sent.block_id)
        bbox = blk.bbox if blk is not None else [0.0, 0.0, 0.0, 0.0]
        seen_block_labels.add(key)
        candidates.append((kind, label, caption, sent.page_num, sent.block_id, bbox))

    used_figure_block_ids: set[str] = set()
    best_by_key: dict[tuple[str, str], FigureRefItem] = {}

    for kind, label, caption, page_num, block_id, cap_pts in candidates:
        page_w, page_h = _page_dims(page_num, page_sizes, doc)
        cap_norm = _normalize_bbox(cap_pts, page_w, page_h)
        page = doc[page_num - 1] if (doc is not None and 1 <= page_num <= doc.page_count) else None

        image_url: str | None = None
        crop_norm: list[float] | None = None

        if kind == "figure":
            page_figs = fig_blocks_by_page.get(page_num, [])
            matched_fig: BlockItem | None = None
            best_score = float("inf")
            for fb in page_figs:
                if fb.id in used_figure_block_ids:
                    continue
                if len(fb.bbox) < 4 or len(cap_pts) < 4:
                    continue
                fb_mid_x = (fb.bbox[0] + fb.bbox[2]) / 2.0
                cap_mid_x = (cap_pts[0] + cap_pts[2]) / 2.0
                horiz_dist = abs(fb_mid_x - cap_mid_x)
                # Prefer raster figure sitting immediately above the caption
                if fb.bbox[3] <= cap_pts[1] + 20 and fb.bbox[3] > cap_pts[1] - 95:
                    vert_dist = max(0.0, cap_pts[1] - fb.bbox[3])
                    score = vert_dist + horiz_dist * 0.35
                else:
                    continue
                if score < best_score:
                    best_score = score
                    matched_fig = fb

            if matched_fig is not None and best_score < 135.0:
                used_figure_block_ids.add(matched_fig.id)
                image_url = matched_fig.image_url
                # A single labelled figure can consist of many raster panels or
                # tiles. Grow sideways/upwards but never cross an earlier caption.
                combined = list(matched_fig.bbox)
                floor = max((other[5][3] for other in candidates if other[3] == page_num
                             and other[5][3] < cap_pts[1] and other[5][2] > cap_pts[0]
                             and other[5][0] < cap_pts[2]), default=0)
                changed = True
                while changed:
                    changed = False
                    for fb in page_figs:
                        if fb.id in used_figure_block_ids or len(fb.bbox) < 4:
                            continue
                        left, top, right, bottom = fb.bbox
                        if top < floor - 3 or bottom > cap_pts[1] + 9 or bottom < combined[1] - 35:
                            continue
                        if right < combined[0] - 36 or left > combined[2] + 36:
                            continue
                        if top < page_h * .065 and bottom < page_h * .115:
                            continue
                        if right < cap_pts[0] - 20 or left > cap_pts[2] + 20:
                            continue
                        combined = _union_bboxes(combined, fb.bbox)
                        used_figure_block_ids.add(fb.id)
                        changed = True
                fig_norm = _normalize_bbox(combined, page_w, page_h)
                if fig_norm and cap_norm:
                    crop_norm = _pad_bbox(_union_bboxes(fig_norm, cap_norm), 0.015, 0.015)
                elif fig_norm:
                    crop_norm = _pad_bbox(fig_norm, 0.015, 0.015)
            else:
                vec_pts = _find_vector_cluster_bbox(page, cap_pts, "figure", page_w, page_h)
                vec_norm = _normalize_bbox(vec_pts, page_w, page_h) if vec_pts else None
                if vec_norm and cap_norm:
                    crop_norm = _pad_bbox(_union_bboxes(vec_norm, cap_norm), 0.015, 0.015)
                elif cap_norm:
                    crop_norm = _pad_bbox(cap_norm, 0.015, 0.015)
        else:
            vec_pts = _find_vector_cluster_bbox(page, cap_pts, "table", page_w, page_h)
            vec_norm = _normalize_bbox(vec_pts, page_w, page_h) if vec_pts else None
            if vec_norm and cap_norm:
                crop_norm = _pad_bbox(_union_bboxes(vec_norm, cap_norm), 0.015, 0.006)
            elif cap_norm:
                crop_norm = _pad_bbox(cap_norm, 0.015, 0.015)

        display_label = f"Fig. {label}" if kind == "figure" else f"Table {label}"
        item_id = f"{'fig' if kind == 'figure' else 'tab'}-{label.lower()}"
        crop_url = _build_crop_url(paper_id, page_num, crop_norm) if crop_norm else None

        item = FigureRefItem(
            id=item_id,
            kind="figure" if kind == "figure" else "table",
            label=label,
            display_label=display_label,
            caption=caption[:400],
            page_num=page_num,
            block_id=block_id,
            bbox=crop_norm,
            image_url=image_url,
            crop_url=crop_url,
        )

        key = (kind, label.lower())
        existing = best_by_key.get(key)
        if existing is None:
            best_by_key[key] = item
        else:
            old_score = (1 if existing.image_url else 0, len(existing.caption))
            new_score = (1 if item.image_url else 0, len(item.caption))
            if new_score > old_score:
                best_by_key[key] = item

    # Fallback for extracted figure blocks that did not match any numbered caption.
    has_any_figure_caption = any(k[0] == "figure" for k in best_by_key)
    numbered_bboxes_by_page: dict[int, list[list[float]]] = {}
    for item in best_by_key.values():
        if item.bbox and len(item.bbox) >= 4:
            numbered_bboxes_by_page.setdefault(item.page_num, []).append(item.bbox)

    def _is_edge_zone(norm_box: list[float]) -> bool:
        x0, y0, x1, y1 = norm_box
        return y1 <= 0.18 or y0 >= 0.82 or x1 <= 0.15 or x0 >= 0.85

    def _pos_key(norm_box: list[float]) -> tuple[float, float, float, float]:
        return (round(norm_box[0], 2), round(norm_box[1], 2), round(norm_box[2], 2), round(norm_box[3], 2))

    def _size_key(norm_box: list[float]) -> tuple[float, float]:
        return (round(norm_box[2] - norm_box[0], 2), round(norm_box[3] - norm_box[1], 2))

    # Pre-scan unused figure blocks to identify repeated edge logos/watermarks across >= 3 pages.
    pos_pages: dict[tuple[float, float, float, float], set[int]] = {}
    edge_size_pages: dict[tuple[float, float], set[int]] = {}
    orphan_candidates: list[tuple[int, BlockItem, list[float]]] = []
    for page_num in sorted(fig_blocks_by_page.keys()):
        page_w, page_h = _page_dims(page_num, page_sizes, doc)
        for fb in fig_blocks_by_page[page_num]:
            if fb.id in used_figure_block_ids:
                continue
            fig_norm = _normalize_bbox(fb.bbox, page_w, page_h)
            if fig_norm is None:
                continue
            orphan_candidates.append((page_num, fb, fig_norm))
            pos_pages.setdefault(_pos_key(fig_norm), set()).add(page_num)
            if _is_edge_zone(fig_norm):
                edge_size_pages.setdefault(_size_key(fig_norm), set()).add(page_num)

    def _is_noise_orphan(page_num: int, norm_box: list[float]) -> bool:
        x0, y0, x1, y1 = norm_box
        w = x1 - x0
        h = y1 - y0
        # 1. Header/footer narrow decorative strip or banner
        if (y1 <= 0.13 or y0 >= 0.89) and (h <= 0.09 or w / max(h, 1e-4) >= 4.2):
            return True
        # 2. Repeated fixed-position logo/watermark (or repeated edge-zone size) across >= 3 pages
        if len(pos_pages.get(_pos_key(norm_box), ())) >= 3:
            return True
        if _is_edge_zone(norm_box) and len(edge_size_pages.get(_size_key(norm_box), ())) >= 3:
            return True
        # 3. Tiny icon fragment (ORCID/CC/journal badge)
        if w * h < 0.0045 or w < 0.035 or h < 0.025:
            return True
        # 4. Overlapping or closely adjacent subfigure fragment of a numbered figure/table on the same page
        for nb in numbered_bboxes_by_page.get(page_num, ()):
            nx0, ny0, nx1, ny1 = nb
            inter_w = max(0.0, min(x1, nx1) - max(x0, nx0))
            inter_h = max(0.0, min(y1, ny1) - max(y0, ny0))
            inter_area = inter_w * inter_h
            if inter_area > 0.0 or (inter_area / max(w * h, 1e-6) >= 0.20):
                return True
            gap_x = max(0.0, max(x0 - nx1, nx0 - x1))
            gap_y = max(0.0, max(y0 - ny1, ny0 - y1))
            if gap_x <= 0.05 and gap_y <= 0.05:
                return True
        return False

    orphan_counter = 0
    for page_num, fb, fig_norm in orphan_candidates:
        if _is_noise_orphan(page_num, fig_norm):
            continue
        orphan_counter += 1
        crop_norm = _pad_bbox(fig_norm, 0.015, 0.015)
        if not has_any_figure_caption:
            label = str(orphan_counter)
            display_label = f"Fig. {label}"
            key = ("figure", label.lower())
            item_id = f"fig-{label}"
        else:
            label = f"P{page_num}-{orphan_counter}"
            display_label = f"Fig. ({label})"
            key = ("figure", label.lower())
            item_id = f"fig-{label.lower()}"
        best_by_key[key] = FigureRefItem(
            id=item_id,
            kind="figure",
            label=label,
            display_label=display_label,
            caption=_clean_ws(fb.source_text) or f"Figure (Page {page_num})",
            page_num=page_num,
            block_id=fb.id,
            bbox=crop_norm,
            image_url=fb.image_url,
            crop_url=_build_crop_url(paper_id, page_num, crop_norm) if crop_norm else None,
        )

    items = list(best_by_key.values())
    items.sort(key=lambda it: (0 if it.kind == "figure" else 1, _natural_label_key(it.label)))
    return items


def _has_math_signal(text: str) -> bool:
    if any(ch in _MATH_CHARS for ch in text):
        return True
    return bool(_EXTRA_MATH_RE.search(text))


def _count_math_chars(text: str) -> int:
    count = sum(1 for ch in text if ch in _MATH_CHARS)
    count += len(_EXTRA_MATH_RE.findall(text))
    return count


def _extract_page_lines(page: pymupdf.Page) -> list[tuple[tuple[float, float, float, float], str]]:
    """Extract (bbox_pts, text) for each non-empty line in a PyMuPDF page."""
    lines: list[tuple[tuple[float, float, float, float], str]] = []
    text_dict = page.get_text("dict", flags=pymupdf.TEXTFLAGS_TEXT)
    for blk in text_dict.get("blocks", []):
        if blk.get("type") != 0:
            continue
        for line in blk.get("lines", []):
            spans_text = "".join(span.get("text", "") for span in line.get("spans", []))
            cleaned = _clean_ws(spans_text)
            if not cleaned:
                continue
            bb = line.get("bbox")
            if not bb or len(bb) < 4:
                continue
            lines.append(((float(bb[0]), float(bb[1]), float(bb[2]), float(bb[3])), cleaned))
    return lines


def _expand_equation_bbox(
    raw_norm: list[float],
    page_w: float,
) -> list[float]:
    """Ensure equation crop frames both the formula body and right-aligned (N) tag."""
    x0, y0, x1, y1 = raw_norm
    width = x1 - x0
    if width < 0.34 and page_w > 0:
        if x1 <= 0.54:
            x0 = min(x0, 0.06)
            x1 = max(x1, 0.49)
        elif x0 >= 0.46:
            x0 = min(x0, 0.51)
            x1 = max(x1, 0.94)
        else:
            x0 = min(x0, 0.06)
            x1 = max(x1, 0.94)
    return _pad_bbox([x0, y0, x1, y1], pad_x=0.015, pad_y=0.006)


def _extract_equations(
    paper_id: str,
    blocks: list[BlockItem],
    page_sizes: dict[str, PageSize],
    doc: pymupdf.Document | None,
) -> list[EquationRefItem]:
    best_by_label: dict[str, EquationRefItem] = {}

    def record(
        label: str,
        text: str,
        page_num: int,
        block_id: str | None,
        pts_bbox: list[float],
        page_w: float,
        page_h: float,
    ) -> None:
        cleaned_label = label.strip()
        if cleaned_label == "0":
            return
        norm = _normalize_bbox(pts_bbox, page_w, page_h)
        crop_norm = _expand_equation_bbox(norm, page_w) if norm else None
        eq_item = EquationRefItem(
            id=f"eq-{cleaned_label.lower()}",
            label=cleaned_label,
            display_label=f"Eq. ({cleaned_label})",
            text=_clean_ws(text)[:300],
            page_num=page_num,
            block_id=block_id,
            bbox=crop_norm,
            crop_url=_build_crop_url(paper_id, page_num, crop_norm) if crop_norm else None,
        )
        prev = best_by_label.get(cleaned_label)
        if prev is None:
            best_by_label[cleaned_label] = eq_item
        else:
            prev_score = (_count_math_chars(prev.text), len(prev.text))
            new_score = (_count_math_chars(eq_item.text), len(eq_item.text))
            if new_score > prev_score:
                best_by_label[cleaned_label] = eq_item

    blocks_by_page: dict[int, list[BlockItem]] = {}
    for blk in blocks:
        blocks_by_page.setdefault(blk.page_num, []).append(blk)

    # Pass 1: inspect parsed blocks (prefer equation blocks, also catch inline trailing (N))
    for blk in blocks:
        if blk.block_type == "figure":
            continue
        text = _clean_ws(blk.source_text)
        if not text or len(text) > 260:
            continue
        page_w, page_h = _page_dims(blk.page_num, page_sizes, doc)
        m_end = _EQ_LABEL_END_RE.search(text)
        if m_end:
            label = m_end.group(1)
            body = text[: m_end.start()].strip()
            prose_words = re.findall(r"[A-Za-z]{4,}", body)
            is_eq_block = blk.block_type == "equation"
            if is_eq_block or (
                _has_math_signal(body)
                and ("=" in body or _count_math_chars(body) >= 2)
                and len(prose_words) <= 6
            ):
                record(label, text, blk.page_num, blk.id, blk.bbox, page_w, page_h)
                continue

        # Equation block whose number (N) lives in a separate right-margin block on the same line
        if blk.block_type == "equation" and len(blk.bbox) >= 4:
            eq_yc = (blk.bbox[1] + blk.bbox[3]) / 2.0
            eq_h = max(12.0, blk.bbox[3] - blk.bbox[1])
            for other in blocks_by_page.get(blk.page_num, []):
                if other.id == blk.id or len(other.bbox) < 4:
                    continue
                m_only = _EQ_LABEL_ONLY_RE.fullmatch(_clean_ws(other.source_text))
                if not m_only:
                    continue
                oth_yc = (other.bbox[1] + other.bbox[3]) / 2.0
                if abs(oth_yc - eq_yc) <= max(14.0, eq_h * 0.85) and other.bbox[0] >= blk.bbox[2] - 12:
                    union_pts = [
                        min(blk.bbox[0], other.bbox[0]),
                        min(blk.bbox[1], other.bbox[1]),
                        max(blk.bbox[2], other.bbox[2]),
                        max(blk.bbox[3], other.bbox[3]),
                    ]
                    record(
                        m_only.group(1),
                        f"{text} ({m_only.group(1)})",
                        blk.page_num,
                        blk.id,
                        union_pts,
                        page_w,
                        page_h,
                    )
                    break

    # Pass 2: inspect raw PDF lines so equations merged inside text blocks or split tags are captured
    if doc is not None:
        for page_idx in range(doc.page_count):
            page_num = page_idx + 1
            page = doc[page_idx]
            page_w, page_h = _page_dims(page_num, page_sizes, doc)
            lines = _extract_page_lines(page)
            page_blocks = blocks_by_page.get(page_num, [])

            for idx, (lbox, ltext) in enumerate(lines):
                m_only = _EQ_LABEL_ONLY_RE.fullmatch(ltext)
                if m_only:
                    label = m_only.group(1)
                    # Older Word/MathType PDFs split each glyph into a separate
                    # run and use private-use Symbol codes (e.g. U+F03D for '=').
                    # Use the number as an anchor, collecting contiguous math
                    # lines, including fractions and multiline equation arrays.
                    if lbox[2] > page_w * 0.40:
                        yc = (lbox[1] + lbox[3]) / 2
                        near = [(box, txt) for box, txt in lines
                                if box[0] < lbox[0] - 1 and abs((box[1]+box[3])/2 - yc) < 80
                                and len(txt) < 100 and not _EQ_LABEL_ONLY_RE.fullmatch(txt)
                                and not re.fullmatch(r"\d+(?:\.\d+)*\.", txt)
                                and not re.search(r"[\u4e00-\u9fff]|[A-Za-z]{5,}\s+[A-Za-z]{3,}", txt)]
                        prev_y, next_y = yc - 78, yc + 78
                        for bbox, value in lines:
                            if abs(bbox[2] - lbox[2]) > 16 or not _EQ_LABEL_ONLY_RE.fullmatch(value):
                                continue
                            center = (bbox[1]+bbox[3])/2
                            if center < yc - 6:
                                prev_y = max(prev_y, (yc+center)/2)
                            if center > yc + 6:
                                next_y = min(next_y, (yc+center)/2)
                        group = list(lbox)
                        parts: list[str] = []
                        for box, txt in sorted(near, key=lambda entry: abs((entry[0][1]+entry[0][3])/2-yc)):
                            if not prev_y <= (box[1]+box[3])/2 <= next_y:
                                continue
                            if box[3] < group[1] - 6 or box[1] > group[3] + 6:
                                continue
                            parts.append(txt)
                            group = _union_bboxes(group, list(box))
                        body = " ".join(parts)
                        if (re.search(r"[=∑∫∂∇∝≈≡\uf03d]", body) or _count_math_chars(body) >= 2) and len(body) < 500:
                            previous = best_by_label.get(label)
                            if previous is None or previous.page_num == page_num:
                                best_by_label.pop(label, None)
                                text = re.sub(r"[\ue000-\uf8ff]", "", body).strip()
                                record(label, f"{text} ({label})", page_num,
                                       _find_overlapping_block_id(page_blocks, tuple(group)),
                                       group, page_w, page_h)
                    if label in best_by_label:
                        continue
                    # Require right-edge placement (single-col or left/right column right edge)
                    near_col_edge = lbox[0] >= page_w * 0.34 or lbox[2] >= page_w * 0.42
                    if not near_col_edge:
                        continue
                    lyc = (lbox[1] + lbox[3]) / 2.0
                    best_math: tuple[tuple[float, float, float, float], str] | None = None
                    best_dy = 999.0
                    for jdx, (obox, otext) in enumerate(lines):
                        if jdx == idx or not _has_math_signal(otext):
                            continue
                        if obox[0] >= lbox[0] - 4:
                            continue
                        oyc = (obox[1] + obox[3]) / 2.0
                        dy = abs(oyc - lyc)
                        if dy <= 16.0 and dy < best_dy:
                            prose_words = re.findall(r"[A-Za-z]{4,}", otext)
                            if "=" in otext or (_count_math_chars(otext) >= 2 and len(prose_words) <= 6):
                                best_dy = dy
                                best_math = (obox, otext)
                    if best_math is not None:
                        mbox, mtext = best_math
                        union_pts = [
                            min(mbox[0], lbox[0]),
                            min(mbox[1], lbox[1]),
                            max(mbox[2], lbox[2]),
                            max(mbox[3], lbox[3]),
                        ]
                        blk_id = _find_overlapping_block_id(page_blocks, mbox)
                        record(label, f"{mtext} ({label})", page_num, blk_id, union_pts, page_w, page_h)
                    continue

                m_end = _EQ_LABEL_END_RE.search(ltext)
                if not m_end:
                    continue
                label = m_end.group(1)
                if label in best_by_label:
                    continue
                body = ltext[: m_end.start()].strip()
                prose_words = re.findall(r"[A-Za-z]{4,}", body)
                if (
                    body
                    and ("=" in body or _count_math_chars(body) >= 2)
                    and len(prose_words) <= 6
                    and len(ltext) <= 220
                ):
                    blk_id = _find_overlapping_block_id(page_blocks, lbox)
                    record(label, ltext, page_num, blk_id, list(lbox), page_w, page_h)

    items = list(best_by_label.values())
    items.sort(key=lambda it: _natural_label_key(it.label))
    return items


def _find_overlapping_block_id(
    page_blocks: list[BlockItem],
    rect: tuple[float, float, float, float] | list[float],
) -> str | None:
    cx = (rect[0] + rect[2]) / 2.0
    cy = (rect[1] + rect[3]) / 2.0
    for blk in page_blocks:
        if len(blk.bbox) < 4:
            continue
        if blk.bbox[0] - 6 <= cx <= blk.bbox[2] + 6 and blk.bbox[1] - 6 <= cy <= blk.bbox[3] + 6:
            return blk.id
    return None


def _truncate_citation(text: str) -> str:
    cleaned = _clean_ws(text)
    if len(cleaned) <= MAX_CITATION_LEN:
        return cleaned
    return cleaned[: MAX_CITATION_LEN - 3].rstrip() + "..."


_CIT_PREFIX_NUM_RE = re.compile(r"^(?:\[\d{1,3}\]|\d{1,3}\.)\s*")
_CIT_RUNNING_HEADER_RE = re.compile(
    r"(?:\s+(?:Research\s+Article\s+Vol\.|Vol\.\s*\d+,?\s*No\.\s*\d+\s*/).*$"
    r"|(?<=\d)\s+\d{1,3}\s+[A-Z][A-Za-z.:&\s]{3,40}\s+\d+\s*\((?:19|20)\d{2}\)\s*\d+$)",
    re.IGNORECASE,
)
_CIT_DB_TAGS_RE = re.compile(r"\s*\[(?:CrossRef|PubMed|Google\s+Scholar|PMC)\]", re.IGNORECASE)
_CIT_DOI_PREFIXED_RE = re.compile(
    r"(?:https?://(?:dx\.)?doi\.org/\s*|doi\s*[:：]\s*)(10\.\d{4,9}/\s*[^\s,;)>\"'\]]+)",
    re.IGNORECASE,
)
_CIT_DOI_BARE_RE = re.compile(r"\b(10\.\d{4,9}/[^\s,;)>\"'\]]+)")
_CIT_ARXIV_RE = re.compile(r"\barXiv\s*[:：]\s*(\d{4}\.\d{4,5}(?:v\d+)?)", re.IGNORECASE)
_CIT_PAREN_YEAR_RE = re.compile(r"\([^()]*?\b((?:19|20)\d{2})[a-z]?\b[^()]*?\)")
_CIT_BARE_YEAR_RE = re.compile(r"(?<![\d\-–/])\b((?:19|20)\d{2})[a-z]?\b(?![\d\-–/])")
_CIT_GBT_RE = re.compile(
    r"^(?P<head>.+?)\s*\[(?:J|M|C|D|R|S|P|N|A|Z|EB/OL|J/OL|M/OL|C/OL)\]\s*[.。]?\s*(?P<tail>.*)$",
    re.IGNORECASE,
)
_CIT_QUOTED_TITLE_RE = re.compile(r'(?:“([^”]{6,320})”|"([^"]{6,320})"|«([^»]{6,320})»)')
_CIT_APA_RE = re.compile(
    r"^(?P<authors>[^0-9:]{3,110}?)\s*\(((?:19|20)\d{2})[a-z]?\)\.\s+(?P<rest>[A-Z\u4e00-\u9fff][A-Za-z\u4e00-\u9fff].{8,})$"
)
_CIT_IOP_RE = re.compile(r"^(?P<authors>.+?)\s+((?:19|20)\d{2})\s+(?P<rest>[A-Z].{10,})$")
_CIT_AUTHOR_SEG_RE = re.compile(
    r"^(?:(?:and\s+|&\s+)?(?:et\s+al\.?|"
    r"(?:[A-Z]\.[\s-]*){1,3}[A-ZÀ-ÖØ-Þa-zà-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ'\-\s]{1,28}|"
    r"[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'\-]{1,24}(?:\s+(?:[A-Z]\.?|[A-Z]{1,2})){1,2}|"
    r"[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'\-]{1,24}\s+and\s+[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'\-.\s]{1,30}))$"
)
_CIT_VENUE_SEG_RE = re.compile(
    r"(?:\b(?:19|20)\d{2}\b|\b(?:vol|pp|no|ed|proc|conf|symp|trans|lett|opt|phys|nat|sci|ieee|acm|spie)\b\.?|"
    r"\d+\s*\((?:19|20)\d{2}\)|\d+\s*[–-]\s*\d+|\bin\s+[A-Z])",
    re.IGNORECASE,
)
_TITLE_STOPWORDS: frozenset[str] = frozenset(
    {
        "a",
        "an",
        "and",
        "are",
        "as",
        "at",
        "be",
        "by",
        "for",
        "from",
        "in",
        "into",
        "is",
        "it",
        "its",
        "of",
        "on",
        "or",
        "that",
        "the",
        "their",
        "this",
        "to",
        "using",
        "via",
        "with",
    }
)


def _strip_trailing_punct(val: str | None) -> str | None:
    if not val:
        return None
    cleaned = _clean_ws(val).strip(" ,.;:。，；：-–—")
    if not cleaned:
        return None
    if re.search(r"\bet\s+al$", cleaned, re.IGNORECASE):
        cleaned += "."
    return cleaned


def _clean_venue(venue_raw: str | None, year: str | None) -> str | None:
    if not venue_raw:
        return None
    v = _clean_ws(venue_raw)
    v = _CIT_RUNNING_HEADER_RE.sub("", v)
    v = _CIT_DB_TAGS_RE.sub("", v)
    v = _CIT_DOI_PREFIXED_RE.sub("", v)
    v = _CIT_DOI_BARE_RE.sub("", v)
    v = _CIT_ARXIV_RE.sub("", v)
    v = re.sub(r"\barXiv\s+preprint\b", "arXiv", v, flags=re.IGNORECASE)
    if year:
        # Remove standalone trailing "(YYYY)" or ", YYYY." without hurting "2017 IEEE Conference..."
        v = re.sub(rf"\(\s*{re.escape(year)}[a-z]?\s*\)", "", v)
        v = re.sub(rf",\s*{re.escape(year)}[a-z]?\s*(?=[.,;:]|$)", "", v)
    v = re.sub(r"^\s*[,.;:。，；：]+\s*", "", v)
    v = re.sub(r"\s*,\s*,+", ", ", v)
    v = re.sub(r"\s+", " ", v).strip(" ,.;:。，；：")
    return v or None


def _split_gbt_authors_title(head: str) -> tuple[str | None, str | None]:
    """Split GB/T 7714 `<Authors>. <Title>` robustly across Chinese and English initials."""
    text = _clean_ws(head)
    if not text:
        return None, None
    # Explicit Chinese period / full stop
    for sep in ("。", "．"):
        if sep in text:
            a, t = text.split(sep, 1)
            return _strip_trailing_punct(a), _strip_trailing_punct(t)
    # Match ". " after Chinese name, "et al.", "等.", or non-initial English name/surname initials
    for m in re.finditer(r"\.\s*", text):
        pos = m.start()
        left = text[:pos].strip()
        right = text[m.end() :].strip()
        if not left or not right:
            continue
        # If right starts with another single-letter initial like "A." or "et al.", keep scanning
        if re.match(r"^(?:[A-Z]\.|et\s+al\b)", right):
            continue
        # If left ends with CJK, "等", "et al", or multi-letter word, this is the author/title break
        if re.search(r"(?:[\u4e00-\u9fff]|et\s+al|[A-Za-z]{2,})$", left, re.I):
            return _strip_trailing_punct(left), _strip_trailing_punct(right)
        # GB/T English surname + space-separated uppercase initials ("Atwater H A. The promise...")
        if re.search(r"[A-Za-z]{2,}\s+(?:[A-Z]\s+){0,2}[A-Z]$", left):
            return _strip_trailing_punct(left), _strip_trailing_punct(right)
    return None, _strip_trailing_punct(text)


def _split_top_level_commas(text: str) -> list[str]:
    """Split on commas outside parentheses."""
    parts: list[str] = []
    depth = 0
    start = 0
    for idx, ch in enumerate(text):
        if ch in "([（":
            depth += 1
        elif ch in ")]）" and depth > 0:
            depth -= 1
        elif ch == "," and depth == 0:
            parts.append(text[start:idx].strip())
            start = idx + 1
    parts.append(text[start:].strip())
    return [p for p in parts if p]


def _split_title_venue_by_period(rest: str) -> tuple[str | None, str | None]:
    """Split `<Title>. <Venue>` skipping abbreviations like `vs.` or `U.S.`."""
    cleaned = _clean_ws(rest)
    if not cleaned:
        return None, None
    for m in re.finditer(r"([.?!])\s+(?=[A-Z\u4e00-\u9fff])", cleaned):
        left = cleaned[: m.start()].strip()
        right = cleaned[m.end() :].strip()
        if len(left) < 8:
            continue
        if re.search(r"\b(?:vs|et\s+al|Dr|Mr|Ms|Prof|Fig|Eq|No|Vol)$", left, re.I):
            continue
        return _strip_trailing_punct(left), _strip_trailing_punct(right)
    return _strip_trailing_punct(cleaned), None


def _parse_citation_metadata(raw_text: str) -> dict[str, str | None]:
    """Parse structured bibliographic fields from a citation string (0 tokens)."""
    normalized = unicodedata.normalize("NFKC", raw_text or "")
    # Restore common ligatures & strip leading citation label "[1] " / "1. "
    working = _clean_ws(normalized)
    working = _CIT_PREFIX_NUM_RE.sub("", working).strip()
    working = _CIT_RUNNING_HEADER_RE.sub("", working).strip()
    working = _CIT_DB_TAGS_RE.sub("", working).strip()

    doi: str | None = None
    arxiv_id: str | None = None
    body_no_ids = working

    m_doi_pref = _CIT_DOI_PREFIXED_RE.search(working)
    if m_doi_pref:
        doi = re.sub(r"\s+", "", m_doi_pref.group(1)).rstrip(".,)];:")
        body_no_ids = (working[: m_doi_pref.start()] + " " + working[m_doi_pref.end() :]).strip()
    else:
        m_doi_bare = _CIT_DOI_BARE_RE.search(working)
        if m_doi_bare:
            doi = m_doi_bare.group(1).rstrip(".,)];:")
            body_no_ids = (working[: m_doi_bare.start()] + " " + working[m_doi_bare.end() :]).strip()

    m_arxiv = _CIT_ARXIV_RE.search(body_no_ids)
    if m_arxiv:
        arxiv_id = m_arxiv.group(1).strip().rstrip(".,)];:")
        body_no_ids = (body_no_ids[: m_arxiv.start()] + " " + body_no_ids[m_arxiv.end() :]).strip()

    body_no_ids = _clean_ws(body_no_ids)

    # Extract publication year (prefer last parenthesized year, else last plausible bare year outside title)
    year: str | None = None
    paren_years = _CIT_PAREN_YEAR_RE.findall(body_no_ids)
    if paren_years:
        year = paren_years[-1]

    authors: str | None = None
    title: str | None = None
    venue_raw: str | None = None

    # Style 1: Chinese / GB/T 7714 (`Authors. Title[J]. Journal, Year, Vol(Issue): Pages.`)
    m_gbt = _CIT_GBT_RE.match(body_no_ids)
    if m_gbt:
        authors, title = _split_gbt_authors_title(m_gbt.group("head"))
        venue_raw = m_gbt.group("tail")
        if year is None:
            tail_years = _CIT_BARE_YEAR_RE.findall(venue_raw or "")
            if tail_years:
                year = tail_years[-1]

    # Style 2: Quoted title (IEEE / Optics Express / OSA / ACM / SPIE)
    if title is None:
        m_quote = _CIT_QUOTED_TITLE_RE.search(body_no_ids)
        if m_quote:
            quoted = next(g for g in m_quote.groups() if g is not None)
            title = _strip_trailing_punct(quoted)
            authors = _strip_trailing_punct(body_no_ids[: m_quote.start()])
            venue_raw = body_no_ids[m_quote.end() :].strip()
            if year is None:
                v_years = _CIT_BARE_YEAR_RE.findall(venue_raw)
                if v_years:
                    year = v_years[-1]

    # Style 3a: APA (`Author, A. (2021). Title. Journal...`)
    if title is None:
        m_apa = _CIT_APA_RE.match(body_no_ids)
        if m_apa:
            authors = _strip_trailing_punct(m_apa.group("authors"))
            year = year or m_apa.group(2)
            title, venue_raw = _split_title_venue_by_period(m_apa.group("rest"))

    # Style 3b: Period-delimited (Nature / Science / Springer / MDPI)
    if title is None:
        # Case 1: "... et al. Title. Venue..." (space, not comma, right after "et al.")
        m_etal = re.search(r"\bet\s+al\.\s+(?=[A-Z\u4e00-\u9fff])", body_no_ids)
        if m_etal:
            authors = _strip_trailing_punct(body_no_ids[: m_etal.end()])
            title, venue_raw = _split_title_venue_by_period(body_no_ids[m_etal.end() :])
        else:
            # Case 2: Semicolon-separated authors (MDPI: "Rothenhäusler, B.; Knoll, W. Title. Venue")
            # or single "Surname, A.B. Title. Venue"
            m_semi = re.match(
                r"^(?P<auth>(?:[^;]{2,50};\s*)+(?:[A-ZÀ-ÖØ-Þ][^;]{1,42}?\.(?:\s*[A-Z]\.)*|et\s+al\.))\s+"
                r"(?P<rest>[A-Z\u4e00-\u9fff][A-Za-z\u4e00-\u9fff0-9\-].{8,})$",
                body_no_ids,
            )
            if not m_semi:
                m_semi = re.match(
                    r"^(?P<auth>[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ'\-]{1,28},\s+(?:[A-Z]\.[\s-]*){1,3})\s+"
                    r"(?P<rest>[A-Z\u4e00-\u9fff].{10,})$",
                    body_no_ids,
                )
            if m_semi:
                authors = _strip_trailing_punct(m_semi.group("auth"))
                title, venue_raw = _split_title_venue_by_period(m_semi.group("rest"))

    # Style 4: IOP (`Authors 2019 Title Journal Vol Pages`)
    if title is None:
        m_iop = _CIT_IOP_RE.match(body_no_ids)
        if m_iop and re.search(r"(?:,|and\s|et\s+al|[A-Z]\b)", m_iop.group("authors")):
            authors = _strip_trailing_punct(m_iop.group("authors"))
            year = year or m_iop.group(2)
            rest = m_iop.group("rest").strip()
            # Split journal+volume tail like "Opt. Express 27 19119-29" or "Nature 332 615-617"
            m_jtail = re.search(
                r"\s+((?:[A-Z][A-Za-z.]*\s+){1,5}\d+(?:\(\d+\))?\s+[\dA-Za-z–-]+)$",
                rest,
            )
            if m_jtail and m_jtail.start() >= 10:
                title = _strip_trailing_punct(rest[: m_jtail.start()])
                venue_raw = m_jtail.group(1)
            else:
                title, venue_raw = _split_title_venue_by_period(rest)

    # Style 5: Comma-delimited unquoted (Elsevier / Optics Communications / Books)
    if title is None:
        segments = _split_top_level_commas(body_no_ids)
        if len(segments) >= 2:
            author_segs: list[str] = []
            idx = 0
            while idx < len(segments) - 1:
                seg = segments[idx]
                if _CIT_AUTHOR_SEG_RE.match(seg) or (
                    len(seg) <= 32
                    and (re.search(r"\b[A-Z]\.", seg) or seg.lower().startswith("et al"))
                ):
                    author_segs.append(seg)
                    idx += 1
                    if seg.lower().startswith("et al"):
                        break
                else:
                    break
            if author_segs and idx < len(segments):
                authors = _strip_trailing_punct(", ".join(author_segs))
                remaining = segments[idx:]
                # Book style: "Title of Book (Cambridge University Press, 2009)"
                m_book = re.match(r"^(?P<bt>.{8,}?)\s*\((?P<pub>[^()]{4,})\)\.?$", remaining[0])
                if m_book and len(remaining) == 1:
                    title = _strip_trailing_punct(m_book.group("bt"))
                    venue_raw = m_book.group("pub")
                elif m_book and len(remaining) == 2 and re.search(r"ed\.|vol\.|pp\.", remaining[1], re.I):
                    title = _strip_trailing_punct(m_book.group("bt"))
                    venue_raw = m_book.group("pub")
                else:
                    # Keep multi-clause titles containing commas together until the venue segment begins
                    venue_start: int | None = None
                    for r_idx in range(1, len(remaining)):
                        if _CIT_VENUE_SEG_RE.search(remaining[r_idx]):
                            venue_start = r_idx
                            break
                    if venue_start is not None:
                        title = _strip_trailing_punct(", ".join(remaining[:venue_start]))
                        venue_raw = ", ".join(remaining[venue_start:])
                    else:
                        title = _strip_trailing_punct(remaining[0])
                        venue_raw = ", ".join(remaining[1:]) if len(remaining) > 1 else None

    if year is None:
        search_area = venue_raw or body_no_ids
        bare_years = _CIT_BARE_YEAR_RE.findall(search_area)
        if not bare_years and search_area != body_no_ids:
            bare_years = _CIT_BARE_YEAR_RE.findall(body_no_ids)
        if bare_years:
            year = bare_years[-1]

    venue = _clean_venue(venue_raw, year)
    if not venue and arxiv_id:
        venue = "arXiv"

    return {
        "authors": authors,
        "title": title,
        "venue": venue,
        "year": year,
        "doi": doi,
        "arxiv_id": arxiv_id,
    }


def _normalize_match_text(text: str) -> tuple[str, set[str]]:
    """Normalize text for high-precision title comparison across English & CJK."""
    norm = unicodedata.normalize("NFKC", text or "").lower()
    norm = re.sub(r"[^\w\u4e00-\u9fff]+", " ", norm)
    norm = re.sub(r"\s+", " ", norm).strip()
    tokens: set[str] = set()
    for word in re.findall(r"[a-z0-9]{2,}", norm):
        if word not in _TITLE_STOPWORDS:
            tokens.add(word)
    # Also include CJK character bigrams for Chinese papers
    for cjk_run in re.findall(r"[\u4e00-\u9fff]{2,}", norm):
        for i in range(len(cjk_run) - 1):
            tokens.add(cjk_run[i : i + 2])
    return norm, tokens


def _match_citation_to_library(
    meta: dict[str, str | None],
    raw_text: str,
    current_paper_id: str | None,
    library_papers: list[PaperSummary] | None,
) -> tuple[str | None, str | None]:
    """Match a parsed citation against local PaperLens library papers with high precision."""
    if not library_papers:
        return None, None

    norm_doi = (meta.get("doi") or "").strip().lower()
    doi_variants = (
        {norm_doi, norm_doi.replace("/", "_"), norm_doi.replace("/", "-")}
        if len(norm_doi) >= 8
        else set()
    )

    cit_title = meta.get("title")
    c_norm, c_tokens = _normalize_match_text(cit_title or "")
    raw_norm, _ = _normalize_match_text(raw_text)

    best_score = 0.0
    best_match: tuple[str, str] | None = None

    for paper in library_papers:
        if current_paper_id is not None and paper.id == current_paper_id:
            continue

        # 1. Exact normalized DOI match in paper title or filename
        if doi_variants:
            haystack = f"{paper.title or ''} {paper.filename or ''}".lower()
            if any(dv in haystack for dv in doi_variants):
                return paper.id, paper.title

        # 2. High-precision title match (against paper.title and descriptive filename stem)
        candidates = [paper.title]
        stem = Path(paper.filename).stem if paper.filename else ""
        if stem and stem.lower() != (paper.title or "").lower():
            candidates.append(stem)

        for cand_str in candidates:
            p_norm, p_tokens = _normalize_match_text(cand_str)
            if not p_norm:
                continue
            has_cjk = bool(re.search(r"[\u4e00-\u9fff]{4,}", p_norm))
            min_sub_len = 10 if has_cjk else 24

            score = 0.0
            if c_norm:
                # Exact or high-ratio normalized substring match
                if len(c_norm) >= min_sub_len and len(p_norm) >= min_sub_len:
                    if c_norm == p_norm:
                        score = 1.0
                    elif c_norm in p_norm or p_norm in c_norm:
                        len_ratio = min(len(c_norm), len(p_norm)) / max(len(c_norm), len(p_norm))
                        if len_ratio >= 0.72:
                            score = max(score, 0.90 + 0.09 * len_ratio)

                # Substantive word-token Jaccard / containment match
                if len(c_tokens) >= 4 and len(p_tokens) >= 4:
                    inter = len(c_tokens & p_tokens)
                    if inter >= 4:
                        union = len(c_tokens | p_tokens)
                        jaccard = inter / union
                        containment = inter / min(len(c_tokens), len(p_tokens))
                        if jaccard >= 0.72:
                            score = max(score, jaccard)
                        elif containment >= 0.88 and jaccard >= 0.62 and min(len(c_tokens), len(p_tokens)) >= 5:
                            score = max(score, jaccard)
            else:
                # Fallback when citation title could not be parsed cleanly: exact full title containment only
                if len(p_norm) >= min_sub_len and len(p_tokens) >= 4 and p_norm in raw_norm:
                    score = max(score, 0.85)

            if score > best_score:
                best_score = score
                best_match = (paper.id, paper.title)

    if best_match is not None:
        return best_match
    return None, None


def _extract_citations(
    blocks: list[BlockItem],
    doc: pymupdf.Document | None,
    *,
    current_paper_id: str | None = None,
    library_papers: list[PaperSummary] | None = None,
) -> list[CitationRefItem]:
    if not blocks:
        return []

    ref_heading_idx: int | None = None
    for idx, blk in enumerate(blocks):
        if _REFERENCES_HEADING_RE.match(_clean_ws(blk.source_text)):
            ref_heading_idx = idx
            break

    target_blocks: list[BlockItem] = []
    has_explicit_heading = ref_heading_idx is not None
    if ref_heading_idx is not None:
        for blk in blocks[ref_heading_idx + 1 :]:
            if blk.block_type == "heading" and _APPENDIX_HEADING_RE.match(_clean_ws(blk.source_text)):
                break
            if blk.block_type in ("text", "heading"):
                target_blocks.append(blk)
    else:
        start_idx = len(blocks) // 2 if len(blocks) > 10 else 0
        target_blocks = [b for b in blocks[start_idx:] if b.block_type == "text"]

    if not target_blocks:
        return []

    parsed_entries: dict[str, CitationRefItem] = {}

    def save_entry(label: str, text: str, page_num: int, block_id: str | None) -> None:
        cleaned_label = label.strip()
        if not cleaned_label.isdigit():
            return
        body = _truncate_citation(text)
        if not body:
            return
        if not has_explicit_heading:
            # Guard against false positives like "[1] shows..." outside a References section
            if not (_BIB_YEAR_RE.search(body) or _AUTHOR_HINT_RE.search(body)):
                return
        prev = parsed_entries.get(cleaned_label)
        if prev is None or len(body) > len(prev.text):
            meta = _parse_citation_metadata(body)
            matched_id, matched_title = _match_citation_to_library(
                meta,
                body,
                current_paper_id,
                library_papers,
            )
            parsed_entries[cleaned_label] = CitationRefItem(
                id=f"ref-{cleaned_label}",
                label=cleaned_label,
                display_label=f"[{cleaned_label}]",
                text=body,
                page_num=page_num,
                block_id=block_id,
                authors=meta["authors"],
                title=meta["title"],
                venue=meta["venue"],
                year=meta["year"],
                doi=meta["doi"],
                arxiv_id=meta["arxiv_id"],
                matched_paper_id=matched_id,
                matched_paper_title=matched_title,
            )

    # First try line-faithful extraction from the PyMuPDF pages covering target_blocks.
    used_pdf_lines = False
    if doc is not None and has_explicit_heading:
        ref_heading_blk = blocks[ref_heading_idx]  # type: ignore[index]
        start_page = ref_heading_blk.page_num
        end_page = max(b.page_num for b in target_blocks)
        target_by_page: dict[int, list[BlockItem]] = {}
        for tb in target_blocks:
            target_by_page.setdefault(tb.page_num, []).append(tb)

        cur_label: str | None = None
        cur_parts: list[str] = []
        cur_page = start_page
        cur_block_id: str | None = None
        stop_all = False

        def flush_cur() -> None:
            nonlocal cur_label, cur_parts, cur_block_id
            if cur_label is not None and cur_parts:
                save_entry(cur_label, " ".join(cur_parts), cur_page, cur_block_id)
            cur_label = None
            cur_parts = []
            cur_block_id = None

        last_num = 0
        for pnum in range(start_page, min(end_page, doc.page_count) + 1):
            if stop_all:
                break
            p_blocks = target_by_page.get(pnum, [])
            if not p_blocks:
                continue
            page = doc[pnum - 1]
            blk_order = {tb.id: idx for idx, tb in enumerate(p_blocks)}
            ordered_lines: list[tuple[int, float, float, tuple[float, float, float, float], str, str]] = []
            for lbox, ltext in _extract_page_lines(page):
                matched_id = _find_overlapping_block_id(p_blocks, lbox)
                if matched_id is None:
                    continue
                ordered_lines.append((blk_order[matched_id], lbox[1], lbox[0], lbox, ltext, matched_id))
            # Group lines on the same visual baseline (within 3pt, no rounding boundary glitch)
            # so left-side markers like "1." always precede their text even with sub-point skew.
            def _sort_by_visual_row(
                group: list[tuple[int, float, float, tuple[float, float, float, float], str, str]],
            ) -> list[tuple[int, float, float, tuple[float, float, float, float], str, str]]:
                by_y = sorted(group, key=lambda it: (it[1], it[2]))
                rows: list[list[tuple[int, float, float, tuple[float, float, float, float], str, str]]] = []
                for entry in by_y:
                    if rows and abs(entry[1] - rows[-1][0][1]) <= 3.0:
                        rows[-1].append(entry)
                    else:
                        rows.append([entry])
                out: list[tuple[int, float, float, tuple[float, float, float, float], str, str]] = []
                for row in rows:
                    row.sort(key=lambda it: it[2])
                    out.extend(row)
                return out

            page_w = float(page.rect.width)
            mid_x = page_w / 2.0
            gutter = page_w * 0.03
            has_two_cols = (
                any(it[3][2] <= mid_x + gutter for it in ordered_lines)
                and any(it[3][0] >= mid_x - gutter for it in ordered_lines)
                and not any((it[3][2] - it[3][0]) >= page_w * 0.56 for it in ordered_lines)
            )
            if has_two_cols:
                left = [it for it in ordered_lines if (it[3][0] + it[3][2]) / 2.0 < mid_x]
                right = [it for it in ordered_lines if (it[3][0] + it[3][2]) / 2.0 >= mid_x]
                ordered_lines = _sort_by_visual_row(left) + _sort_by_visual_row(right)
            else:
                ordered_lines = _sort_by_visual_row(ordered_lines)

            for _, _, _, lbox, ltext, matched_id in ordered_lines:
                if _REFERENCES_HEADING_RE.match(ltext):
                    continue
                if _APPENDIX_HEADING_RE.match(ltext):
                    flush_cur()
                    stop_all = True
                    break

                m_br = _CITATION_BRACKET_START_RE.match(ltext)
                if m_br:
                    flush_cur()
                    cur_label = m_br.group(1)
                    last_num = int(cur_label)
                    cur_parts = [f"[{cur_label}] {m_br.group(2).strip()}".strip()]
                    cur_page = pnum
                    cur_block_id = matched_id
                    continue

                m_num = _CITATION_NUMBERED_START_RE.match(ltext)
                if m_num:
                    cand_num = int(m_num.group(1))
                    if (last_num == 0 and cand_num == 1) or (
                        last_num > 0 and last_num < cand_num <= last_num + 5
                    ):
                        flush_cur()
                        cur_label = str(cand_num)
                        last_num = cand_num
                        cur_parts = [f"[{cur_label}] {m_num.group(2).strip()}".strip()]
                        cur_page = pnum
                        cur_block_id = matched_id
                        continue

                m_num_only = _CITATION_NUMBERED_ONLY_RE.match(ltext)
                if m_num_only:
                    cand_num = int(m_num_only.group(1))
                    if (last_num == 0 and cand_num == 1) or (
                        last_num > 0 and last_num < cand_num <= last_num + 5
                    ):
                        flush_cur()
                        cur_label = str(cand_num)
                        last_num = cand_num
                        cur_parts = [f"[{cur_label}]"]
                        cur_page = pnum
                        cur_block_id = matched_id
                        continue

                if cur_label is not None:
                    cur_parts.append(ltext)
        flush_cur()
        used_pdf_lines = bool(parsed_entries)

    # Fallback (or when no explicit PDF is available): parse from ordered BlockItem texts.
    if not used_pdf_lines:
        cur_label = None
        cur_parts = []
        cur_page = target_blocks[0].page_num
        cur_block_id = None
        last_num = 0

        def flush_block_cur() -> None:
            nonlocal cur_label, cur_parts, cur_block_id
            if cur_label is not None and cur_parts:
                save_entry(cur_label, " ".join(cur_parts), cur_page, cur_block_id)
            cur_label = None
            cur_parts = []
            cur_block_id = None

        for blk in target_blocks:
            text = _clean_ws(blk.source_text)
            if not text:
                continue

            # Split multi-reference blocks containing "[1] ... [2] ..."
            starts_with_bracket = bool(re.match(r"^\[\d{1,3}\]\s+", text))
            if (has_explicit_heading and re.search(r"(?:^|\s+)\[\d{1,3}\]\s+", text)) or starts_with_bracket:
                matches = list(_CITATION_BRACKET_SPLIT_RE.finditer(text))
                if matches:
                    prefix = text[: matches[0].start()].strip()
                    if prefix and cur_label is not None:
                        cur_parts.append(prefix)
                    for i, m in enumerate(matches):
                        flush_block_cur()
                        label = m.group(1)
                        seg_end = matches[i + 1].start() if i + 1 < len(matches) else len(text)
                        seg_body = text[m.end() : seg_end].strip()
                        cur_label = label
                        last_num = int(label)
                        cur_parts = [f"[{label}] {seg_body}".strip()]
                        cur_page = blk.page_num
                        cur_block_id = blk.id
                    continue

            if has_explicit_heading:
                # Split numeric references like "1. Author... 2. Author..." when sequential
                m_num = _CITATION_NUMBERED_START_RE.match(text)
                if m_num:
                    cand_num = int(m_num.group(1))
                    if (last_num == 0 and cand_num == 1) or (
                        last_num > 0 and last_num < cand_num <= last_num + 5
                    ):
                        flush_block_cur()
                        cur_label = str(cand_num)
                        last_num = cand_num
                        cur_parts = [f"[{cur_label}] {m_num.group(2).strip()}".strip()]
                        cur_page = blk.page_num
                        cur_block_id = blk.id
                        continue
                if cur_label is not None:
                    cur_parts.append(text)
        flush_block_cur()

    items = list(parsed_entries.values())
    items.sort(key=lambda it: int(it.label))
    return items


def extract_paper_references(
    paper_id: str,
    pdf_path: Path | None,
    blocks: list[BlockItem],
    sentences: list[SentenceItem],
    page_sizes: dict[str, PageSize],
    library_papers: list[PaperSummary] | None = None,
) -> PaperReferencesResponse:
    """Extract structured figures/tables, equations, and bibliography citations (0 API tokens)."""
    doc: pymupdf.Document | None = None
    try:
        if pdf_path is not None and pdf_path.is_file():
            try:
                doc = pymupdf.open(str(pdf_path))
            except Exception:
                doc = None

        figures = _extract_figures_and_tables(paper_id, blocks, sentences, page_sizes, doc)
        equations = _extract_equations(paper_id, blocks, page_sizes, doc)
        citations = _extract_citations(
            blocks,
            doc,
            current_paper_id=paper_id,
            library_papers=library_papers,
        )
        return PaperReferencesResponse(
            paper_id=paper_id,
            figures=figures,
            equations=equations,
            citations=citations,
        )
    finally:
        if doc is not None:
            doc.close()


_POSSIBLE_REFERENCE = re.compile(
    r"(?:fig(?:ure)?s?\.?|tab(?:le)?s?\.?|eq(?:uation)?s?\.?|图|表|式)\s*[(（]?\s*[sS]?\d"
    r"|\[\s*\d+|[(（]\d+(?:[.-]\d+)?[)）]\s*式", re.I
)


def reference_lines(pdf_path: Path, page_num: int) -> list[dict]:
    """Return exact glyph rectangles only on lines that may contain a link.

    Coordinates are relative to the rendered (rotated) PDF. The client shares
    the same label resolver between this overlay and the reflow reader.
    """
    result = []
    with pymupdf.open(str(pdf_path)) as doc:
        if not 1 <= page_num <= doc.page_count:
            raise LookupError("未找到该页。")
        page = doc[page_num - 1]
        rect = page.rect
        rotation = page.rotation_matrix
        data = page.get_text("rawdict", flags=pymupdf.TEXTFLAGS_TEXT)
        for block in data["blocks"]:
            for line in block.get("lines", []):
                glyphs = [c for span in line["spans"] for c in span["chars"]]
                text = "".join(c["c"] for c in glyphs)
                if not _POSSIBLE_REFERENCE.search(text) or len(text) > 2000:
                    continue
                boxes = []
                for char in glyphs:
                    r = pymupdf.Rect(char["bbox"]) * rotation
                    box = (round(r.x0 / rect.width, 6), round(r.y0 / rect.height, 6),
                           round(r.x1 / rect.width, 6), round(r.y1 / rect.height, 6))
                    boxes.extend([box] * len(char["c"]))
                result.append({"text": text, "boxes": boxes})
    return result


def render_page_crop_png(
    pdf_path: Path,
    page_num: int,
    x0: float,
    y0: float,
    x1: float,
    y1: float,
    *,
    dpi: int = 160,
) -> bytes:
    """Render a normalized [x0, y0, x1, y1] region of a PDF page as PNG bytes."""
    if not pdf_path.is_file():
        raise FileNotFoundError(f"PDF file not found: {pdf_path}")
    if dpi <= 0 or dpi > 600:
        raise ValueError(f"Invalid DPI: {dpi}")

    for name, val in (("x0", x0), ("y0", y0), ("x1", x1), ("y1", y1)):
        if not math.isfinite(val):
            raise ValueError(f"Coordinate {name} must be finite.")

    if x0 < 0.0 or y0 < 0.0 or x1 > 1.0 or y1 > 1.0:
        raise ValueError("Crop coordinates must lie within [0.0, 1.0].")
    if x0 >= x1 or y0 >= y1:
        raise ValueError("Crop coordinates must satisfy x0 < x1 and y0 < y1.")
    if (x1 - x0) < MIN_CROP_SPAN or (y1 - y0) < MIN_CROP_SPAN or (x1 - x0) * (y1 - y0) < MIN_CROP_AREA:
        raise ValueError("Crop area is too small.")

    with pymupdf.open(str(pdf_path)) as doc:
        if page_num < 1:
            raise ValueError(f"Invalid page number: {page_num}")
        if page_num > doc.page_count:
            raise LookupError(f"Page {page_num} out of range (1..{doc.page_count}).")
        page = doc[page_num - 1]
        rect = page.rect
        clip = pymupdf.Rect(
            rect.x0 + x0 * rect.width,
            rect.y0 + y0 * rect.height,
            rect.x0 + x1 * rect.width,
            rect.y0 + y1 * rect.height,
        )
        scale = dpi / 72.0
        est_w = clip.width * scale
        est_h = clip.height * scale
        if max(est_w, est_h) > MAX_CROP_DIM_PX:
            scale *= MAX_CROP_DIM_PX / max(est_w, est_h)
        pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), clip=clip, alpha=False)
        return pix.tobytes("png")
