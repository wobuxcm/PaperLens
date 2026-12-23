"""Zero-token classification of repeating headers/footers, journal metadata, and References blocks."""

from __future__ import annotations

import re
from dataclasses import dataclass

from app.schemas import BlockItem, PageSize, SentenceItem

TOP_EDGE_MAX_Y1 = 0.11
BOTTOM_EDGE_MIN_Y0 = 0.89

_MONTH_NAMES = (
    r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|"
    r"jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)"
)

_DATE_DMY_RE = re.compile(rf"\b\d{{1,2}}\s+{_MONTH_NAMES}\.?\s+\d{{2,4}}\b", re.IGNORECASE)
_DATE_MDY_RE = re.compile(rf"\b{_MONTH_NAMES}\.?\s+\d{{1,2}},?\s+\d{{2,4}}\b", re.IGNORECASE)
_DATE_MY_RE = re.compile(rf"\b{_MONTH_NAMES}\.?\s+\d{{4}}\b", re.IGNORECASE)
_PAGE_RATIO_RE = re.compile(r"\b(?:page\s*)?\d{1,4}\s*(?:of|/)\s*\d{1,4}\b", re.IGNORECASE)

_BARE_PAGE_NUM_RE = re.compile(
    r"^(?:[-–—·•]\s*)?\d{1,4}(?:\s*[-–—·•])?$"
    r"|^(?:page|p\.)\s*\d{1,4}(?:\s*(?:of|/)\s*\d{1,4})?$"
    r"|^\d{1,4}\s*(?:of|/)\s*\d{1,4}$",
    re.IGNORECASE,
)
_LOWER_ROMAN_PAGE_RE = re.compile(r"^(?:x{0,3}(?:ix|iv|v?i{0,3}))$")

_CAPTION_PREFIX_RE = re.compile(
    r"^(?:fig(?:ure)?s?\.?|tab(?:le)?s?\.?|图|表)\s*[SsEe]?\d",
    re.IGNORECASE,
)
_ABSTRACT_BODY_RE = re.compile(r"^(?:abstract|摘\s*要)\s*[:：.]?\s+\S+", re.IGNORECASE)
_SECTION_HEADING_GUARD_RE = re.compile(
    r"^(?:(?:\d+(?:\.\d+){0,3}\.?|[IVXLCDM]+\.)\s+[A-Za-z\u4e00-\u9fff]|"
    r"(?:abstract|introduction|background|methods?|methodology|theory|design|"
    r"experiments?|results?|discussion|conclusions?|summary|acknowledg(?:e)?ments?|"
    r"funding|disclosures?|data\s+availability)\s*[:：.]?$)",
    re.IGNORECASE,
)

_REFERENCES_HEADING_RE = re.compile(
    r"^(?:(?:\d+\.?|[IVXLCDM]+\.)\s+)?(?:references|bibliography|参\s*考\s*文\s*献)\s*[:：]?$",
    re.IGNORECASE,
)

_POST_REFERENCE_HEADING_RE = re.compile(
    r"^(?:(?:\d+\.?|[A-Z]\.?|[IVXLCDM]+\.)\s+)?"
    r"(?:appendi(?:x|ces)(?:\s+[A-Z0-9]+(?:\s*[:：\-–—]\s*.*)?)?|"
    r"supplementary(?:\s+(?:information|materials?|data|notes?))?|"
    r"supporting\s+information|"
    r"附\s*录(?:\s*[A-Z0-9一二三四五六七八九十]+)?|"
    r"补\s*充\s*材\s*料|"
    r"致\s*谢|"
    r"作者简介|"
    r"攻读.{0,12}期间.{0,20}成果)\s*[:：]?$",
    re.IGNORECASE,
)

_DOI_RE = re.compile(
    r"(?:(?:https?://)?(?:dx\.)?doi\.org/10\.\d{4,9}/\S*|\bdoi\s*:\s*10\.\d{4,9}/\S*)",
    re.IGNORECASE,
)
_LEADING_DOI_RE = re.compile(
    r"^(?:#\d{3,10}\s+)?(?:citation\s*:\s*.*?)?(?:(?:https?://)?(?:dx\.)?doi\.org/|doi\s*:)",
    re.IGNORECASE,
)
_PUB_MILESTONE_RE = re.compile(
    r"\b(received|revised|accepted|published|available\s+online)\b",
    re.IGNORECASE,
)
_STANDALONE_MILESTONE_RE = re.compile(
    rf"^(?:received|revised|accepted|published|available\s+online)\s*[:：]?\s*"
    rf"(?:\d{{1,2}}\s+)?(?:{_MONTH_NAMES}|\d{{4}})",
    re.IGNORECASE,
)
_COPYRIGHT_CUE_RE = re.compile(
    r"(?:©|\bcopyright\b)",
    re.IGNORECASE,
)
_COPYRIGHT_CONTEXT_RE = re.compile(
    r"(?:\b(?:19|20)\d{2}\b|by\s+the\s+authors|all\s+rights|published\s+by|publishing|"
    r"elsevier|springer|ieee|optica|wiley|nature|journal|license|creative\s+commons|cc\s+by)",
    re.IGNORECASE,
)
_LICENSE_OR_DOWNLOAD_RE = re.compile(
    r"(?:creativecommons\.org/licenses/|"
    r"^(?:attribution\s*\(cc\s*by\)|\(https?://creativecommons\.org/|licenses/by/\d|"
    r"open\s+access\s+article\s+distributed\s+under|this\s+article\s+is\s+an\s+open\s+access|"
    r"this\s+content\s+was\s+downloaded\s+from|downloaded\s+from\s+http|"
    r"contents\s+lists\s+available\s+at\s+sciencedirect|journal\s+homepage\s*:|"
    r"https?://www\.mdpi\.com/journal/))",
    re.IGNORECASE,
)
_MANUSCRIPT_ID_RE = re.compile(r"^#\d{4,10}\b")
_MANUSCRIPT_META_CUE_RE = re.compile(
    r"(?:doi\.org|doi\s*:|©|copyright|received|revised|accepted|published|vol\.|journal|issn)",
    re.IGNORECASE,
)
_ISSN_RE = re.compile(r"^(?:e-?)?issn\s*[:：]?\s*\d{4}-?\d{3}[\dxX]\b", re.IGNORECASE)
_EDGE_VOL_RE = re.compile(r"\bvol\.\s*\d+\b", re.IGNORECASE)
_EDGE_JOURNAL_ISSUE_RE = re.compile(
    r"(?:\b\d+\s*\(\s*(?:19|20)\d{2}\s*\)\s*\d{3,}\b|"
    r"^[A-Z][A-Za-z.\s&-]{2,40}\s+(?:19|20)\d{2},\s*\d+,\s*\d+\b)",
)
_METADATA_AUX_CUE_RE = re.compile(
    r"(?:©|copyright|received|revised|accepted|published|vol\.|issn|#\d{4,}|mdpi\.com)",
    re.IGNORECASE,
)


@dataclass
class NoiseClassification:
    """Block- and sentence-level classification of non-body paper noise."""

    header_footer_seq_ids: list[str]
    reference_seq_ids: list[str]
    header_footer_block_ids: set[str]
    reference_block_ids: set[str]

    @property
    def all_noise_seq_ids(self) -> set[str]:
        return set(self.header_footer_seq_ids) | set(self.reference_seq_ids)


def _clean_ws(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def _page_height(page_num: int, page_sizes: dict[str, PageSize]) -> float:
    size = page_sizes.get(str(page_num))
    if size is not None and size.height > 0:
        return float(size.height)
    return 792.0


def _edge_band(block: BlockItem, page_sizes: dict[str, PageSize]) -> str | None:
    """Return 'top', 'bottom', or None based on normalized vertical coordinates."""
    if len(block.bbox) < 4:
        return None
    height = _page_height(block.page_num, page_sizes)
    if height <= 0:
        return None
    y0_ratio = float(block.bbox[1]) / height
    y1_ratio = float(block.bbox[3]) / height
    if y1_ratio <= TOP_EDGE_MAX_Y1:
        return "top"
    if y0_ratio >= BOTTOM_EDGE_MIN_Y0:
        return "bottom"
    return None


def _normalize_edge_text(text: str) -> str:
    """Strip digits, dates, and page-number counters so running headers match across pages."""
    norm = _clean_ws(text).lower()
    norm = _DATE_DMY_RE.sub(" ", norm)
    norm = _DATE_MDY_RE.sub(" ", norm)
    norm = _DATE_MY_RE.sub(" ", norm)
    norm = _PAGE_RATIO_RE.sub(" ", norm)
    norm = re.sub(r"\d+", " ", norm)
    norm = re.sub(r"[^\w\u4e00-\u9fff]+", " ", norm)
    return re.sub(r"\s+", " ", norm).strip()


def _is_bare_page_number(text: str) -> bool:
    cleaned = _clean_ws(text)
    if not cleaned or len(cleaned) > 24:
        return False
    if _BARE_PAGE_NUM_RE.fullmatch(cleaned):
        return True
    if cleaned.islower() and 1 <= len(cleaned) <= 6 and _LOWER_ROMAN_PAGE_RE.fullmatch(cleaned):
        return True
    return False


def _is_significant_repeating_norm(norm: str) -> bool:
    if not norm:
        return False
    ascii_alpha = sum(1 for ch in norm if ch.isascii() and ch.isalpha())
    cjk_chars = sum(1 for ch in norm if "\u4e00" <= ch <= "\u9fff")
    return ascii_alpha >= 4 or cjk_chars >= 2


def _is_clear_metadata_block(text: str, *, is_edge: bool) -> bool:
    """Identify unambiguous journal metadata, DOI, publication history, copyright, or page numbers."""
    cleaned = _clean_ws(text)
    if not cleaned or len(cleaned) > 360:
        return False
    if _CAPTION_PREFIX_RE.match(cleaned) or _ABSTRACT_BODY_RE.match(cleaned):
        return False
    if _SECTION_HEADING_GUARD_RE.match(cleaned):
        return False

    if is_edge and _is_bare_page_number(cleaned):
        return True

    if _LICENSE_OR_DOWNLOAD_RE.search(cleaned) and len(cleaned) <= 300:
        return True

    if _COPYRIGHT_CUE_RE.search(cleaned) and _COPYRIGHT_CONTEXT_RE.search(cleaned):
        return True

    milestones = {m.group(1).lower() for m in _PUB_MILESTONE_RE.finditer(cleaned)}
    if len(milestones) >= 2 and len(cleaned) <= 340:
        return True
    if len(cleaned) <= 140 and _STANDALONE_MILESTONE_RE.match(cleaned):
        return True

    if _ISSN_RE.match(cleaned) and len(cleaned) <= 140:
        return True

    if _MANUSCRIPT_ID_RE.match(cleaned) and len(cleaned) <= 260:
        if len(cleaned) <= 16 or _MANUSCRIPT_META_CUE_RE.search(cleaned):
            return True

    if _DOI_RE.search(cleaned):
        if is_edge and len(cleaned) <= 340:
            return True
        if _LEADING_DOI_RE.match(cleaned) and len(cleaned) <= 280:
            return True
        if len(cleaned) <= 90 and " " not in cleaned:
            return True
        if len(cleaned) <= 240 and _METADATA_AUX_CUE_RE.search(cleaned):
            return True

    if is_edge and len(cleaned) <= 180:
        if _EDGE_VOL_RE.search(cleaned) or _EDGE_JOURNAL_ISSUE_RE.search(cleaned):
            return True

    return False


def classify_paper_noise(
    blocks: list[BlockItem],
    sentences: list[SentenceItem],
    page_sizes: dict[str, PageSize],
) -> NoiseClassification:
    """Classify repeating headers/footers, journal metadata, and References blocks/sentences."""
    if not blocks:
        return NoiseClassification(
            header_footer_seq_ids=[],
            reference_seq_ids=[],
            header_footer_block_ids=set(),
            reference_block_ids=set(),
        )

    ordered_blocks = sorted(blocks, key=lambda b: (b.page_num, b.block_index))
    max_block_page = max((b.page_num for b in ordered_blocks), default=1)
    max_size_page = max((int(k) for k in page_sizes if str(k).isdigit()), default=1)
    total_pages = max(1, max_block_page, max_size_page)

    # Pass 1: Detect repeating edge-zone running headers/footers across >= 2 distinct pages
    # and edge-zone bare page numbers.
    edge_band_by_id: dict[str, str | None] = {}
    edge_groups: dict[tuple[str, str], list[BlockItem]] = {}
    edge_group_pages: dict[tuple[str, str], set[int]] = {}
    repeating_edge_block_ids: set[str] = set()

    for blk in ordered_blocks:
        if blk.block_type in ("figure", "equation"):
            edge_band_by_id[blk.id] = None
            continue
        band = _edge_band(blk, page_sizes)
        edge_band_by_id[blk.id] = band
        if band is None:
            continue
        cleaned = _clean_ws(blk.source_text)
        if not cleaned or len(cleaned) > 220:
            continue
        if _CAPTION_PREFIX_RE.match(cleaned) or _ABSTRACT_BODY_RE.match(cleaned):
            continue
        if _is_bare_page_number(cleaned):
            repeating_edge_block_ids.add(blk.id)
            continue
        norm = _normalize_edge_text(cleaned)
        if not _is_significant_repeating_norm(norm):
            continue
        key = (band, norm)
        edge_groups.setdefault(key, []).append(blk)
        edge_group_pages.setdefault(key, set()).add(blk.page_num)

    for key, pages in edge_group_pages.items():
        if len(pages) >= 2:
            for blk in edge_groups[key]:
                repeating_edge_block_ids.add(blk.id)

    header_footer_block_ids: set[str] = set(repeating_edge_block_ids)

    # Pass 2: Locate the References / Bibliography / 参考文献 section heading
    # using the same >= 50% document threshold as Database.body_sentences.
    min_ref_page = total_pages * 0.5
    ref_heading_pos: int | None = None
    for idx, blk in enumerate(ordered_blocks):
        if blk.id in repeating_edge_block_ids:
            continue
        if blk.block_type in ("figure", "equation"):
            continue
        if blk.page_num < min_ref_page:
            continue
        cleaned = _clean_ws(blk.source_text)
        if not cleaned or len(cleaned) >= 65:
            continue
        if _REFERENCES_HEADING_RE.fullmatch(cleaned):
            ref_heading_pos = idx
            break

    # Pass 3: Mark the References heading and subsequent bibliographic entries
    # up to any post-reference Appendix / Supplementary heading (or end of paper).
    reference_block_ids: set[str] = set()
    if ref_heading_pos is not None:
        reference_block_ids.add(ordered_blocks[ref_heading_pos].id)
        for blk in ordered_blocks[ref_heading_pos + 1 :]:
            if blk.id in repeating_edge_block_ids:
                continue
            if blk.block_type in ("figure", "equation"):
                continue
            cleaned = _clean_ws(blk.source_text)
            if cleaned and len(cleaned) < 85 and _POST_REFERENCE_HEADING_RE.fullmatch(cleaned):
                break
            reference_block_ids.add(blk.id)

    # Pass 4: Mark clear standalone / edge metadata blocks outside the References section.
    for blk in ordered_blocks:
        if blk.id in header_footer_block_ids or blk.id in reference_block_ids:
            continue
        if blk.block_type in ("figure", "equation"):
            continue
        is_edge = edge_band_by_id.get(blk.id) is not None
        if _is_clear_metadata_block(blk.source_text, is_edge=is_edge):
            header_footer_block_ids.add(blk.id)

    # Map classified blocks back to ordered, deduplicated sentence seq_ids.
    header_footer_seq_ids: list[str] = []
    reference_seq_ids: list[str] = []
    seen_hf: set[str] = set()
    seen_ref: set[str] = set()

    for sent in sentences:
        if sent.block_id in header_footer_block_ids:
            if sent.seq_id not in seen_hf:
                seen_hf.add(sent.seq_id)
                header_footer_seq_ids.append(sent.seq_id)
        elif sent.block_id in reference_block_ids:
            if sent.seq_id not in seen_ref:
                seen_ref.add(sent.seq_id)
                reference_seq_ids.append(sent.seq_id)

    return NoiseClassification(
        header_footer_seq_ids=header_footer_seq_ids,
        reference_seq_ids=reference_seq_ids,
        header_footer_block_ids=header_footer_block_ids,
        reference_block_ids=reference_block_ids,
    )
