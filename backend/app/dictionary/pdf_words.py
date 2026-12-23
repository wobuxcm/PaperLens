"""PyMuPDF word-level coordinate extractor and page-level AI alignment geometry builder."""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

import pymupdf

from app.dictionary.gloss import (
    _lookup_single_word,
    lemmatize_word,
    normalize_apostrophes,
    normalize_hyphens_and_ligatures,
)
from app.dictionary.lexicon import OFFLINE_LEXICON
from app.schemas import GlossaryTerm, PdfWordItem, PdfWordSource


LEAD_PUNCT = "\"'“‘([{."
TRAIL_PUNCT = "\"'”’ʼ′.,;:!?)]}"
APOSTROPHE_CHARS = "'’‘ʼ′"
DASH_SPLIT_RE = re.compile(r"[\u2013\u2014]")
INTERNAL_GLUE_SEP_RE = re.compile(r"([.,;:/()])")
DEGREE_GLUE_RE = re.compile(r"^(.*?\d[◦°º˚∘]+[)\],;:]*)([A-Za-z]{2,}.*)$")
NUM_REF_GLUE_RE = re.compile(
    r"^([(\[]?\d+(?:\.\d+)?[A-Za-z]?[)\]]?[).,;:]+)([A-Za-z]{2,}.*)$"
)
PRESERVED_DOT_ABBRS: frozenset[str] = frozenset({"e.g.", "i.e."})
ABBR_BACKSTOP: dict[str, str] = {
    "e.g.": "例如",
    "i.e.": "即",
}
ALPHA_WORD_RE = re.compile(
    r"^(?:[1-4][Dd]|[A-Za-z][A-Za-z'’‘ʼ′-]*[A-Za-z]|[A-Za-z]{2,}[sS]['’‘ʼ′])$"
)
CJK_RE = re.compile(r"[\u4e00-\u9fff]")
ALIGNED_ZH_STRIP_CHARS = " \t\r\n。，、；：！？\"'“”‘’.,;:!?()（）[]【】-—~·…"

# Abbreviations & domain TLDs that must NEVER be split across internal punctuation.
PRESERVED_ABBRS: frozenset[str] = frozenset(
    {
        "e.g",
        "i.e",
        "etc",
        "fig",
        "figs",
        "eq",
        "eqs",
        "sec",
        "tab",
        "ref",
        "refs",
        "vs",
        "al",
        "dr",
        "prof",
        "vol",
        "no",
    }
)
DOMAIN_TLDS: frozenset[str] = frozenset(
    {
        "com",
        "org",
        "net",
        "edu",
        "gov",
        "io",
        "info",
        "cn",
        "uk",
        "de",
        "jp",
        "ai",
        "html",
        "htm",
        "pdf",
        "txt",
        "csv",
        "json",
        "xml",
    }
)

# Meta-description labels that LLMs occasionally emit for journal headers/authors/affiliations.
META_LABEL_ZH: frozenset[str] = frozenset(
    {
        "期刊名",
        "期刊",
        "杂志名",
        "作者名",
        "作者",
        "人名",
        "机构名",
        "单位名",
        "学校名",
        "地名",
        "城市名",
        "国家名",
        "出版社",
        "出版商",
        "版权声明",
        "版权信息",
        "页眉",
        "页脚",
        "卷号",
        "期号",
    }
)

# Standalone English function words omitted in offline-only fallback (unless inside a multi-word glossary phrase).
OFFLINE_STOPWORDS: frozenset[str] = frozenset(
    {
        "the",
        "a",
        "an",
        "of",
        "to",
        "in",
        "on",
        "for",
        "with",
        "is",
        "are",
        "was",
        "were",
        "be",
        "been",
        "being",
        "by",
        "at",
        "as",
        "that",
        "this",
        "these",
        "those",
        "it",
        "its",
        "and",
        "or",
        "than",
        "from",
    }
)

# Bare English articles that can be absorbed cleanly into an adjacent aligned phrase box on the same line.
BARE_ARTICLES: frozenset[str] = frozenset({"a", "an", "the"})

# Standard academic section headings guaranteed to stay translated even on isolated 1-word blocks.
SECTION_HEADING_BACKSTOP: dict[str, str] = {
    "abstract": "摘要",
    "introduction": "引言",
    "background": "背景",
    "methods": "方法",
    "methodology": "方法论",
    "experiments": "实验",
    "results": "结果",
    "discussion": "讨论",
    "conclusion": "结论",
    "conclusions": "结论",
    "references": "参考文献",
    "acknowledgments": "致谢",
    "acknowledgements": "致谢",
}

# Concise academic connector/auxiliary fallback glosses for uncovered tokens on AI-aligned prose lines.
CONNECTOR_BACKSTOP: dict[str, str] = {
    "and": "和",
    "or": "或",
    "for": "用于",
    "in": "在",
    "on": "在",
    "of": "的",
    "are": "被",
    "is": "为",
    "was": "为",
    "were": "为",
    "be": "为",
    "been": "已",
    "being": "正",
    "has": "已",
    "have": "已",
    "had": "曾",
    "with": "具有",
    "by": "通过",
    "to": "以",
    "from": "从",
    "at": "在",
    "as": "作为",
    "into": "至",
    "onto": "到",
    "via": "经由",
    "where": "其中",
    "when": "当",
    "while": "而",
    "since": "由于",
    "that": "该",
    "which": "其",
    "this": "此",
    "these": "这些",
    "those": "那些",
    "it": "它",
    "its": "其",
    "we": "我们",
    "our": "我们",
    "their": "其",
    "not": "不",
    "only": "仅",
    "also": "也",
    "but": "但",
    "both": "均",
    "can": "可",
    "may": "可",
    "will": "将",
    "such": "如",
    "than": "比",
    "under": "处于",
    "across": "跨",
    "between": "之间",
    "during": "期间",
    "beyond": "超越",
    "without": "缺乏",
    "within": "在内",
    "through": "通过",
    "1d": "一维",
    "2d": "二维",
    "3d": "三维",
    "4d": "四维",
    "e.g.": "例如",
    "i.e.": "即",
    "a": "一",
    "an": "一",
    "the": "该",
}


@dataclass(frozen=True)
class RawPageToken:
    """One punctuation-trimmed English token with normalized PDF coordinates."""

    idx: int
    x0: float
    y0: float
    x1: float
    y1: float
    text: str
    block_no: int
    line_no: int
    word_no: int
    is_hyphen_split: bool = False
    in_parens: bool = False


def concise_gloss(raw_zh: str, max_chars: int = 6) -> str:
    """Extract a crisp primary Chinese gloss suitable for in-place PDF word overlay."""
    cleaned = raw_zh.strip()
    if not cleaned:
        return ""
    # Prefer the first primary sense before '/' or ';'
    primary = re.split(r"[/；;，,]", cleaned, maxsplit=1)[0].strip()
    # Strip parenthetical annotations and placeholder ellipses for tight PDF word boxes
    primary = re.sub(r"[（(][^）)]*[）)]", "", primary).strip()
    primary = primary.replace("…", "").replace("...", "").strip(ALIGNED_ZH_STRIP_CHARS)
    if not primary:
        return ""
    if len(primary) > max_chars:
        return primary[:max_chars]
    return primary


def clean_aligned_zh(raw_zh: str, max_chars: int = 8) -> str:
    """Sanitize an AI-aligned Chinese phrase gloss (1-8 chars, must contain CJK)."""
    cleaned = raw_zh.strip()
    if not cleaned:
        return ""
    primary = re.split(r"[/；;]", cleaned, maxsplit=1)[0].strip()
    primary = re.sub(r"[（(][^）)]*[）)]", "", primary).strip()
    primary = primary.replace("…", "").replace("...", "").strip(ALIGNED_ZH_STRIP_CHARS)
    if not primary or not CJK_RE.search(primary):
        return ""
    if len(primary) > max_chars:
        return primary[:max_chars]
    return primary


def _strip_punct_with_bbox(
    raw_text: str,
    x0: float,
    x1: float,
) -> tuple[str, float, float]:
    """Strip leading/trailing punctuation, normalize apostrophes, and preserve plural possessives."""
    if not raw_text:
        return "", x0, x1
    start = 0
    end = len(raw_text)
    while start < end and raw_text[start] in LEAD_PUNCT:
        start += 1
    has_lead_single_quote = start > 0 and any(ch in "'‘" for ch in raw_text[:start])
    while end > start and raw_text[end - 1] in TRAIL_PUNCT:
        if raw_text[start:end].lower() in PRESERVED_DOT_ABBRS:
            break
        # Preserve trailing plural possessive apostrophe (e.g. "users’", "authors'") unless single-quoted.
        if (
            not has_lead_single_quote
            and raw_text[end - 1] in APOSTROPHE_CHARS
            and (end - start) >= 4
            and raw_text[end - 2] in "sS"
            and raw_text[start : end - 1].isalpha()
        ):
            break
        end -= 1
    core = normalize_apostrophes(raw_text[start:end])
    if not core or (start == 0 and end == len(raw_text)):
        return core, x0, x1

    lead_w = start * 0.42
    core_w = len(core) * 1.0
    trail_w = (len(raw_text) - end) * 0.42
    total_w = lead_w + core_w + trail_w
    if total_w <= 0:
        return core, x0, x1

    span = max(0.0, x1 - x0)
    new_x0 = x0 + span * (lead_w / total_w)
    new_x1 = x1 - span * (trail_w / total_w)
    return core, new_x0, max(new_x0 + 1.0, new_x1)


def _should_skip_token(core: str) -> bool:
    """Skip emails, URLs, CJK text, numbers, formulas, and single-letter variables."""
    norm = normalize_apostrophes(core)
    if norm.lower() in PRESERVED_DOT_ABBRS:
        return False
    if len(norm) < 2:
        return True
    if "@" in norm or "http" in norm.lower() or "www." in norm.lower():
        return True
    if CJK_RE.search(norm):
        return True
    if not ALPHA_WORD_RE.fullmatch(norm):
        return True
    return False


def _is_likely_acronym_or_author(core: str) -> bool:
    """Avoid sending all-caps author names or unknown short acronyms to LLM enrichment."""
    if core.isupper() and len(core) >= 2:
        return True
    return False


def _split_glued_punct_pieces(
    text_str: str,
    fx0: float,
    fx1: float,
) -> list[tuple[str, float, float]] | None:
    """Split English words glued by internal ``.,;:/()`` (e.g. ``method.This``, ``roughness(The``).

    Returns proportionally sliced ``[(word, x0, x1), ...]`` leaving the separator untouched in
    between, or ``None`` if the token should stay intact (emails, URLs, decimals, abbreviations,
    domain names, or single-letter labels like ``(a,f)`` / ``e.g.``).
    """
    lower_full = text_str.lower()
    if (
        "@" in text_str
        or "http" in lower_full
        or "www." in lower_full
        or CJK_RE.search(text_str)
        or any(ch.isdigit() for ch in text_str)
    ):
        return None

    # Trim outer lead/trail punctuation to inspect the inner core
    start = 0
    end = len(text_str)
    while start < end and text_str[start] in LEAD_PUNCT:
        start += 1
    while end > start and text_str[end - 1] in TRAIL_PUNCT:
        if text_str[start:end].lower() in PRESERVED_DOT_ABBRS:
            break
        end -= 1
    core = text_str[start:end]
    if not core or not INTERNAL_GLUE_SEP_RE.search(core):
        return None
    if core.lower() in PRESERVED_DOT_ABBRS or core.lower().rstrip(".") in PRESERVED_ABBRS:
        return None

    chunks = INTERNAL_GLUE_SEP_RE.split(core)
    sep_chars = ".,;:/()"

    words: list[str] = []
    seps_between: list[str] = []
    pending_seps: list[str] = []
    for chunk in chunks:
        if not chunk:
            continue
        if len(chunk) == 1 and chunk in sep_chars:
            if words:
                pending_seps.append(chunk)
        else:
            if words:
                seps_between.append("".join(pending_seps))
                pending_seps = []
            words.append(chunk)

    if len(words) < 2:
        return None

    # Every word piece must be a real >=2-char alphabetic word (blocks e.g., i.e., (a,f), Fig.1)
    for part in words:
        if len(part) < 2 or not ALPHA_WORD_RE.fullmatch(part):
            return None

    # Do not split abbreviations followed by a dot or domain/file names like Refractiveindex.info
    for idx_sep, sep_group in enumerate(seps_between):
        if "." in sep_group:
            left_w = words[idx_sep].lower()
            right_w = words[idx_sep + 1]
            if left_w in PRESERVED_ABBRS:
                return None
            if right_w.islower() and right_w in DOMAIN_TLDS:
                return None

    # Compute proportional horizontal slices leaving separators untouched between pieces
    lead_w = start * 0.42
    trail_w = (len(text_str) - end) * 0.42
    piece_weights: list[tuple[bool, str, float]] = []
    for chunk in chunks:
        if not chunk:
            continue
        is_sep = len(chunk) == 1 and chunk in sep_chars
        w = (0.5 if chunk == "/" else 0.42) if is_sep else float(len(chunk))
        piece_weights.append((is_sep, chunk, w))

    total_w = lead_w + sum(w for _, _, w in piece_weights) + trail_w
    if total_w <= 0:
        return None

    span_w = max(0.0, fx1 - fx0)
    cursor_w = lead_w
    out: list[tuple[str, float, float]] = []
    for is_sep, chunk, w in piece_weights:
        if not is_sep:
            px0 = fx0 + span_w * (cursor_w / total_w)
            px1 = fx0 + span_w * ((cursor_w + w) / total_w)
            out.append((chunk, px0, max(px0 + 0.5, px1)))
        cursor_w += w
    return out


def _is_valid_split_right(piece: str) -> bool:
    """Return True if the right half of a numeric-boundary split is a valid English word token."""
    core, _, _ = _strip_punct_with_bbox(piece, 0.0, 1.0)
    if not core:
        return False
    if core.lower() in PRESERVED_DOT_ABBRS or ALPHA_WORD_RE.fullmatch(core):
        return True
    return _split_glued_punct_pieces(piece, 0.0, 1.0) is not None


def _is_raw_parenthesized(raw_text: str) -> bool:
    stripped = raw_text.strip()
    return stripped.startswith("(") and stripped.rstrip(".,;:!?\"'”’").endswith(")")


def _expand_raw_pymupdf_words(
    raw_words: list[object],
    origin_x: float,
    origin_y: float,
) -> list[dict[str, object]]:
    """Parse PyMuPDF word tuples and split en-dash, numeric-boundary, or punct-glued word pairs."""
    parsed: list[dict[str, object]] = []
    for item in raw_words:
        if not isinstance(item, (list, tuple)) or len(item) < 8:
            continue
        x0, y0, x1, y1, raw_text, block_no, line_no, word_no = item[:8]
        text_str = normalize_hyphens_and_ligatures(str(raw_text).strip())
        if not text_str:
            continue
        fx0 = float(x0) - origin_x
        fy0 = float(y0) - origin_y
        fx1 = float(x1) - origin_x
        fy1 = float(y1) - origin_y
        b_no = int(block_no)
        l_no = int(line_no)
        w_no = int(word_no)

        # 1. Split en-dash / em-dash joined words when at least one part is an English word/abbr
        sub_inputs: list[tuple[str, float, float]] = []
        if DASH_SPLIT_RE.search(text_str):
            parts = DASH_SPLIT_RE.split(text_str)
            has_alpha_part = False
            if len(parts) >= 2 and sum(1 for p in parts if p) >= 2:
                for p in parts:
                    if not p:
                        continue
                    p_core, _, _ = _strip_punct_with_bbox(p, 0.0, 1.0)
                    if p_core and (
                        p_core.lower() in PRESERVED_DOT_ABBRS
                        or bool(ALPHA_WORD_RE.fullmatch(p_core))
                    ):
                        has_alpha_part = True
                        break
            if has_alpha_part:
                total_len = max(1, len(text_str))
                span_w = max(0.0, fx1 - fx0)
                char_cursor = 0
                for part in parts:
                    part_len = len(part)
                    if part:
                        px0 = fx0 + span_w * (char_cursor / total_len)
                        px1 = fx0 + span_w * ((char_cursor + part_len) / total_len)
                        sub_inputs.append((part, px0, max(px0 + 0.5, px1)))
                    char_cursor += part_len + 1
            else:
                sub_inputs.append((text_str, fx0, fx1))
        else:
            sub_inputs.append((text_str, fx0, fx1))

        # 2. Split degree/numeric-ref glued tokens (e.g. "12◦at", "(6).By", "[6].By")
        boundary_inputs: list[tuple[str, float, float]] = []
        for sub_text, sx0, sx1 in sub_inputs:
            m = DEGREE_GLUE_RE.match(sub_text) or NUM_REF_GLUE_RE.match(sub_text)
            if m and _is_valid_split_right(m.group(2)):
                left_part, right_part = m.group(1), m.group(2)
                total_len = max(1, len(sub_text))
                span_w = max(0.0, sx1 - sx0)
                split_x = sx0 + span_w * (len(left_part) / total_len)
                boundary_inputs.append((left_part, sx0, max(sx0 + 0.5, split_x)))
                boundary_inputs.append((right_part, split_x, max(split_x + 0.5, sx1)))
            else:
                boundary_inputs.append((sub_text, sx0, sx1))

        # 3. Split internal-punctuation glued English words (e.g. "method.This", "roughness(The")
        for sub_text, sx0, sx1 in boundary_inputs:
            glued_pieces = _split_glued_punct_pieces(sub_text, sx0, sx1)
            if glued_pieces:
                for piece_text, px0, px1 in glued_pieces:
                    parsed.append(
                        {
                            "x0": px0,
                            "y0": fy0,
                            "x1": px1,
                            "y1": fy1,
                            "raw": piece_text,
                            "block_no": b_no,
                            "line_no": l_no,
                            "word_no": w_no,
                            "in_parens": f"({piece_text})" in sub_text,
                        }
                    )
            else:
                parsed.append(
                    {
                        "x0": sx0,
                        "y0": fy0,
                        "x1": sx1,
                        "y1": fy1,
                        "raw": sub_text,
                        "block_no": b_no,
                        "line_no": l_no,
                        "word_no": w_no,
                        "in_parens": _is_raw_parenthesized(sub_text),
                    }
                )
    return parsed


def _lookup_with_cache(
    word: str,
    glossary_single: dict[str, str],
    word_cache: dict[str, tuple[str, str]],
    known_words: set[str],
) -> tuple[str, str, str]:
    """Resolve (lemma, zh, source) using precedence: glossary -> word_cache -> offline lexicon & possessives."""
    norm_word = normalize_apostrophes(word).strip()
    lower = norm_word.lower()

    if lower in glossary_single:
        return lower, concise_gloss(glossary_single[lower], max_chars=8), "glossary"

    if lower in PRESERVED_DOT_ABBRS:
        return lower, ABBR_BACKSTOP[lower], "dict"

    if lower in word_cache:
        cached_zh, cached_src = word_cache[lower]
        if cached_src != "skip" and cached_zh.strip():
            return lower, concise_gloss(cached_zh), cached_src

    lemma = lemmatize_word(norm_word, known_words)
    if lemma in glossary_single:
        return lemma, concise_gloss(glossary_single[lemma], max_chars=8), "glossary"

    if lemma in word_cache:
        cached_zh, cached_src = word_cache[lemma]
        if cached_src != "skip" and cached_zh.strip():
            return lemma, concise_gloss(cached_zh), cached_src

    dict_lemma, dict_zh, dict_src = _lookup_single_word(
        norm_word, glossary_single, known_words, word_cache=word_cache
    )
    if dict_zh:
        return dict_lemma, concise_gloss(dict_zh), dict_src

    if (lower in word_cache and word_cache[lower][1] == "skip") or (
        lemma in word_cache and word_cache[lemma][1] == "skip"
    ):
        return lemma, "", "skip"

    return lemma, "", "missing"


_ABBR_SKIP_FUNC_WORDS: frozenset[str] = frozenset(
    {"of", "the", "a", "an", "and", "for", "in", "on", "to", "with"}
)


def _abbr_matches_phrase(abbr_lower: str, phrase_tokens: list[RawPageToken]) -> bool:
    """Return True if phrase_tokens' word initials plausibly form abbr_lower."""
    subwords: list[str] = []
    for tok in phrase_tokens:
        for part in tok.text.split("-"):
            cleaned = part.strip()
            if cleaned:
                subwords.append(cleaned.lower())
    if not subwords:
        return False
    all_initials = "".join(w[0] for w in subwords)
    if all_initials == abbr_lower:
        return True
    content_initials = "".join(w[0] for w in subwords if w not in _ABBR_SKIP_FUNC_WORDS)
    return bool(content_initials) and content_initials == abbr_lower


def _extract_context_abbr_glosses(
    tokens: list[RawPageToken],
    glossary_map: dict[str, str],
    glossary_single: dict[str, str],
    word_cache: dict[str, tuple[str, str]],
    known_words: set[str],
    aligned_segments: list[tuple[list[RawPageToken], str, PdfWordSource, str]] | None = None,
) -> dict[str, str]:
    """Resolve same-line ``<phrase> (<ABBR>)`` definitions into ``{abbr_lower: concise_zh}``."""
    if not tokens:
        return {}

    seg_by_end_idx: dict[int, tuple[list[RawPageToken], str]] = {}
    seg_by_any_idx: dict[int, tuple[list[RawPageToken], str]] = {}
    if aligned_segments:
        for seg_toks, seg_zh, _, _ in aligned_segments:
            if not seg_toks or not seg_zh:
                continue
            seg_by_end_idx[seg_toks[-1].idx] = (seg_toks, seg_zh)
            for st in seg_toks:
                seg_by_any_idx[st.idx] = (seg_toks, seg_zh)

    resolved: dict[str, str] = {}
    lines_map: dict[tuple[int, int], list[RawPageToken]] = {}
    for tok in tokens:
        lines_map.setdefault((tok.block_no, tok.line_no), []).append(tok)

    for line_toks in lines_map.values():
        for pos, tok in enumerate(line_toks):
            if not tok.in_parens:
                continue
            abbr = tok.text
            if not (2 <= len(abbr) <= 6 and abbr.isascii() and abbr.isalpha()):
                continue
            if not any(ch.isupper() for ch in abbr):
                continue
            abbr_lower = abbr.lower()
            if abbr_lower in resolved:
                continue

            prev_candidates: list[RawPageToken] = []
            cursor_tok = tok
            for back in range(pos - 1, max(-1, pos - 6), -1):
                cand = line_toks[back]
                avg_h = max(0.004, ((cand.y1 - cand.y0) + (cursor_tok.y1 - cursor_tok.y0)) * 0.5)
                gap = cursor_tok.x0 - cand.x1
                if gap < -avg_h * 0.5 or gap > avg_h * 3.0:
                    break
                prev_candidates.append(cand)
                cursor_tok = cand
            if not prev_candidates:
                continue
            prev_candidates.reverse()

            matched_phrase: list[RawPageToken] | None = None
            for start_i in range(len(prev_candidates)):
                suffix = prev_candidates[start_i:]
                if _abbr_matches_phrase(abbr_lower, suffix):
                    matched_phrase = suffix
                    break
            if matched_phrase is None:
                continue

            zh_out = ""
            phrase_key = " ".join(t.text.lower() for t in matched_phrase)
            if phrase_key in glossary_map:
                zh_out = concise_gloss(glossary_map[phrase_key], max_chars=8)

            if not zh_out and aligned_segments:
                last_idx = matched_phrase[-1].idx
                first_idx = matched_phrase[0].idx
                end_seg = seg_by_end_idx.get(last_idx)
                if end_seg is not None:
                    seg_toks, seg_zh = end_seg
                    if first_idx - 1 <= seg_toks[0].idx <= last_idx:
                        zh_out = clean_aligned_zh(seg_zh, max_chars=8)
                if not zh_out:
                    seen_seg_ids: set[int] = set()
                    parts_zh: list[str] = []
                    for pt in matched_phrase:
                        seg_info = seg_by_any_idx.get(pt.idx)
                        if seg_info is None:
                            parts_zh = []
                            break
                        seg_toks, seg_zh = seg_info
                        seg_id = seg_toks[0].idx
                        if seg_id not in seen_seg_ids:
                            seen_seg_ids.add(seg_id)
                            parts_zh.append(seg_zh)
                    if parts_zh:
                        zh_out = clean_aligned_zh("".join(parts_zh), max_chars=8)

            if not zh_out:
                _, abbr_zh, abbr_src = _lookup_with_cache(
                    abbr, glossary_single, word_cache, known_words
                )
                if abbr_zh and abbr_src != "skip":
                    zh_out = clean_aligned_zh(abbr_zh, max_chars=8)

            if not zh_out:
                comp_parts: list[str] = []
                all_ok = True
                for pt in matched_phrase:
                    pt_lower = pt.text.lower()
                    if pt_lower in _ABBR_SKIP_FUNC_WORDS and len(matched_phrase) > 1:
                        continue
                    _, pt_zh, pt_src = _lookup_with_cache(
                        pt.text, glossary_single, word_cache, known_words
                    )
                    if not pt_zh or pt_src == "skip":
                        all_ok = False
                        break
                    part_clean = concise_gloss(pt_zh, max_chars=4)
                    if not part_clean:
                        all_ok = False
                        break
                    comp_parts.append(part_clean)
                if all_ok and comp_parts:
                    zh_out = clean_aligned_zh("".join(comp_parts), max_chars=8)

            if zh_out and zh_out not in META_LABEL_ZH:
                resolved[abbr_lower] = zh_out

    return resolved


def _tokens_from_parsed(
    parsed: list[dict[str, object]],
    page_w: float,
    page_h: float,
) -> list[RawPageToken]:
    """Build normalized RawPageToken list from _expand_raw_pymupdf_words output."""
    hyphen_split_indices: set[int] = set()
    for i in range(len(parsed) - 1):
        curr = parsed[i]
        nxt = parsed[i + 1]
        curr_raw = str(curr["raw"])
        if not curr_raw.endswith("-") or len(curr_raw) < 3:
            continue
        if curr["block_no"] != nxt["block_no"] or curr["line_no"] == nxt["line_no"]:
            continue
        prefix_core, _, _ = _strip_punct_with_bbox(curr_raw[:-1], 0.0, 1.0)
        next_core, _, _ = _strip_punct_with_bbox(str(nxt["raw"]), 0.0, 1.0)
        if prefix_core.isalpha() and next_core.isalpha():
            hyphen_split_indices.add(i)

    def _is_prose_article_a(pos: int, core_text: str) -> bool:
        if core_text not in ("a", "A"):
            return False
        cur_item = parsed[pos]
        raw_stripped = str(cur_item["raw"]).strip()
        raw_no_punct = raw_stripped.rstrip(".,;:!?\"'”’")
        if (
            bool(cur_item.get("in_parens"))
            or _is_raw_parenthesized(raw_stripped)
            or raw_no_punct.endswith((")", "]"))
        ):
            return False
        cur_b, cur_l = int(cur_item["block_no"]), int(cur_item["line_no"])
        has_alpha_neighbor = False
        for offset in (-1, 1):
            nb_pos = pos + offset
            if not (0 <= nb_pos < len(parsed)):
                continue
            nb = parsed[nb_pos]
            if int(nb["block_no"]) != cur_b or int(nb["line_no"]) != cur_l:
                continue
            nb_raw = str(nb["raw"])
            if any(op in nb_raw for op in ("=", "+", "<", ">", "/", "×", "±")):
                return False
            nb_core, _, _ = _strip_punct_with_bbox(nb_raw, 0.0, 1.0)
            if len(nb_core) >= 2 and ALPHA_WORD_RE.fullmatch(nb_core):
                has_alpha_neighbor = True
        return has_alpha_neighbor

    tokens: list[RawPageToken] = []
    for i, item in enumerate(parsed):
        raw_text = str(item["raw"])
        x0 = float(item["x0"])
        y0 = float(item["y0"])
        x1 = float(item["x1"])
        y1 = float(item["y1"])
        is_hyphen = i in hyphen_split_indices

        if is_hyphen:
            trimmed_raw = raw_text[:-1]
            span = max(0.0, x1 - x0)
            if len(raw_text) > 1 and span > 0:
                x1 = max(x0 + 1.0, x1 - span * (0.45 / len(raw_text)))
            core, tx0, tx1 = _strip_punct_with_bbox(trimmed_raw, x0, x1)
        else:
            core, tx0, tx1 = _strip_punct_with_bbox(raw_text, x0, x1)

        if _should_skip_token(core) and not _is_prose_article_a(i, core):
            continue

        nx0 = max(0.0, min(1.0, tx0 / page_w))
        ny0 = max(0.0, min(1.0, y0 / page_h))
        nx1 = max(0.0, min(1.0, tx1 / page_w))
        ny1 = max(0.0, min(1.0, y1 / page_h))
        if nx1 <= nx0 or ny1 <= ny0:
            continue

        in_parens = bool(item.get("in_parens")) or _is_raw_parenthesized(raw_text)
        tokens.append(
            RawPageToken(
                idx=len(tokens),
                x0=nx0,
                y0=ny0,
                x1=nx1,
                y1=ny1,
                text=core,
                block_no=int(item["block_no"]),
                line_no=int(item["line_no"]),
                word_no=int(item["word_no"]),
                is_hyphen_split=is_hyphen,
                in_parens=in_parens,
            )
        )
    return tokens


def extract_page_words(
    pdf_path: Path,
    page_num: int,
    glossary: list[GlossaryTerm],
    word_cache: dict[str, tuple[str, str]],
) -> tuple[float, float, list[PdfWordItem], list[str]]:
    """Extract normalized word bboxes and concise Chinese meanings for one PDF page."""
    glossary_single: dict[str, str] = {}
    glossary_phrases: list[tuple[list[str], str]] = []
    for term in glossary:
        en_clean = normalize_apostrophes(term.en).strip().lower()
        zh_clean = term.zh.strip()
        if not en_clean or not zh_clean:
            continue
        parts = en_clean.split()
        if len(parts) == 1:
            glossary_single[en_clean] = zh_clean
        else:
            glossary_phrases.append((parts, zh_clean))
    glossary_phrases.sort(key=lambda item: len(item[0]), reverse=True)

    normalized_cache = {
        normalize_apostrophes(k).strip().lower(): v for k, v in word_cache.items() if k.strip()
    }
    word_cache = normalized_cache

    known_words = (
        set(OFFLINE_LEXICON.keys())
        | set(glossary_single.keys())
        | set(word_cache.keys())
    )

    doc = pymupdf.open(str(pdf_path))
    try:
        if page_num < 1 or page_num > doc.page_count:
            raise ValueError(f"Page {page_num} out of range (1..{doc.page_count}).")
        page = doc[page_num - 1]
        rect = page.rect
        page_w = float(rect.width) or 1.0
        page_h = float(rect.height) or 1.0
        origin_x = float(rect.x0)
        origin_y = float(rect.y0)
        raw_words = page.get_text("words")
    finally:
        doc.close()

    # Pre-parse raw word tuples (splitting en-dash, numeric-boundary, and punct-glued words)
    parsed_tokens = _expand_raw_pymupdf_words(raw_words, origin_x, origin_y)
    glossary_map = {**glossary_single}
    for phrase_words, phrase_zh in glossary_phrases:
        glossary_map[" ".join(phrase_words)] = phrase_zh
    context_abbrs = _extract_context_abbr_glosses(
        _tokens_from_parsed(parsed_tokens, page_w, page_h),
        glossary_map,
        glossary_single,
        word_cache,
        known_words,
    )

    # Detect line-break hyphenated pairs (e.g. "mono-" + next line "chromatic")
    hyphen_override: dict[int, tuple[str, str, str]] = {}
    for idx in range(len(parsed_tokens) - 1):
        curr = parsed_tokens[idx]
        nxt = parsed_tokens[idx + 1]
        curr_raw = str(curr["raw"])
        if not curr_raw.endswith("-") or len(curr_raw) < 3:
            continue
        if curr["block_no"] != nxt["block_no"] or curr["line_no"] == nxt["line_no"]:
            continue
        prefix_core, _, _ = _strip_punct_with_bbox(curr_raw[:-1], 0.0, 1.0)
        next_core, _, _ = _strip_punct_with_bbox(str(nxt["raw"]), 0.0, 1.0)
        if not prefix_core.isalpha() or not next_core.isalpha():
            continue
        # Try joined word without hyphen first (e.g. "mono-" + "chromatic" -> "monochromatic")
        joined = prefix_core + next_core
        lemma_j, zh_j, src_j = _lookup_with_cache(joined, glossary_single, word_cache, known_words)
        if zh_j and src_j != "skip":
            hyphen_override[idx] = (lemma_j, zh_j, src_j)
            hyphen_override[idx + 1] = (lemma_j, zh_j, src_j)
            continue
        # Otherwise try hyphenated compound (e.g. "line-" + "structured" -> "line-structured")
        compound = f"{prefix_core}-{next_core}"
        lemma_c, zh_c, src_c = _lookup_with_cache(compound, glossary_single, word_cache, known_words)
        if zh_c and src_c != "skip":
            hyphen_override[idx] = (lemma_c, zh_c, src_c)
            hyphen_override[idx + 1] = (lemma_c, zh_c, src_c)

    results: list[PdfWordItem] = []
    missing_seen: set[str] = set()
    missing_words: list[str] = []

    idx = 0
    total = len(parsed_tokens)
    word_seq = 0

    while idx < total:
        tok = parsed_tokens[idx]
        raw_text = str(tok["raw"])
        x0 = float(tok["x0"])
        y0 = float(tok["y0"])
        x1 = float(tok["x1"])
        y1 = float(tok["y1"])
        block_no = int(tok["block_no"])
        line_no = int(tok["line_no"])

        # 1. Try same-line multi-word glossary phrase match
        matched_phrase = False
        if glossary_phrases:
            for phrase_words, phrase_zh in glossary_phrases:
                span = len(phrase_words)
                if idx + span > total:
                    continue
                slice_toks = parsed_tokens[idx : idx + span]
                if not all(
                    int(t["block_no"]) == block_no and int(t["line_no"]) == line_no
                    for t in slice_toks
                ):
                    continue
                # Check reasonable horizontal gap between adjacent words on the same line
                heights = [max(4.0, float(t["y1"]) - float(t["y0"])) for t in slice_toks]
                avg_h = sum(heights) / len(heights)
                gaps_ok = True
                for k in range(span - 1):
                    gap = float(slice_toks[k + 1]["x0"]) - float(slice_toks[k]["x1"])
                    if gap < -avg_h * 0.3 or gap > avg_h * 1.6:
                        gaps_ok = False
                        break
                if not gaps_ok:
                    continue

                cores: list[str] = []
                trimmed_bounds: list[tuple[float, float]] = []
                for t in slice_toks:
                    c, tx0, tx1 = _strip_punct_with_bbox(
                        str(t["raw"]), float(t["x0"]), float(t["x1"])
                    )
                    cores.append(c.lower())
                    trimmed_bounds.append((tx0, tx1))

                if not all(cores):
                    continue
                last_lemma = lemmatize_word(cores[-1], known_words | {phrase_words[-1]})
                if cores == phrase_words or (
                    cores[:-1] == phrase_words[:-1] and last_lemma == phrase_words[-1]
                ):
                    px0 = trimmed_bounds[0][0]
                    px1 = trimmed_bounds[-1][1]
                    py0 = min(float(t["y0"]) for t in slice_toks)
                    py1 = max(float(t["y1"]) for t in slice_toks)
                    results.append(
                        PdfWordItem(
                            id=f"p{page_num}_w{word_seq}",
                            x0=max(0.0, min(1.0, px0 / page_w)),
                            y0=max(0.0, min(1.0, py0 / page_h)),
                            x1=max(0.0, min(1.0, px1 / page_w)),
                            y1=max(0.0, min(1.0, py1 / page_h)),
                            text=" ".join(cores),
                            lookup_key=" ".join(phrase_words),
                            zh=concise_gloss(phrase_zh, max_chars=8),
                            source="glossary",
                        )
                    )
                    word_seq += 1
                    idx += span
                    matched_phrase = True
                    break
        if matched_phrase:
            continue

        # 2. Single word processing (including line-break hyphenated pieces)
        cleaned_raw = raw_text[:-1] if raw_text.endswith("-") and len(raw_text) >= 3 else raw_text
        core, tx0, tx1 = _strip_punct_with_bbox(cleaned_raw, x0, x1)

        if idx in hyphen_override:
            lemma, zh, source = hyphen_override[idx]
            if zh and source != "skip":
                results.append(
                    PdfWordItem(
                        id=f"p{page_num}_w{word_seq}",
                        x0=max(0.0, min(1.0, tx0 / page_w)),
                        y0=max(0.0, min(1.0, y0 / page_h)),
                        x1=max(0.0, min(1.0, tx1 / page_w)),
                        y1=max(0.0, min(1.0, y1 / page_h)),
                        text=core or raw_text,
                        lookup_key=lemma,
                        zh=zh,
                        source=source,  # type: ignore[arg-type]
                    )
                )
                word_seq += 1
            idx += 1
            continue

        if _should_skip_token(core):
            idx += 1
            continue

        if core.lower() in OFFLINE_STOPWORDS and core.lower() not in glossary_single:
            idx += 1
            continue

        lemma, zh, source = _lookup_with_cache(core, glossary_single, word_cache, known_words)

        if not zh and any(c.isupper() for c in core) and core.lower() in context_abbrs:
            zh = context_abbrs[core.lower()]
            lemma = core.lower()
            source = "dict"

        if source == "skip":
            idx += 1
            continue

        if not zh:
            if _is_likely_acronym_or_author(core):
                idx += 1
                continue
            lookup_key = core.lower()
            if lookup_key not in missing_seen and len(missing_words) < 120:
                missing_seen.add(lookup_key)
                missing_words.append(lookup_key)
            results.append(
                PdfWordItem(
                    id=f"p{page_num}_w{word_seq}",
                    x0=max(0.0, min(1.0, tx0 / page_w)),
                    y0=max(0.0, min(1.0, y0 / page_h)),
                    x1=max(0.0, min(1.0, tx1 / page_w)),
                    y1=max(0.0, min(1.0, y1 / page_h)),
                    text=core,
                    lookup_key=lookup_key,
                    zh="",
                    source="missing",
                )
            )
            word_seq += 1
            idx += 1
            continue

        results.append(
            PdfWordItem(
                id=f"p{page_num}_w{word_seq}",
                x0=max(0.0, min(1.0, tx0 / page_w)),
                y0=max(0.0, min(1.0, y0 / page_h)),
                x1=max(0.0, min(1.0, tx1 / page_w)),
                y1=max(0.0, min(1.0, y1 / page_h)),
                text=core,
                lookup_key=lemma,
                zh=zh,
                source=source,  # type: ignore[arg-type]
            )
        )
        word_seq += 1
        idx += 1

    return page_w, page_h, results, missing_words


def extract_raw_page_tokens(
    pdf_path: Path,
    page_num: int,
) -> tuple[float, float, list[RawPageToken]]:
    """Extract ordered, normalized English page tokens for page-level AI contextual alignment.

    Preserves stopwords (so the LLM sees full sentence context and can merge phrases like
    ``rather than`` or ``Degree of Linear Polarization``), while skipping emails, URLs, CJK,
    pure numbers, and single-letter math variables.
    """
    doc = pymupdf.open(str(pdf_path))
    try:
        if page_num < 1 or page_num > doc.page_count:
            raise ValueError(f"Page {page_num} out of range (1..{doc.page_count}).")
        page = doc[page_num - 1]
        rect = page.rect
        page_w = float(rect.width) or 1.0
        page_h = float(rect.height) or 1.0
        origin_x = float(rect.x0)
        origin_y = float(rect.y0)
        raw_words = page.get_text("words")
    finally:
        doc.close()

    parsed = _expand_raw_pymupdf_words(raw_words, origin_x, origin_y)
    tokens = _tokens_from_parsed(parsed, page_w, page_h)
    return page_w, page_h, tokens


def _split_tokens_geometry_safe(span_tokens: list[RawPageToken]) -> list[list[RawPageToken]]:
    """Split a token slice into contiguous same-line, same-column geometry segments.

    NEVER allows a merged box to cross different ``(block_no, line_no)``, vertical row jumps,
    backward horizontal jumps, or column-sized horizontal gaps (``gap > avg_h * 2.2``).
    """
    if len(span_tokens) <= 1:
        return [span_tokens] if span_tokens else []

    segments: list[list[RawPageToken]] = [[span_tokens[0]]]
    for tok in span_tokens[1:]:
        prev = segments[-1][-1]
        avg_h = max(0.004, ((prev.y1 - prev.y0) + (tok.y1 - tok.y0)) * 0.5)
        prev_mid_y = (prev.y0 + prev.y1) * 0.5
        curr_mid_y = (tok.y0 + tok.y1) * 0.5
        gap = tok.x0 - prev.x1

        same_line = (
            tok.block_no == prev.block_no
            and tok.line_no == prev.line_no
            and abs(curr_mid_y - prev_mid_y) <= avg_h * 0.85
            and -avg_h * 0.5 <= gap <= avg_h * 2.2
        )
        if same_line:
            segments[-1].append(tok)
        else:
            segments.append([tok])

    return segments


def _distribute_zh_across_segments(
    zh: str,
    segments: list[list[RawPageToken]],
) -> list[tuple[list[RawPageToken], str]]:
    """Distribute a Chinese gloss cleanly across geometry-split segments without 1-char tearing."""
    if not segments:
        return []
    if len(segments) == 1:
        return [(segments[0], zh)]

    # Never tear a short Chinese phrase into broken 1-char fragments across lines/columns.
    # Only split when every resulting segment can receive at least 2 Chinese characters.
    if len(zh) < len(segments) * 2:
        primary_idx = max(
            range(len(segments)),
            key=lambda i: (
                len(segments[i]),
                max(t.x1 for t in segments[i]) - min(t.x0 for t in segments[i]),
            ),
        )
        return [(segments[primary_idx], zh)]

    total_toks = sum(len(seg) for seg in segments)
    cursor = 0
    remaining_toks = total_toks
    distributed: list[tuple[list[RawPageToken], str]] = []

    for i, seg in enumerate(segments):
        segs_left = len(segments) - i
        chars_left = len(zh) - cursor
        if segs_left == 1:
            take = chars_left
        else:
            ideal = round(chars_left * len(seg) / max(1, remaining_toks))
            min_take = 2
            max_take = chars_left - (segs_left - 1) * 2
            take = max(min_take, min(max_take, ideal))
        piece = zh[cursor : cursor + take]
        if piece:
            distributed.append((seg, piece))
        cursor += take
        remaining_toks -= len(seg)

    return distributed


def _match_glossary_key(
    seg_tokens: list[RawPageToken],
    glossary_map: dict[str, str],
    known_words: set[str],
) -> str | None:
    """Return matching normalized glossary key if this segment matches a user glossary entry."""
    if not glossary_map or not seg_tokens:
        return None
    words_lower = [t.text.lower() for t in seg_tokens]
    exact = " ".join(words_lower)
    if exact in glossary_map:
        return exact
    last_lemma = lemmatize_word(words_lower[-1], known_words)
    if last_lemma != words_lower[-1]:
        lemmatized = " ".join([*words_lower[:-1], last_lemma])
        if lemmatized in glossary_map:
            return lemmatized
    return None


def _tokens_same_visual_line_adjacent(left: RawPageToken, right: RawPageToken) -> bool:
    """Return True when two tokens sit contiguously on the same visual line & column."""
    if left.block_no != right.block_no or left.line_no != right.line_no:
        return False
    avg_h = max(0.004, ((left.y1 - left.y0) + (right.y1 - right.y0)) * 0.5)
    left_mid_y = (left.y0 + left.y1) * 0.5
    right_mid_y = (right.y0 + right.y1) * 0.5
    gap = right.x0 - left.x1
    return abs(right_mid_y - left_mid_y) <= avg_h * 0.85 and -avg_h * 0.5 <= gap <= avg_h * 2.2


def _is_acronym_or_paren_token(tok: RawPageToken) -> bool:
    """Return True when a token is parenthesized or an uppercase acronym (e.g. DoLP, HDR, ID)."""
    return tok.in_parens or sum(1 for ch in tok.text if ch.isupper()) >= 2


def build_aligned_word_items(
    page_num: int,
    tokens: list[RawPageToken],
    raw_spans: list[tuple[int, int, str]],
    glossary: list[GlossaryTerm],
    word_cache: dict[str, tuple[str, str]] | None = None,
) -> list[PdfWordItem]:
    """Convert LLM ``(start_idx, end_idx, zh)`` spans into geometry-safe ``PdfWordItem`` objects.

    Preserves LLM-translated connectors/auxiliaries (`and`, `or`, `for`, `are`, `has become`,
    `of the`, etc.), absorbs adjacent bare articles (`a`/`an`/`the`) on aligned prose lines so
    no English gaps poke through the spotlight, and applies an automatic lexicon/connector
    backstop for any remaining uncovered word on prose lines that have >= 1 AI-aligned span.
    """
    if not tokens:
        return []

    total_tokens = len(tokens)
    cache_map = {
        normalize_apostrophes(k).strip().lower(): v
        for k, v in (word_cache or {}).items()
        if k.strip()
    }
    glossary_map: dict[str, str] = {}
    glossary_single: dict[str, str] = {}
    for term in glossary:
        en_clean = normalize_apostrophes(term.en).strip().lower()
        zh_clean = term.zh.strip()
        if en_clean and zh_clean:
            glossary_map[en_clean] = zh_clean
            if " " not in en_clean:
                glossary_single[en_clean] = zh_clean

    known_words = set(OFFLINE_LEXICON.keys()) | set(glossary_map.keys()) | set(cache_map.keys())
    for key in list(glossary_map.keys()):
        for part in key.split():
            known_words.add(part)

    # 1. Validate bounds, clean Chinese gloss, and reject over-merged clauses / meta-labels
    valid_spans: list[tuple[int, int, str]] = []
    rejected_single_indices: set[int] = set()
    for start_idx, end_idx, raw_zh in raw_spans:
        if not isinstance(start_idx, int) or not isinstance(end_idx, int):
            continue
        if start_idx < 0 or end_idx < start_idx or end_idx >= total_tokens:
            continue
        span_len = end_idx - start_idx + 1
        span_slice = tokens[start_idx : end_idx + 1]
        is_exact_glossary = _match_glossary_key(span_slice, glossary_map, known_words) is not None
        if span_len > 6 and not is_exact_glossary:
            continue
        cleaned_zh = clean_aligned_zh(str(raw_zh), max_chars=10)
        if not cleaned_zh or cleaned_zh in META_LABEL_ZH:
            if start_idx == end_idx:
                tok = tokens[start_idx]
                if cleaned_zh in META_LABEL_ZH or not _is_acronym_or_paren_token(tok):
                    rejected_single_indices.add(start_idx)
            continue
        valid_spans.append((start_idx, end_idx, cleaned_zh))

    # 2. Sort earliest start first, preferring longer phrases on ties, and drop overlaps
    valid_spans.sort(key=lambda item: (item[0], -(item[1] - item[0])))
    accepted_spans: list[tuple[int, int, str]] = []
    occupied_until = -1
    for start_idx, end_idx, cleaned_zh in valid_spans:
        if start_idx <= occupied_until:
            continue
        accepted_spans.append((start_idx, end_idx, cleaned_zh))
        occupied_until = end_idx

    # 3. Collect geometry-safe same-line, same-column segments from AI spans
    # Each entry: [seg_tokens, zh, source, lookup_key]
    emitted_segments: list[tuple[list[RawPageToken], str, PdfWordSource, str]] = []
    covered_indices: set[int] = set()
    aligned_lines: set[tuple[int, int]] = set()
    aligned_blocks: set[int] = set()

    for start_idx, end_idx, cleaned_zh in accepted_spans:
        span_tokens = tokens[start_idx : end_idx + 1]
        raw_segments = _split_tokens_geometry_safe(span_tokens)
        if not raw_segments:
            continue

        # Reject multi-word clauses accidentally spanning multiple PDF lines
        spans_multiple_lines = len({(t.block_no, t.line_no) for t in span_tokens}) > 1
        if spans_multiple_lines and len(span_tokens) > 3:
            continue

        # When a cross-line span splits into segments, strip stopword-only stray halves
        if len(raw_segments) > 1:
            filtered_segments = [
                seg
                for seg in raw_segments
                if (
                    _match_glossary_key(seg, glossary_map, known_words) is not None
                    or not all(t.text.lower() in OFFLINE_STOPWORDS for t in seg)
                )
            ]
            segments = filtered_segments or raw_segments
        else:
            segments = raw_segments

        distributed = _distribute_zh_across_segments(cleaned_zh, segments)
        for seg_tokens, seg_zh in distributed:
            # Skip standalone bare article ("a"/"an"/"the") so Step 4 absorbs it cleanly into
            # its neighboring same-line phrase instead of rendering awkward "该"/"的".
            if len(seg_tokens) == 1 and seg_tokens[0].text.lower() in BARE_ARTICLES:
                aligned_lines.add((seg_tokens[0].block_no, seg_tokens[0].line_no))
                aligned_blocks.add(seg_tokens[0].block_no)
                continue
            phrase_text = " ".join(t.text for t in seg_tokens)
            glossary_hit = _match_glossary_key(seg_tokens, glossary_map, known_words)
            source: PdfWordSource = "glossary" if glossary_hit is not None else "ai_align"
            lookup_key = glossary_hit if glossary_hit is not None else phrase_text.lower()
            emitted_segments.append((list(seg_tokens), seg_zh, source, lookup_key))
            for tok in seg_tokens:
                covered_indices.add(tok.idx)
                aligned_lines.add((tok.block_no, tok.line_no))
                aligned_blocks.add(tok.block_no)

    # 4. Coverage backstop: on any prose line/block with >= 1 AI-aligned span, any eligible
    # body line, or isolated standard section heading, fill remaining uncovered words cleanly.
    lines_by_key: dict[tuple[int, int], list[RawPageToken]] = {}
    for tok in tokens:
        lines_by_key.setdefault((tok.block_no, tok.line_no), []).append(tok)
    tokens_per_line: dict[tuple[int, int], int] = {
        lk: len(line_toks) for lk, line_toks in lines_by_key.items()
    }
    eligible_body_lines: set[tuple[int, int]] = {
        lk
        for lk, line_toks in lines_by_key.items()
        if sum(1 for t in line_toks if len(t.text) >= 2 and t.text.islower()) >= 2
        and min(t.y0 for t in line_toks) >= 0.065
    }
    context_abbrs = _extract_context_abbr_glosses(
        tokens,
        glossary_map,
        glossary_single,
        cache_map,
        known_words,
        aligned_segments=emitted_segments,
    )

    for tok in tokens:
        if tok.idx in covered_indices or tok.idx in rejected_single_indices:
            continue
        lower = tok.text.lower()
        lk = (tok.block_no, tok.line_no)
        in_aligned_prose = (
            lk in aligned_lines or tok.block_no in aligned_blocks or lk in eligible_body_lines
        )
        is_isolated_heading = (
            tokens_per_line.get(lk, 0) == 1 and lower in SECTION_HEADING_BACKSTOP
        )
        if not in_aligned_prose and not is_isolated_heading:
            continue
        if len(tok.text) < 2 or lower in BARE_ARTICLES:
            continue

        fb_zh = ""
        fb_src: PdfWordSource = "dict"
        fb_key = lower

        if is_isolated_heading:
            fb_zh = SECTION_HEADING_BACKSTOP[lower]
            fb_src = "dict"
        elif lower in glossary_single:
            fb_zh = concise_gloss(glossary_single[lower], max_chars=8)
            fb_src = "glossary"
        elif lower in CONNECTOR_BACKSTOP:
            fb_zh = CONNECTOR_BACKSTOP[lower]
            fb_src = "dict"
        else:
            lemma, looked_zh, looked_src = _lookup_with_cache(
                tok.text, glossary_single, cache_map, known_words
            )
            if looked_zh and looked_src != "skip":
                fb_zh = concise_gloss(looked_zh, max_chars=8)
                fb_key = lemma
                fb_src = (
                    looked_src
                    if looked_src in ("glossary", "cache", "dict", "api", "ai_align")
                    else "dict"
                )
            elif any(c.isupper() for c in tok.text) and lower in context_abbrs:
                fb_zh = context_abbrs[lower]
                fb_key = lower
                fb_src = "dict"

        fb_zh = clean_aligned_zh(fb_zh, max_chars=10)
        if fb_zh and fb_zh not in META_LABEL_ZH:
            emitted_segments.append(([tok], fb_zh, fb_src, fb_key))
            covered_indices.add(tok.idx)

    # 5. Absorb adjacent uncovered bare articles ("a", "an", "the") into their neighboring
    # aligned phrase on the SAME visual line so zero bare English articles poke through!
    emitted_segments.sort(key=lambda entry: entry[0][0].idx)
    seg_by_start: dict[int, int] = {entry[0][0].idx: i for i, entry in enumerate(emitted_segments)}
    seg_by_end: dict[int, int] = {entry[0][-1].idx: i for i, entry in enumerate(emitted_segments)}

    for tok in tokens:
        if tok.idx in covered_indices or tok.idx in rejected_single_indices:
            continue
        lk = (tok.block_no, tok.line_no)
        if lk not in aligned_lines and tok.block_no not in aligned_blocks and lk not in eligible_body_lines:
            continue
        if tok.text.lower() not in BARE_ARTICLES:
            continue

        # Prefer absorbing forward into the immediately following span (e.g. "the" + "physical characteristics")
        next_seg_pos = seg_by_start.get(tok.idx + 1)
        if next_seg_pos is not None:
            seg_toks, seg_zh, seg_src, seg_key = emitted_segments[next_seg_pos]
            if _tokens_same_visual_line_adjacent(tok, seg_toks[0]):
                new_toks = [tok, *seg_toks]
                emitted_segments[next_seg_pos] = (new_toks, seg_zh, seg_src, seg_key)
                del seg_by_start[tok.idx + 1]
                seg_by_start[tok.idx] = next_seg_pos
                covered_indices.add(tok.idx)
                continue

        # Otherwise absorb backward into the immediately preceding span on the same line (e.g. "restores" + "the")
        prev_seg_pos = seg_by_end.get(tok.idx - 1)
        if prev_seg_pos is not None:
            seg_toks, seg_zh, seg_src, seg_key = emitted_segments[prev_seg_pos]
            if _tokens_same_visual_line_adjacent(seg_toks[-1], tok):
                new_toks = [*seg_toks, tok]
                emitted_segments[prev_seg_pos] = (new_toks, seg_zh, seg_src, seg_key)
                del seg_by_end[tok.idx - 1]
                seg_by_end[tok.idx] = prev_seg_pos
                covered_indices.add(tok.idx)
                continue

    # 5b. Emit any remaining isolated bare articles ("a", "an", "the") on aligned or eligible body lines
    for tok in tokens:
        if tok.idx in covered_indices or tok.idx in rejected_single_indices:
            continue
        lk = (tok.block_no, tok.line_no)
        if lk not in aligned_lines and tok.block_no not in aligned_blocks and lk not in eligible_body_lines:
            continue
        lower = tok.text.lower()
        if lower not in BARE_ARTICLES:
            continue
        if lower in glossary_single:
            art_zh = concise_gloss(glossary_single[lower], max_chars=8)
            art_src: PdfWordSource = "glossary"
        else:
            art_zh = CONNECTOR_BACKSTOP.get(lower, "")
            art_src = "dict"
        art_zh = clean_aligned_zh(art_zh, max_chars=10)
        if art_zh and art_zh not in META_LABEL_ZH:
            emitted_segments.append(([tok], art_zh, art_src, lower))
            covered_indices.add(tok.idx)

    # 6. Emit final sorted PdfWordItems
    emitted_segments.sort(key=lambda entry: entry[0][0].idx)
    results: list[PdfWordItem] = []
    word_seq = 0
    for seg_tokens, seg_zh, source, lookup_key in emitted_segments:
        px0 = max(0.0, min(1.0, min(t.x0 for t in seg_tokens)))
        py0 = max(0.0, min(1.0, min(t.y0 for t in seg_tokens)))
        px1 = max(0.0, min(1.0, max(t.x1 for t in seg_tokens)))
        py1 = max(0.0, min(1.0, max(t.y1 for t in seg_tokens)))
        if px1 <= px0 or py1 <= py0:
            continue

        phrase_text = " ".join(t.text for t in seg_tokens)
        results.append(
            PdfWordItem(
                id=f"p{page_num}_w{word_seq}",
                x0=px0,
                y0=py0,
                x1=px1,
                y1=py1,
                text=phrase_text,
                lookup_key=lookup_key,
                zh=seg_zh,
                source=source,
            )
        )
        word_seq += 1

    return results


def _is_token_covered_by_cached_words(
    tok: RawPageToken,
    cached_words: list[PdfWordItem],
) -> bool:
    """Return True if tok's center falls inside or substantially overlaps any existing cached span."""
    cx = (tok.x0 + tok.x1) * 0.5
    cy = (tok.y0 + tok.y1) * 0.5
    tok_area = max(1e-9, (tok.x1 - tok.x0) * (tok.y1 - tok.y0))

    for item in cached_words:
        if item.x0 <= cx <= item.x1 and item.y0 <= cy <= item.y1:
            return True
        ix0 = max(tok.x0, item.x0)
        iy0 = max(tok.y0, item.y0)
        ix1 = min(tok.x1, item.x1)
        iy1 = min(tok.y1, item.y1)
        if ix1 > ix0 and iy1 > iy0:
            inter_area = (ix1 - ix0) * (iy1 - iy0)
            if (inter_area / tok_area) >= 0.40:
                return True
            item_area = max(1e-9, (item.x1 - item.x0) * (item.y1 - item.y0))
            iou = inter_area / max(1e-9, tok_area + item_area - inter_area)
            if iou >= 0.25:
                return True
    return False


def supplement_cached_apostrophe_words(
    pdf_path: Path,
    page_num: int,
    cached_words: list[PdfWordItem],
    glossary: list[GlossaryTerm],
    word_cache: dict[str, tuple[str, str]],
) -> list[PdfWordItem]:
    """Self-heal legacy AI page caches by appending any uncovered apostrophe words (e.g. user's).

    Never modifies or overlaps existing cached spans and consumes zero LLM tokens.
    """
    if not pdf_path.is_file():
        return cached_words

    _, _, raw_tokens = extract_raw_page_tokens(pdf_path, page_num)
    apostrophe_tokens = [tok for tok in raw_tokens if "'" in tok.text]
    if not apostrophe_tokens:
        return cached_words

    glossary_single: dict[str, str] = {}
    for term in glossary:
        en_clean = normalize_apostrophes(term.en).strip().lower()
        zh_clean = term.zh.strip()
        if en_clean and zh_clean and " " not in en_clean:
            glossary_single[en_clean] = zh_clean

    normalized_cache = {
        normalize_apostrophes(k).strip().lower(): v for k, v in word_cache.items() if k.strip()
    }
    known_words = (
        set(OFFLINE_LEXICON.keys())
        | set(glossary_single.keys())
        | set(normalized_cache.keys())
    )

    additions: list[PdfWordItem] = []
    add_seq = 0
    for tok in apostrophe_tokens:
        if _is_token_covered_by_cached_words(tok, cached_words):
            continue
        lemma, raw_zh, raw_src = _lookup_with_cache(
            tok.text, glossary_single, normalized_cache, known_words
        )
        if raw_src == "skip" or not raw_zh:
            continue
        cleaned_zh = clean_aligned_zh(raw_zh, max_chars=8)
        if not cleaned_zh or cleaned_zh in META_LABEL_ZH:
            continue
        eff_src: PdfWordSource = (
            raw_src
            if raw_src in ("glossary", "cache", "dict", "api", "ai_align")
            else "dict"
        )
        additions.append(
            PdfWordItem(
                id=f"p{page_num}_ap{add_seq}",
                x0=tok.x0,
                y0=tok.y0,
                x1=tok.x1,
                y1=tok.y1,
                text=tok.text,
                lookup_key=lemma,
                zh=cleaned_zh,
                source=eff_src,
            )
        )
        add_seq += 1

    if not additions:
        return cached_words
    return [*cached_words, *additions]


def find_uncovered_body_words(
    raw_tokens: list[RawPageToken],
    aligned_words: list[PdfWordItem],
    word_cache: dict[str, tuple[str, str]] | None = None,
    *,
    raw_spans: list[tuple[int, int, str]] | None = None,
) -> list[str]:
    """Return deduplicated lowercase uncovered English words on body lines for API backfill."""
    if not raw_tokens:
        return []

    cache_map = {
        normalize_apostrophes(k).strip().lower(): v
        for k, v in (word_cache or {}).items()
        if k.strip()
    }

    rejected_single_indices: set[int] = set()
    if raw_spans:
        total_tokens = len(raw_tokens)
        for start_idx, end_idx, raw_zh in raw_spans:
            if not isinstance(start_idx, int) or not isinstance(end_idx, int):
                continue
            if start_idx < 0 or end_idx < start_idx or end_idx >= total_tokens:
                continue
            if start_idx == end_idx:
                cleaned_zh = clean_aligned_zh(str(raw_zh), max_chars=10)
                if not cleaned_zh or cleaned_zh in META_LABEL_ZH:
                    tok = raw_tokens[start_idx]
                    if cleaned_zh in META_LABEL_ZH or not _is_acronym_or_paren_token(tok):
                        rejected_single_indices.add(start_idx)

    lines_by_key: dict[tuple[int, int], list[RawPageToken]] = {}
    for tok in raw_tokens:
        lines_by_key.setdefault((tok.block_no, tok.line_no), []).append(tok)

    body_line_keys: set[tuple[int, int]] = set()
    covered_token_indices: set[int] = set()
    for lk, line_toks in lines_by_key.items():
        has_aligned = False
        for t in line_toks:
            if _is_token_covered_by_cached_words(t, aligned_words):
                covered_token_indices.add(t.idx)
                has_aligned = True
        lowercase_count = sum(1 for t in line_toks if len(t.text) >= 2 and t.text.islower())
        if has_aligned or (lowercase_count >= 2 and min(t.y0 for t in line_toks) >= 0.065):
            body_line_keys.add(lk)

    missing: list[str] = []
    seen: set[str] = set()
    for tok in raw_tokens:
        if (tok.block_no, tok.line_no) not in body_line_keys:
            continue
        if tok.idx in covered_token_indices or tok.idx in rejected_single_indices:
            continue
        if len(tok.text) < 2:
            continue
        lower = normalize_apostrophes(tok.text).strip().lower()
        if not lower or lower in BARE_ARTICLES or lower in PRESERVED_DOT_ABBRS:
            continue
        if lower in cache_map:
            cached_zh, cached_src = cache_map[lower]
            if cached_src == "skip" or cached_zh.strip():
                continue
        if lower not in seen:
            seen.add(lower)
            missing.append(lower)
            if len(missing) >= 80:
                break

    return missing
