"""PyMuPDF academic paper parser with column-aware reading order, sentence splitting, and figure extraction."""

from __future__ import annotations

import hashlib
import re
import statistics
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pymupdf


# Known hyphenated compound prefixes that should keep their hyphen across line breaks.
KEEP_HYPHEN_PREFIXES = {
    "near",
    "mid",
    "far",
    "sub",
    "non",
    "multi",
    "high",
    "low",
    "full",
    "half",
    "two",
    "three",
    "four",
    "cross",
    "self",
    "ultra",
    "wide",
    "long",
    "short",
    "single",
    "double",
    "broad",
    "angle",
    "phase",
    "wave",
    "polarization",
    "wavelength",
    "diffraction",
    "fabry",
    "in",
    "out",
    "all",
    "on",
    "off",
    "well",
    "free",
    "zero",
    "first",
    "second",
    "third",
    "q",
    "f",
}

ABBREVIATIONS = (
    "Fig.",
    "Figs.",
    "Eq.",
    "Eqs.",
    "Ref.",
    "Refs.",
    "Sec.",
    "Secs.",
    "Tab.",
    "No.",
    "Vol.",
    "Dr.",
    "Prof.",
    "Mr.",
    "Mrs.",
    "Ms.",
    "Inc.",
    "Ltd.",
    "Corp.",
    "Co.",
    "St.",
    "vs.",
    "etc.",
    "al.",
    "e.g.",
    "i.e.",
    "cf.",
    "approx.",
    "ca.",
    "resp.",
    "Jan.",
    "Feb.",
    "Mar.",
    "Apr.",
    "Jun.",
    "Jul.",
    "Aug.",
    "Sep.",
    "Sept.",
    "Oct.",
    "Nov.",
    "Dec.",
)

SECTION_HEADING_RE = re.compile(
    r"^(?:"
    r"(?:abstract|introduction|background|methods?|methodology|theory|design(?:\s+principles?)?|"
    r"simulation|fabrication|experiments?|experimental(?:\s+setup)?|results?(?:\s+and\s+discussion)?|"
    r"discussion|conclusions?|summary|acknowledg(?:e)?ments?|references|appendix)"
    r"|"
    r"(?:\d+(?:\.\d+)*\.?\s+[A-Z][^\n]{1,110})"
    r"|"
    r"(?:[IVXLCDM]+\.\s+[A-Z][^\n]{1,110})"
    r")$",
    re.IGNORECASE,
)

EQUATION_SYMBOLS = set("=∑∫∂∇λφπ√±×≈≤≥∝∞θωμϵεΔΩ→←↔")

LIGATURE_MAP = str.maketrans(
    {
        "\ufb00": "ff",
        "\ufb01": "fi",
        "\ufb02": "fl",
        "\ufb03": "ffi",
        "\ufb04": "ffl",
        "\u00a0": " ",
        "\u200b": "",
        "\u00ad": "-",
        "\u2010": "-",
        "\u2011": "-",
        "\ua78f": "·",
    }
)


@dataclass
class RawBlock:
    page_num: int
    bbox: tuple[float, float, float, float]
    block_type: str
    source_text: str
    image_path: str | None = None
    font_size: float = 10.0
    is_bold: bool = False


@dataclass
class ParsedPaper:
    title: str
    page_count: int
    file_hash: str
    blocks: list[dict[str, Any]]
    sentences: list[dict[str, Any]]
    page_sizes: dict[str, dict[str, float]]


def read_page_sizes(pdf_path: Path) -> dict[str, dict[str, float]]:
    """Return {"1": {"width": w, "height": h}, ...} in PDF points (same space as block bboxes)."""
    with pymupdf.open(str(pdf_path)) as doc:
        return {
            str(idx + 1): {
                "width": round(float(doc[idx].rect.width), 2),
                "height": round(float(doc[idx].rect.height), 2),
            }
            for idx in range(doc.page_count)
        }


def compute_file_hash(file_path: Path) -> str:
    """Compute SHA-256 hex digest of a file."""
    digest = hashlib.sha256()
    with file_path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def normalize_text(text: str) -> str:
    """Normalize ligatures and whitespace."""
    return text.translate(LIGATURE_MAP)


def join_wrapped_lines(lines: list[str]) -> str:
    """Join wrapped PDF lines while repairing line-break hyphenation accurately."""
    cleaned_lines = [normalize_text(line).strip() for line in lines if line.strip()]
    if not cleaned_lines:
        return ""

    result = cleaned_lines[0]
    for next_line in cleaned_lines[1:]:
        if result.endswith("-") and next_line and next_line[0].islower():
            prefix_match = re.search(r"([A-Za-z]+)-$", result)
            prefix = prefix_match.group(1).lower() if prefix_match else ""
            if prefix in KEEP_HYPHEN_PREFIXES:
                result = f"{result}{next_line}"
            else:
                result = f"{result[:-1]}{next_line}"
        else:
            result = f"{result} {next_line}"

    result = re.sub(r"\s+", " ", result).strip()
    return result


def split_sentences(text: str) -> list[str]:
    """Split English academic prose into clean sentences, protecting abbreviations and decimals."""
    cleaned = re.sub(r"\s+", " ", normalize_text(text)).strip()
    if not cleaned:
        return []

    sentinel = "\u241f"
    protected = cleaned

    # Protect URLs / bare domains so dots inside URLs never trigger splits
    protected = re.sub(
        r"(?:https?://|www\.)\S+",
        lambda m: m.group(0).replace(".", sentinel),
        protected,
    )

    # Protect decimals such as 1.55 or 0.85
    protected = re.sub(r"(\d)\.(\d)", rf"\1{sentinel}\2", protected)

    # Protect known abbreviations (case-insensitive for common Latin ones, exact for capitalized ones)
    for abbr in ABBREVIATIONS:
        escaped = re.escape(abbr)
        replacement = abbr.replace(".", sentinel)
        protected = re.sub(rf"(?<!\w){escaped}", replacement, protected)

    # Protect figure/table/equation caption labels such as "Fig. 1." or "Table 2."
    protected = re.sub(
        rf"\b((?:Fig|Figs|Figure|Figures|Tab|Table|Eq|Eqs|Sec|Section)(?:{sentinel})?\s*\d+[A-Za-z]?)\.",
        rf"\1{sentinel}",
        protected,
    )

    # Protect multi-part dotted abbreviations like U.S.A., Ph.D.
    protected = re.sub(
        r"\b([A-Za-z])\.([A-Za-z])\.",
        rf"\1{sentinel}\2{sentinel}",
        protected,
    )

    # Protect single capital initials before a surname (e.g., "J. Smith", "M. A. Born")
    protected = re.sub(
        r"\b([A-Z])\.(?=\s+[A-Z][a-z])",
        rf"\1{sentinel}",
        protected,
    )

    # Split after sentence-ending punctuation (+ optional quotes/parens/bracket citations):
    # 1) followed by whitespace and a likely sentence starter, OR
    # 2) missing-space PDF glue such as "immersion.To", "Eq. (6).By", or "[26].This".
    split_marker = "\u241e"
    protected = re.sub(
        r'([.!?](?:["\'\)\]]|\[\d+(?:[\s,\-–]+\d+)*\])*)\s+(?=(?:["\'\(\[]?[A-Z0-9]))',
        rf"\1{split_marker}",
        protected,
    )
    protected = re.sub(
        r'([a-z\)\]][.!?](?:["\'\)\]]|\[\d+(?:[\s,\-–]+\d+)*\])*)(?=(?:["\'\(\[]?(?:[A-Z][a-z]|[AI]\s)))',
        rf"\1{split_marker}",
        protected,
    )
    parts = protected.split(split_marker)

    sentences: list[str] = []
    for part in parts:
        restored = part.replace(sentinel, ".").strip()
        if not restored:
            continue
        # Merge stray short fragment like "[1]" or "2." back into previous sentence if split occurred
        if sentences and len(restored) <= 4 and re.fullmatch(r"[\[\(\d.,\-\s\)\]]+", restored):
            sentences[-1] = f"{sentences[-1]} {restored}"
            continue
        sentences.append(restored)

    return sentences or [cleaned]


def _extract_block_text_and_style(block_dict: dict[str, Any]) -> tuple[str, float, bool, int]:
    """Extract joined text, dominant font size, bold flag, and line count from a PyMuPDF text block."""
    lines_text: list[str] = []
    font_sizes: list[tuple[float, int]] = []
    bold_chars = 0
    total_chars = 0

    for line in block_dict.get("lines", []):
        span_texts: list[str] = []
        for span in line.get("spans", []):
            txt = span.get("text", "")
            if not txt:
                continue
            span_texts.append(txt)
            stripped_len = len(txt.strip())
            if stripped_len > 0:
                size = float(span.get("size", 10.0))
                font_sizes.append((size, stripped_len))
                total_chars += stripped_len
                flags = int(span.get("flags", 0))
                font_name = str(span.get("font", "")).lower()
                if (flags & 16) or "bold" in font_name or "black" in font_name:
                    bold_chars += stripped_len
        line_joined = "".join(span_texts).strip()
        if line_joined:
            lines_text.append(line_joined)

    if not lines_text:
        return "", 10.0, False, 0

    dominant_size = 10.0
    if font_sizes:
        # Weighted dominant font size
        bucket: dict[float, int] = {}
        for size, weight in font_sizes:
            rounded = round(size, 1)
            bucket[rounded] = bucket.get(rounded, 0) + weight
        dominant_size = max(bucket.items(), key=lambda item: item[1])[0]

    is_bold = total_chars > 0 and (bold_chars / total_chars) >= 0.65
    return join_wrapped_lines(lines_text), dominant_size, is_bold, len(lines_text)


def _is_page_artifact(text: str, bbox: tuple[float, float, float, float], page_height: float) -> bool:
    """Filter out lone page numbers and tiny running footers."""
    stripped = text.strip()
    if not stripped:
        return True
    _, y0, _, y1 = bbox
    near_edge = y1 < page_height * 0.06 or y0 > page_height * 0.94
    if near_edge and len(stripped) <= 12 and re.fullmatch(r"(?:page\s*)?\d+(?:\s*/\s*\d+)?", stripped, re.IGNORECASE):
        return True
    return False


def _classify_text_block(
    text: str,
    font_size: float,
    is_bold: bool,
    line_count: int,
    body_font_size: float,
) -> str:
    """Classify a text block as heading, equation, or text."""
    stripped = text.strip()

    # Check equation first: short formula with '=' or heavy math symbols
    if len(stripped) <= 220 and line_count <= 3:
        math_count = sum(1 for ch in stripped if ch in EQUATION_SYMBOLS)
        words = re.findall(r"[A-Za-z]{3,}", stripped)
        has_eq_num = bool(re.search(r"\(\d+\)\s*$", stripped))
        if "=" in stripped and (has_eq_num or (len(words) <= 5 and math_count >= 2)):
            return "equation"
        if math_count >= 4 and len(words) <= 4:
            return "equation"

    # Check heading: large font or bold section heading
    if len(stripped) <= 180 and line_count <= 3:
        if font_size >= body_font_size * 1.15 and not stripped.endswith("."):
            return "heading"
        if SECTION_HEADING_RE.match(stripped) and (is_bold or font_size >= body_font_size * 1.03):
            return "heading"
        if is_bold and len(stripped) <= 80 and not stripped.endswith(".") and not stripped.lower().startswith(("fig.", "figure ")):
            return "heading"

    return "text"


def _sort_blocks_reading_order(
    blocks: list[RawBlock],
    page_width: float,
) -> list[RawBlock]:
    """Sort blocks in true single-column or two-column academic reading order."""
    if len(blocks) <= 1:
        return blocks

    mid = page_width / 2.0
    gutter_margin = page_width * 0.03

    def is_full_width(block: RawBlock) -> bool:
        x0, _, x1, _ = block.bbox
        width = x1 - x0
        return (
            width >= page_width * 0.56
            and x0 < mid - gutter_margin
            and x1 > mid + gutter_margin
        )

    left_only = [b for b in blocks if not is_full_width(b) and b.bbox[2] <= mid + gutter_margin]
    right_only = [b for b in blocks if not is_full_width(b) and b.bbox[0] >= mid - gutter_margin]

    is_two_column = len(left_only) >= 1 and len(right_only) >= 1 and (len(left_only) + len(right_only)) >= 2
    if not is_two_column:
        return sorted(blocks, key=lambda b: (round(b.bbox[1], 1), round(b.bbox[0], 1)))

    full_blocks = sorted([b for b in blocks if is_full_width(b)], key=lambda b: b.bbox[1])
    column_blocks = [b for b in blocks if not is_full_width(b)]

    ordered: list[RawBlock] = []
    remaining = list(column_blocks)

    for full_block in full_blocks:
        split_y = full_block.bbox[1]
        above = [b for b in remaining if ((b.bbox[1] + b.bbox[3]) / 2.0) < split_y]
        remaining = [b for b in remaining if b not in above]

        above_left = sorted(
            [b for b in above if ((b.bbox[0] + b.bbox[2]) / 2.0) < mid],
            key=lambda b: (b.bbox[1], b.bbox[0]),
        )
        above_right = sorted(
            [b for b in above if ((b.bbox[0] + b.bbox[2]) / 2.0) >= mid],
            key=lambda b: (b.bbox[1], b.bbox[0]),
        )
        ordered.extend(above_left)
        ordered.extend(above_right)
        ordered.append(full_block)

    below_left = sorted(
        [b for b in remaining if ((b.bbox[0] + b.bbox[2]) / 2.0) < mid],
        key=lambda b: (b.bbox[1], b.bbox[0]),
    )
    below_right = sorted(
        [b for b in remaining if ((b.bbox[0] + b.bbox[2]) / 2.0) >= mid],
        key=lambda b: (b.bbox[1], b.bbox[0]),
    )
    ordered.extend(below_left)
    ordered.extend(below_right)
    return ordered


def _extract_page_figures(
    doc: pymupdf.Document,
    page: pymupdf.Page,
    page_num: int,
    paper_id: str,
    figures_dir: Path,
) -> list[RawBlock]:
    """Extract embedded raster figures (>= 60x60 px) on a page and save as PNGs."""
    paper_fig_dir = figures_dir / paper_id
    figure_blocks: list[RawBlock] = []
    seen_rects: list[tuple[float, float, float, float]] = []

    image_infos = page.get_image_info(xrefs=True)
    fig_counter = 0

    for info in image_infos:
        xref = int(info.get("xref", 0))
        width = int(info.get("width", 0))
        height = int(info.get("height", 0))
        bbox_raw = info.get("bbox")
        if xref <= 0 or not bbox_raw or width < 60 or height < 60:
            continue

        x0, y0, x1, y1 = (float(bbox_raw[0]), float(bbox_raw[1]), float(bbox_raw[2]), float(bbox_raw[3]))
        if (x1 - x0) < 30.0 or (y1 - y0) < 30.0:
            continue

        # Skip duplicate overlapping image entries on the same page
        duplicate = False
        for sx0, sy0, sx1, sy1 in seen_rects:
            if abs(x0 - sx0) < 4 and abs(y0 - sy0) < 4 and abs(x1 - sx1) < 4 and abs(y1 - sy1) < 4:
                duplicate = True
                break
        if duplicate:
            continue
        seen_rects.append((x0, y0, x1, y1))

        paper_fig_dir.mkdir(parents=True, exist_ok=True)
        fig_counter += 1
        img_filename = f"p{page_num}_fig{fig_counter}.png"
        out_path = paper_fig_dir / img_filename

        pix = pymupdf.Pixmap(doc, xref)
        try:
            if pix.n - pix.alpha >= 4:
                rgb_pix = pymupdf.Pixmap(pymupdf.csRGB, pix)
                try:
                    rgb_pix.save(str(out_path))
                finally:
                    rgb_pix = None
            else:
                pix.save(str(out_path))
        finally:
            pix = None

        figure_blocks.append(
            RawBlock(
                page_num=page_num,
                bbox=(round(x0, 2), round(y0, 2), round(x1, 2), round(y1, 2)),
                block_type="figure",
                source_text=f"Figure (Page {page_num})",
                image_path=f"/data/figures/{paper_id}/{img_filename}",
            )
        )

    return figure_blocks


def parse_pdf(
    pdf_path: Path,
    *,
    paper_id: str,
    figures_dir: Path,
    original_filename: str | None = None,
) -> ParsedPaper:
    """Parse an academic PDF into ordered dual-view blocks and sentence units."""
    file_hash = compute_file_hash(pdf_path)

    with pymupdf.open(str(pdf_path)) as doc:
        page_count = doc.page_count
        if page_count == 0:
            raise ValueError("PDF contains zero pages.")

        # Pass 1: collect text blocks across all pages to infer median body font size
        page_raw_items: list[tuple[int, float, list[tuple[tuple[float, float, float, float], str, float, bool, int]]]] = []
        body_font_samples: list[float] = []

        for page_idx in range(page_count):
            page = doc[page_idx]
            page_num = page_idx + 1
            page_rect = page.rect
            text_dict = page.get_text("dict")
            text_entries: list[tuple[tuple[float, float, float, float], str, float, bool, int]] = []

            for blk in text_dict.get("blocks", []):
                if blk.get("type") != 0:
                    continue
                bbox_raw = blk.get("bbox", (0.0, 0.0, 0.0, 0.0))
                bbox = (
                    round(float(bbox_raw[0]), 2),
                    round(float(bbox_raw[1]), 2),
                    round(float(bbox_raw[2]), 2),
                    round(float(bbox_raw[3]), 2),
                )
                text, font_size, is_bold, line_count = _extract_block_text_and_style(blk)
                if not text or _is_page_artifact(text, bbox, float(page_rect.height)):
                    continue
                text_entries.append((bbox, text, font_size, is_bold, line_count))
                if len(text) >= 40:
                    body_font_samples.append(font_size)

            # Merge tightly stacked multi-line title blocks at the top of Page 1
            if page_num == 1 and len(text_entries) > 1:
                text_entries.sort(key=lambda e: (e[0][1], e[0][0]))
                merged_entries: list[tuple[tuple[float, float, float, float], str, float, bool, int]] = []
                for entry in text_entries:
                    if (
                        merged_entries
                        and entry[0][1] < 220
                        and abs(entry[2] - merged_entries[-1][2]) <= 0.5
                        and entry[2] >= 13.0
                        and entry[3] == merged_entries[-1][3]
                        and (entry[0][1] - merged_entries[-1][0][3]) <= entry[2] * 1.15
                    ):
                        prev = merged_entries[-1]
                        new_bbox = (
                            min(prev[0][0], entry[0][0]),
                            min(prev[0][1], entry[0][1]),
                            max(prev[0][2], entry[0][2]),
                            max(prev[0][3], entry[0][3]),
                        )
                        merged_entries[-1] = (
                            new_bbox,
                            f"{prev[1]} {entry[1]}".strip(),
                            prev[2],
                            prev[3],
                            prev[4] + entry[4],
                        )
                    else:
                        merged_entries.append(entry)
                text_entries = merged_entries

            page_raw_items.append((page_num, float(page_rect.width), text_entries))

        body_font_size = statistics.median(body_font_samples) if body_font_samples else 10.0

        # Infer paper title from largest top text on Page 1, fallback to PDF metadata or filename
        inferred_title = ""
        if page_raw_items:
            first_page_entries = page_raw_items[0][2]
            top_candidates = [e for e in first_page_entries if e[0][1] < 240 and len(e[1]) >= 8]
            if top_candidates:
                best = max(top_candidates, key=lambda e: (e[2], -e[0][1]))
                if best[2] >= body_font_size * 1.15:
                    inferred_title = best[1]

        meta_title = (doc.metadata or {}).get("title") or ""
        fallback_name = Path(original_filename or pdf_path.name).stem.replace("_", " ").strip()
        title = inferred_title or meta_title.strip() or fallback_name or "Untitled Paper"

        # Pass 2: build classified blocks + figures, sort per page in reading order, split sentences
        db_blocks: list[dict[str, Any]] = []
        db_sentences: list[dict[str, Any]] = []
        sentence_counter = 0

        for page_idx, (page_num, page_width, text_entries) in enumerate(page_raw_items):
            page = doc[page_idx]
            raw_blocks: list[RawBlock] = []

            for bbox, text, font_size, is_bold, line_count in text_entries:
                block_type = _classify_text_block(
                    text, font_size, is_bold, line_count, body_font_size
                )
                raw_blocks.append(
                    RawBlock(
                        page_num=page_num,
                        bbox=bbox,
                        block_type=block_type,
                        source_text=text,
                        font_size=font_size,
                        is_bold=is_bold,
                    )
                )

            raw_blocks.extend(
                _extract_page_figures(doc, page, page_num, paper_id, figures_dir)
            )

            sorted_blocks = _sort_blocks_reading_order(raw_blocks, page_width)

            for block_index, rblock in enumerate(sorted_blocks):
                block_id = str(uuid.uuid4())
                db_blocks.append(
                    {
                        "id": block_id,
                        "page_num": page_num,
                        "block_index": block_index,
                        "block_type": rblock.block_type,
                        "bbox": list(rblock.bbox),
                        "image_path": rblock.image_path,
                        "source_text": rblock.source_text,
                    }
                )

                if rblock.block_type == "text":
                    for sentence_text in split_sentences(rblock.source_text):
                        sentence_counter += 1
                        db_sentences.append(
                            {
                                "id": str(uuid.uuid4()),
                                "block_id": block_id,
                                "seq_id": f"S{sentence_counter:03d}",
                                "page_num": page_num,
                                "source_text": sentence_text,
                                "translated_text": None,
                                "translation_source": "none",
                                "is_revealed": False,
                            }
                        )

    return ParsedPaper(
        title=title,
        page_count=page_count,
        file_hash=file_hash,
        blocks=db_blocks,
        sentences=db_sentences,
        page_sizes=read_page_sizes(pdf_path),
    )


def _clamp_norm_rect(
    rect: tuple[float, float, float, float],
    page_w: float,
    page_h: float,
) -> tuple[float, float, float, float]:
    """Normalize a PDF-point rect to clamped [0..1] coordinates."""
    if page_w <= 0 or page_h <= 0:
        return (0.0, 0.0, 0.0, 0.0)
    x0 = max(0.0, min(1.0, rect[0] / page_w))
    y0 = max(0.0, min(1.0, rect[1] / page_h))
    x1 = max(x0, min(1.0, rect[2] / page_w))
    y1 = max(y0, min(1.0, rect[3] / page_h))
    return (round(x0, 4), round(y0, 4), round(x1, 4), round(y1, 4))


def _find_anchor_pos(stream_str: str, target: str, cur_pos: int, window: int = 220) -> int | None:
    """Locate the start of ``target`` within a forward window of ``stream_str`` for resync."""
    if not target or cur_pos >= len(stream_str):
        return None
    end_limit = min(len(stream_str), cur_pos + window)
    # Try exact prefix anchors, plus stripping leading punctuation (e.g. ".Consequently")
    candidates: list[str] = []
    trimmed = target.lstrip(".,;:()[]{}-–—")
    for base in (target, trimmed):
        if not base:
            continue
        for length in (16, 10, 6):
            if len(base) >= length:
                candidates.append(base[:length])
        if len(base) < 6:
            candidates.append(base)
    seen: set[str] = set()
    for anchor in candidates:
        if anchor in seen:
            continue
        seen.add(anchor)
        idx = stream_str.find(anchor, cur_pos, end_limit)
        if idx != -1:
            return idx
    return None


def extract_page_sentence_rects(
    pdf_path: Path,
    page_num: int,
    blocks: list[Any],
    sentences: list[Any],
) -> list[dict[str, Any]]:
    """Compute exact per-line normalized PDF highlight rects for every sentence on ``page_num``.

    Uses fast text-only PyMuPDF dict extraction (no image decoding) and maps each sentence's
    characters sequentially within its parent block's lines so multi-sentence paragraphs get
    crisp sentence-by-sentence bounding rectangles, including mid-line boundaries.
    """
    if page_num < 1 or not sentences:
        return []

    sentences_by_block: dict[str, list[Any]] = {}
    for sent in sentences:
        bid = sent.block_id if hasattr(sent, "block_id") else sent["block_id"]
        sentences_by_block.setdefault(str(bid), []).append(sent)

    if not sentences_by_block:
        return []

    text_flags = pymupdf.TEXT_PRESERVE_LIGATURES | pymupdf.TEXT_PRESERVE_WHITESPACE
    with pymupdf.open(str(pdf_path)) as doc:
        if page_num > doc.page_count:
            raise ValueError(f"Page {page_num} out of range (1..{doc.page_count}).")
        page = doc[page_num - 1]
        page_w = float(page.rect.width)
        page_h = float(page.rect.height)
        tdict = page.get_text("dict", flags=text_flags)

    # Collect per-line normalized character boxes from text blocks
    raw_lines: list[tuple[tuple[float, float, float, float], tuple[float, float, float, float], list[tuple[str, tuple[float, float, float, float]]]]] = []
    for rb in tdict.get("blocks", []):
        if rb.get("type") != 0:
            continue
        rb_box_raw = rb.get("bbox")
        if not rb_box_raw:
            continue
        rb_box = (
            float(rb_box_raw[0]),
            float(rb_box_raw[1]),
            float(rb_box_raw[2]),
            float(rb_box_raw[3]),
        )
        for ln in rb.get("lines", []):
            lb_raw = ln.get("bbox")
            if not lb_raw:
                continue
            lb = (float(lb_raw[0]), float(lb_raw[1]), float(lb_raw[2]), float(lb_raw[3]))
            chars: list[tuple[str, tuple[float, float, float, float]]] = []
            for sp in ln.get("spans", []):
                stxt = sp.get("text", "")
                sb = sp.get("bbox")
                if not stxt or not sb:
                    continue
                sx0, sy0, sx1, sy1 = float(sb[0]), float(sb[1]), float(sb[2]), float(sb[3])
                sw = max(0.0, sx1 - sx0)
                n_raw = len(stxt)
                for ci, raw_ch in enumerate(stxt):
                    norm_c = normalize_text(raw_ch)
                    cx0 = sx0 + sw * (ci / n_raw)
                    cx1 = sx0 + sw * ((ci + 1) / n_raw)
                    cb = (cx0, sy0, cx1, sy1)
                    for nc in norm_c:
                        if not nc.isspace():
                            chars.append((nc, cb))
            if chars:
                raw_lines.append((rb_box, lb, chars))

    block_map: dict[str, tuple[float, float, float, float]] = {}
    ordered_block_ids: list[str] = []
    for blk in blocks:
        bid = str(blk.id if hasattr(blk, "id") else blk["id"])
        if bid not in sentences_by_block:
            continue
        raw_bbox = blk.bbox if hasattr(blk, "bbox") else blk["bbox"]
        if len(raw_bbox) == 4:
            block_map[bid] = (
                float(raw_bbox[0]),
                float(raw_bbox[1]),
                float(raw_bbox[2]),
                float(raw_bbox[3]),
            )
            ordered_block_ids.append(bid)

    # Also include any block_id present in sentences_by_block even if omitted from blocks list
    for bid in sentences_by_block:
        if bid not in block_map:
            ordered_block_ids.append(bid)

    results: list[dict[str, Any]] = []
    for bid in ordered_block_ids:
        block_sents = sentences_by_block.get(bid, [])
        if not block_sents:
            continue
        bbox = block_map.get(bid)
        if bbox is None:
            for sent in block_sents:
                seq_id = str(sent.seq_id if hasattr(sent, "seq_id") else sent["seq_id"])
                results.append({"seq_id": seq_id, "block_id": bid, "rects": []})
            continue

        bx0, by0, bx1, by1 = bbox
        # Match dict blocks enclosed inside this DB block first; fall back to line centers
        b_lines: list[tuple[int, tuple[float, float, float, float], list[tuple[str, tuple[float, float, float, float]]]]] = []
        for idx, (rb_box, lb, chars) in enumerate(raw_lines):
            rx0, ry0, rx1, ry1 = rb_box
            if rx0 >= bx0 - 2.5 and ry0 >= by0 - 2.5 and rx1 <= bx1 + 2.5 and ry1 <= by1 + 2.5:
                b_lines.append((idx, lb, chars))
        if not b_lines:
            for idx, (_rb_box, lb, chars) in enumerate(raw_lines):
                lx0, ly0, lx1, ly1 = lb
                cx = (lx0 + lx1) / 2.0
                cy = (ly0 + ly1) / 2.0
                if bx0 - 3.0 <= cx <= bx1 + 3.0 and by0 - 3.0 <= cy <= by1 + 3.0:
                    b_lines.append((idx, lb, chars))

        stream: list[tuple[str, int, tuple[float, float, float, float], bool]] = []
        for line_pos, (lidx, _lb, chars) in enumerate(b_lines):
            last_ci = len(chars) - 1
            for ci, (nc, cb) in enumerate(chars):
                is_line_end_hyphen = ci == last_ci and nc == "-" and line_pos + 1 < len(b_lines)
                stream.append((nc.lower(), lidx, cb, is_line_end_hyphen))
        stream_str = "".join(item[0] for item in stream)

        fallback_rect = _clamp_norm_rect(bbox, page_w, page_h)
        cur_pos = 0

        for sent in block_sents:
            seq_id = str(sent.seq_id if hasattr(sent, "seq_id") else sent["seq_id"])
            source_text = str(sent.source_text if hasattr(sent, "source_text") else sent["source_text"])
            target = "".join(ch.lower() for ch in normalize_text(source_text) if not ch.isspace())

            if not target or not stream:
                results.append(
                    {
                        "seq_id": seq_id,
                        "block_id": bid,
                        "rects": [fallback_rect] if fallback_rect[2] > fallback_rect[0] else [],
                    }
                )
                continue

            # If current cursor doesn't align with target start, resync forward using prefix anchor
            pos = cur_pos
            if pos < len(stream) and stream[pos][0] != target[0]:
                resync = _find_anchor_pos(stream_str, target, pos)
                if resync is not None:
                    pos = resync
            elif pos >= len(stream):
                resync = _find_anchor_pos(stream_str, target, 0, window=len(stream_str))
                if resync is not None:
                    pos = resync

            matched_chars: list[tuple[int, tuple[float, float, float, float]]] = []
            ti = 0
            scan_pos = pos
            while ti < len(target) and scan_pos < len(stream):
                sc, lidx, cb, is_leh = stream[scan_pos]
                if sc == target[ti]:
                    matched_chars.append((lidx, cb))
                    ti += 1
                    scan_pos += 1
                elif is_leh:
                    scan_pos += 1
                else:
                    found = False
                    for look in range(1, 6):
                        if scan_pos + look < len(stream) and stream[scan_pos + look][0] == target[ti]:
                            scan_pos += look
                            found = True
                            break
                    if not found:
                        ti += 1

            min_needed = max(1, int(len(target) * 0.5))
            if len(matched_chars) >= min_needed:
                cur_pos = scan_pos
                line_rects: dict[int, list[float]] = {}
                line_order: list[int] = []
                for lidx, cb in matched_chars:
                    existing = line_rects.get(lidx)
                    if existing is None:
                        line_rects[lidx] = [cb[0], cb[1], cb[2], cb[3]]
                        line_order.append(lidx)
                    else:
                        existing[0] = min(existing[0], cb[0])
                        existing[1] = min(existing[1], cb[1])
                        existing[2] = max(existing[2], cb[2])
                        existing[3] = max(existing[3], cb[3])
                norm_rects = [
                    _clamp_norm_rect(
                        (line_rects[lidx][0], line_rects[lidx][1], line_rects[lidx][2], line_rects[lidx][3]),
                        page_w,
                        page_h,
                    )
                    for lidx in line_order
                ]
                norm_rects = [r for r in norm_rects if r[2] > r[0] and r[3] > r[1]]
                results.append(
                    {
                        "seq_id": seq_id,
                        "block_id": bid,
                        "rects": norm_rects or ([fallback_rect] if fallback_rect[2] > fallback_rect[0] else []),
                    }
                )
            else:
                results.append(
                    {
                        "seq_id": seq_id,
                        "block_id": bid,
                        "rects": [fallback_rect] if fallback_rect[2] > fallback_rect[0] else [],
                    }
                )

    return results
