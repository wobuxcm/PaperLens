"""Zero-token local Symbol & Abbreviation Glossary extractor for STEM papers."""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass

from app.research_models import PaperSymbolCategory, PaperSymbolItem, PaperSymbolsResponse
from app.schemas import GlossaryTerm, SentenceItem

_MAX_EVIDENCE_LEN = 240

_UNIT_REJECT_EXACT: frozenset[str] = frozenset(
    {
        "nm",
        "um",
        "mm",
        "cm",
        "km",
        "pm",
        "fm",
        "mW",
        "uW",
        "nW",
        "kW",
        "MW",
        "GW",
        "TW",
        "dB",
        "dBm",
        "dBc",
        "dBi",
        "Hz",
        "kHz",
        "MHz",
        "GHz",
        "THz",
        "eV",
        "meV",
        "keV",
        "MeV",
        "GeV",
        "TeV",
        "mA",
        "uA",
        "nA",
        "pA",
        "mV",
        "uV",
        "kV",
        "MV",
        "ms",
        "us",
        "ns",
        "ps",
        "fs",
        "as",
        "mJ",
        "uJ",
        "nJ",
        "kJ",
        "mK",
        "Pa",
        "kPa",
        "MPa",
        "GPa",
        "mol",
        "mL",
        "uL",
        "mg",
        "ug",
        "kg",
        "sr",
        "rad",
        "mrad",
        "deg",
        "ppm",
        "ppb",
        "fps",
        "rpm",
        "dpi",
        "bps",
        "kbps",
        "Mbps",
        "Gbps",
        "Tbps",
        "kB",
        "MB",
        "GB",
        "TB",
    }
)

_ROMAN_NUMERALS: frozenset[str] = frozenset(
    {"I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII"}
)

_ACRONYM_REJECT_LOWER: frozenset[str] = frozenset(
    {
        "fig",
        "figs",
        "eq",
        "eqs",
        "tab",
        "ref",
        "refs",
        "sec",
        "vol",
        "no",
        "ed",
        "eds",
        "al",
        "et",
        "eg",
        "ie",
        "cf",
        "vs",
        "etc",
        "inc",
        "ltd",
        "corp",
        "the",
        "and",
        "for",
        "are",
        "but",
        "not",
        "you",
        "all",
        "can",
        "has",
        "had",
        "her",
        "was",
        "one",
        "our",
        "out",
        "two",
        "use",
        "via",
        "who",
        "why",
        "how",
        "its",
        "may",
        "see",
        "per",
        "in",
        "on",
        "at",
        "to",
        "of",
        "by",
        "as",
        "is",
        "be",
        "or",
        "if",
        "it",
        "we",
        "he",
        "so",
        "do",
        "go",
        "an",
        "up",
        "us",
        "my",
        "me",
    }
)

_LEADING_STOPWORDS: frozenset[str] = frozenset(
    {
        "a",
        "an",
        "and",
        "any",
        "are",
        "as",
        "at",
        "be",
        "been",
        "being",
        "between",
        "both",
        "by",
        "called",
        "denoted",
        "each",
        "for",
        "from",
        "in",
        "into",
        "is",
        "it",
        "its",
        "more",
        "most",
        "named",
        "of",
        "on",
        "onto",
        "or",
        "other",
        "our",
        "over",
        "some",
        "such",
        "termed",
        "that",
        "the",
        "their",
        "these",
        "this",
        "those",
        "through",
        "to",
        "under",
        "using",
        "via",
        "was",
        "we",
        "were",
        "when",
        "where",
        "which",
        "while",
        "with",
    }
)

_CONNECTOR_WORDS: frozenset[str] = frozenset(
    {"of", "the", "and", "to", "for", "in", "on", "by", "with", "at", "from", "or", "a", "an", "de", "la"}
)

_SYMBOL_STOPWORDS: frozenset[str] = frozenset(
    {
        "a",
        "an",
        "in",
        "is",
        "to",
        "by",
        "of",
        "on",
        "as",
        "at",
        "or",
        "it",
        "we",
        "be",
        "no",
        "if",
        "so",
        "do",
        "go",
        "he",
        "me",
        "my",
        "up",
        "us",
        "am",
        "vs",
        "eq",
        "fig",
        "ref",
        "sec",
        "tab",
        "vol",
    }
)

_NON_DEF_PREFIXES: frozenset[str] = frozenset(
    {
        "greater",
        "less",
        "larger",
        "smaller",
        "higher",
        "lower",
        "equal",
        "given",
        "shown",
        "plotted",
        "listed",
        "fixed",
        "chosen",
        "set",
        "assumed",
        "close",
        "near",
        "approximately",
        "about",
        "around",
        "used",
        "computed",
        "calculated",
        "obtained",
        "measured",
        "defined",
        "expressed",
        "written",
        "known",
        "negligible",
        "zero",
        "nonzero",
        "positive",
        "negative",
        "much",
        "very",
        "still",
        "also",
        "not",
        "only",
    }
)

_DIGIT_WORD_MAP: dict[str, tuple[str, ...]] = {
    "1": ("1", "one", "single", "mono", "uni", "first"),
    "2": ("2", "two", "bi", "di", "dual", "double", "second"),
    "3": ("3", "three", "tri", "triple", "third"),
    "4": ("4", "four", "quad", "tetra", "fourth"),
}

_PAREN_ACRONYM_RE = re.compile(r"\(\s*([A-Za-z0-9][A-Za-z0-9\-/]{1,9})\s*\)")
_REVERSE_ACRONYM_RE = re.compile(
    r"(?<![A-Za-z0-9_])([A-Za-z0-9][A-Za-z0-9\-/]{1,9})\s*\(\s*([^()]{4,110}?)\s*\)"
)
_CLAUSE_SPLIT_RE = re.compile(r"[;:\n\(\)\[\]—–]|(?:[.!?]\s+)|(?:,\s+)")
_SUBWORD_RE = re.compile(r"[A-Za-z0-9]+")

# Symbol token: Greek (optionally with Delta/subscript), Latin with _sub or digits,
# uppercase + in/out subscript flattened by PDF extraction (Sin, Sout), or single Latin letter.
_SYM_TOKEN = (
    r"(?:Δ?[α-ωΑ-ΩλφθμσρΔΣΠΩϵε](?:_[A-Za-z0-9]{1,6}|[0-9]{1,2})?"
    r"|Δ[A-Za-z](?:_[A-Za-z0-9]{1,4}|[0-9]{1,2})?"
    r"|[A-Za-z](?:_[A-Za-z0-9]{1,6}|[0-9]{1,2})"
    r"|[A-Z](?:in|out)"
    r"|[A-Za-z])"
)

_SYM_DENOTED_RE = re.compile(
    rf"(?:denoted|represented|defined|written|expressed|labeled|labelled)\s+(?:as|by)\s+"
    rf"(?:the\s+)?(?P<sym>{_SYM_TOKEN})(?![A-Za-z0-9_])",
    re.IGNORECASE,
)

_SYM_WHERE_HEAD_RE = re.compile(
    r"\b(?:where|here)\b\s*,?\s*(?P<clause>[^.;]{3,220})",
    re.IGNORECASE,
)

_SYM_WHERE_ITEM_RE = re.compile(
    rf"^(?:and\s+|,\s*and\s+|,\s*)?(?P<sym>{_SYM_TOKEN})\s+"
    r"(?:is|denotes|represents|stands\s+for|refers\s+to|indicates)\s+"
    r"(?P<defn>[^.;,]{3,90})",
    re.IGNORECASE,
)

_SYM_DIRECT_VERB_RE = re.compile(
    rf"(?<![A-Za-z0-9_])(?P<sym>{_SYM_TOKEN})\s+"
    r"(?:denotes|represents|stands\s+for|refers\s+to)\s+"
    r"(?P<defn>[^.;,]{3,90})",
    re.IGNORECASE,
)

_SYM_LET_RE = re.compile(
    r"\blet\s+(?:the\s+)?(?P<defn>[^.;,]{3,75}?)\s+be\s+"
    rf"(?:(?:denoted|represented|written|labeled|labelled)\s+(?:as|by)\s+)?(?P<sym>{_SYM_TOKEN})(?![A-Za-z0-9_])",
    re.IGNORECASE,
)

_SYM_LET_CONT_RE = re.compile(
    r"^\s*,?\s*and\s+(?P<defn>[^.;,]{3,140}?)\s+(?:be\s+(?:denoted\s+)?)?(?:as|by)\s+"
    rf"(?P<sym>{_SYM_TOKEN})(?![A-Za-z0-9_])",
    re.IGNORECASE,
)

_SYM_LET_SYM_RE = re.compile(
    rf"\blet\s+(?P<sym>{_SYM_TOKEN})\s+(?:be|denote|represent)\s+(?:the\s+|an?\s+)?(?P<defn>[^.;,]{3,85})",
    re.IGNORECASE,
)

_SYM_ZH_WHERE_RE = re.compile(
    rf"(?:其中|式中|这里)\s*[,，]?\s*(?P<sym>{_SYM_TOKEN})\s*(?:为|是|表示|代表|指代|定义为)\s*(?P<defn>[^。；，,;（(]{{2,36}})"
)

_ZH_NP_BOUNDARY_RE = re.compile(
    r"(?:我们|本文|本研究|该方法|该方案|能够|可以|需要|用来|用于|通过|采用|引入|使用|应用|结合|"
    r"计算|测量|估计|基于|实现|获得|得到|包含|包括|作为|利用|针对|表示|称为|验证|提出|构建|建立|"
    r"设计|开发|描述|依赖|揭示|解决|克服|进行|执行|完成|开展|"
    r"(?:场景|系统|方法|图像|过程|实验|模型|区域|空间|领域|环境|表面)中|"
    r"在|从|由|把|将|被|对|以|和|与|及|或|的|了|为|是)"
)

_PRE_DENOTED_TRIM_RE = re.compile(
    r"(?:^|[,;:\(]|\b(?:using|via|with|from|into|by|as|through|employing|introducing|defining|"
    r"representing|computing|calculating|measuring|obtain(?:ing)?|get(?:ting)?|has|have|had|"
    r"which|that|where|when|while|and|or|namely|called|termed|between|for)\b)\s*",
    re.IGNORECASE,
)

_SEQ_NUM_RE = re.compile(r"(\d+)")


@dataclass
class _CandidateHit:
    symbol: str
    category: PaperSymbolCategory
    definition_en: str
    definition_zh: str | None
    first_page: int
    first_seq_id: str
    first_block_id: str | None
    evidence_en: str
    evidence_zh: str | None


def _clean_text(text: str) -> str:
    return re.sub(r"\s+", " ", unicodedata.normalize("NFKC", text or "")).strip()


def _truncate_evidence(text: str | None) -> str | None:
    if not text:
        return None
    cleaned = _clean_text(text)
    if not cleaned:
        return None
    if len(cleaned) <= _MAX_EVIDENCE_LEN:
        return cleaned
    return cleaned[: _MAX_EVIDENCE_LEN - 3].rstrip() + "..."


def _seq_sort_key(seq_id: str) -> tuple[int, str]:
    m = _SEQ_NUM_RE.search(seq_id or "")
    return (int(m.group(1)) if m else 10**9, seq_id or "")


def _is_valid_acronym(token: str) -> bool:
    sf = token.strip()
    if len(sf) < 2 or len(sf) > 10:
        return False
    if sf in _UNIT_REJECT_EXACT or sf in _ROMAN_NUMERALS:
        return False
    if sf.lower() in _ACRONYM_REJECT_LOWER:
        return False
    if not any("A" <= ch <= "Z" for ch in sf):
        return False
    if re.search(r"\d{3,}", sf):
        return False
    digits = sum(1 for ch in sf if ch.isdigit())
    letters = sum(1 for ch in sf if ch.isalpha())
    if letters == 0:
        return False
    # Allow 2D / 3D / 4D / 1D, but reject mostly-numeric codes like 2A34
    if digits > letters:
        return False
    # Reject normal capitalized English words (e.g., "Table", "Laser", "Rough")
    if len(sf) >= 4 and sf[0].isupper() and sf[1:].islower() and "-" not in sf and "/" not in sf:
        return False
    return True


def _is_valid_symbol(sym: str) -> bool:
    cleaned = sym.strip()
    if not cleaned or len(cleaned) > 12:
        return False
    if cleaned in _UNIT_REJECT_EXACT or cleaned in _ROMAN_NUMERALS:
        return False
    if cleaned.lower() in _SYMBOL_STOPWORDS:
        return False
    # Reject pure digits or strings starting with digits
    if cleaned[0].isdigit():
        return False
    return True


def _token_match_positions(sf: str, idx: int, token: str, *, allow_x_prefix: bool) -> list[int]:
    """Return possible next sf indices after consuming >= 1 chars from `token` starting at token[0]."""
    if idx >= len(sf) or not token:
        return []
    tl = token.lower()
    ch = sf[idx]
    results: list[int] = []

    # Digit-to-number-word rule (e.g. 3D -> three-dimensional, 2D -> two-dimensional)
    if ch in _DIGIT_WORD_MAP and tl.startswith(_DIGIT_WORD_MAP[ch]):
        results.append(idx + 1)

    # Extended / extreme x-prefix rule (e.g. xR -> extended reality)
    if allow_x_prefix and ch == "x" and tl.startswith("ex"):
        results.append(idx + 1)

    # Standard rule: first consumed char MUST match token[0]; subsequent chars from sf may
    # also match later positions inside the same token (e.g. infrared -> IR, wavelength -> WL,
    # multilayer -> ML, multi -> Multi).
    if tl[0] == ch:
        results.append(idx + 1)
        pos = 1
        cur = idx + 1
        while cur < len(sf) and pos < len(tl):
            found = tl.find(sf[cur], pos)
            if found == -1:
                break
            cur += 1
            pos = found + 1
            results.append(cur)

    # Deduplicate preserving order
    seen: set[int] = set()
    unique: list[int] = []
    for nxt in results:
        if nxt not in seen:
            seen.add(nxt)
            unique.append(nxt)
    return unique


def _align_acronym_to_tokens(sf_core: str, tokens: list[str]) -> bool:
    """Verify `sf_core` aligns cleanly across `tokens` (Schwartz-Hearst style)."""
    n_tok = len(tokens)
    n_sf = len(sf_core)
    if n_tok == 0 or n_sf == 0:
        return False

    # Single-word abbreviation (e.g. "infrared" -> "IR", "ultraviolet" -> "UV")
    if n_tok == 1:
        tl = tokens[0].lower()
        if len(tl) < max(5, n_sf + 2) or n_sf > 3:
            return False
        if tl[0] != sf_core[0]:
            return False
        pos = 1
        for ch in sf_core[1:]:
            found = tl.find(ch, pos)
            if found == -1:
                return False
            pos = found + 1
        return True

    # Multi-token alignment via tiny memoized DFS:
    # - Token 0 MUST consume sf_core[0] (at token[0], or 'ex' for 'x', or digit-word).
    # - Last token MUST consume at least the final char sf_core[-1].
    # - At most 1 non-connector token may be skipped (and connectors like 'of', 'to' may be skipped).
    memo: dict[tuple[int, int, int], bool] = {}

    def dfs(tok_i: int, sf_i: int, skipped_content: int) -> bool:
        state = (tok_i, sf_i, skipped_content)
        if state in memo:
            return memo[state]

        if tok_i == n_tok:
            return sf_i == n_sf

        tok = tokens[tok_i]
        is_first = tok_i == 0
        is_last = tok_i == n_tok - 1

        # Option 1: consume 1+ characters of sf_core from this token
        if sf_i < n_sf:
            next_indices = _token_match_positions(
                sf_core,
                sf_i,
                tok,
                allow_x_prefix=is_first,
            )
            for nxt in next_indices:
                if is_last:
                    if nxt == n_sf:
                        memo[state] = True
                        return True
                else:
                    if dfs(tok_i + 1, nxt, skipped_content):
                        memo[state] = True
                        return True

        # Option 2: skip this token (forbidden for first and last tokens)
        if not is_first and not is_last:
            if tok.lower() in _CONNECTOR_WORDS:
                if dfs(tok_i + 1, sf_i, skipped_content):
                    memo[state] = True
                    return True
            elif skipped_content < 1 and n_sf >= 3:
                if dfs(tok_i + 1, sf_i, skipped_content + 1):
                    memo[state] = True
                    return True

        memo[state] = False
        return False

    return dfs(0, 0, 0)


def _extract_long_form_before(prefix: str, short_form: str) -> str | None:
    """Find the shortest valid full phrase immediately preceding `(<short_form>)`."""
    sf_core = re.sub(r"[^A-Za-z0-9]", "", short_form).lower()
    if len(sf_core) < 2:
        return None

    # Isolate the clause immediately preceding the opening parenthesis
    parts = _CLAUSE_SPLIT_RE.split(prefix)
    clause = parts[-1].strip() if parts else ""
    if not clause:
        return None
    # Strip trailing citation brackets like "[18]" if any slipped between phrase and parens
    clause = re.sub(r"\s*\[[\d,\s–-]+\]\s*$", "", clause).strip()
    if not clause:
        return None

    subwords = list(_SUBWORD_RE.finditer(clause))
    if not subwords:
        return None

    max_window = min(len(subwords), max(len(sf_core) * 2 + 2, len(sf_core) + 5))
    window = subwords[-max_window:]
    if window[-1].group(0).lower() in _CONNECTOR_WORDS:
        return None

    # Try shortest candidate spans first (rightmost start -> leftmost start)
    for start in range(len(window) - 1, -1, -1):
        cand_tokens = [m.group(0) for m in window[start:]]
        first_lower = cand_tokens[0].lower()
        if first_lower in _LEADING_STOPWORDS:
            continue
        if first_lower.isdigit() and sf_core[0] != first_lower[0]:
            continue
        if not _align_acronym_to_tokens(sf_core, cand_tokens):
            continue
        span_text = clause[window[start].start() : window[-1].end()].strip(" -–—,:;.")
        if not span_text or span_text.lower() == short_form.lower():
            continue
        if len(span_text) <= len(short_form) and not any(ch.isdigit() for ch in short_form):
            continue
        return span_text
    return None


def _extract_long_form_inside(short_form: str, inner: str) -> str | None:
    """Validate reverse `<ACRONYM> (<Full Phrase>)` definition."""
    cleaned = inner.strip(" .,;:")
    if not cleaned or len(cleaned) > 100:
        return None
    if re.match(r"^(?:e\.g\.|i\.e\.|fig\.|eq\.|table|sec\.|ref\.|see\b|cf\.)", cleaned, re.I):
        return None
    if any(ch in cleaned for ch in ("=", "<", ">", ";")):
        return None

    sf_core = re.sub(r"[^A-Za-z0-9]", "", short_form).lower()
    if len(sf_core) < 2:
        return None

    subwords = [m.group(0) for m in _SUBWORD_RE.finditer(cleaned)]
    if not subwords or len(subwords) > max(len(sf_core) * 2 + 2, len(sf_core) + 5):
        return None
    if subwords[0].lower() in _LEADING_STOPWORDS or subwords[-1].lower() in _CONNECTOR_WORDS:
        return None
    if cleaned.lower() == short_form.lower():
        return None
    if _align_acronym_to_tokens(sf_core, subwords):
        return cleaned
    return None


def _clean_symbol_definition(raw: str) -> str | None:
    cleaned = _clean_text(raw)
    cleaned = re.sub(r"\s*\[[\d,\s–-]+\]\s*", " ", cleaned)
    # Trim unclosed trailing parenthetical fragments (e.g. "(i" from "(i.e., ...)")
    cleaned = re.sub(r"\s*\([^)]*$", "", cleaned).strip(" ,;:.()—–-")
    cleaned = re.sub(r"^(?:the|an?|our|this|that)\s+", "", cleaned, flags=re.IGNORECASE).strip()
    cleaned = re.sub(r"\s+(?:which|that|where|when|while)\b.*$", "", cleaned, flags=re.IGNORECASE).strip(
        " ,;:.()—–-"
    )
    if len(cleaned) < 3 or len(cleaned) > 140:
        return None
    first_word = re.match(r"([A-Za-z]+)", cleaned)
    if first_word and first_word.group(1).lower() in _NON_DEF_PREFIXES:
        return None
    if not re.search(r"[A-Za-z]{2,}|[\u4e00-\u9fff]{2,}", cleaned):
        return None
    return cleaned


def _extract_phrase_before_denoted(prefix: str) -> str | None:
    text = _clean_text(prefix)
    # Strip trailing citation brackets, comma, "is"/"are"/"can be"/"may be"
    text = re.sub(r"\s*\[[\d,\s–-]+\]\s*$", "", text)
    text = re.sub(
        r"(?:\s*,|\s+(?:is|are|was|were|can\s+be|may\s+be|will\s+be|be))+\s*$",
        "",
        text,
        flags=re.IGNORECASE,
    ).strip()
    if not text:
        return None
    # Keep the trailing noun phrase after the rightmost clause boundary / introducer
    segments = [seg.strip() for seg in _PRE_DENOTED_TRIM_RE.split(text) if seg and seg.strip()]
    if not segments:
        return None
    cand = segments[-1]
    return _clean_symbol_definition(cand)


def _trim_zh_noun_phrase(raw_before: str) -> str | None:
    cleaned = _clean_text(raw_before)
    cleaned = re.sub(r"\s*\[[\d,\s–-]+\]\s*$", "", cleaned).strip(" ，。；：、,;:-—–()（）")
    if not cleaned:
        return None
    parts = [p.strip() for p in _ZH_NP_BOUNDARY_RE.split(cleaned) if p and p.strip()]
    cand = parts[-1] if parts else cleaned
    cand = cand.strip(" ，。；：、,;:-—–()（）")
    cjk_count = len(re.findall(r"[\u4e00-\u9fff]", cand))
    if cjk_count < 2 or len(cand) > 28:
        return None
    return cand


def _extract_zh_from_translation(
    symbol: str,
    translated_text: str | None,
    category: PaperSymbolCategory,
) -> str | None:
    if not translated_text:
        return None
    zh = _clean_text(translated_text)
    if not zh:
        return None

    escaped = re.escape(symbol)
    flags = re.IGNORECASE if category == "acronym" and len(symbol) >= 3 else 0

    if category == "acronym":
        # Primary: "线偏振度（DoLP）" or "飞行时间 (ToF)"
        m = re.search(
            rf"(?P<before>[^，。；：、！？,;:\n()（）]{{1,42}}?)\s*[（(]\s*{escaped}\s*[）)]",
            zh,
            flags,
        )
        if m:
            gloss = _trim_zh_noun_phrase(m.group("before"))
            if gloss:
                return gloss
        # Reverse: "DoLP（线偏振度）"
        m_rev = re.search(
            rf"(?<![A-Za-z0-9_]){escaped}\s*[（(]\s*(?P<inner>[\u4e00-\u9fff][\u4e00-\u9fff0-9A-Za-z\-·]{{1,26}})\s*[）)]",
            zh,
            flags,
        )
        if m_rev:
            inner = m_rev.group("inner").strip()
            if len(re.findall(r"[\u4e00-\u9fff]", inner)) >= 2:
                return inner
        return None

    # Symbol Chinese definitions in translated sentence
    # 1. "其中，M 表示穆勒矩阵" / "其中 f 为散射系数" / "其中 n 表示参与计算的波长数量"
    m_where = re.search(
        rf"(?:其中|式中|这里)\s*[,，]?\s*{escaped}(?![A-Za-z0-9_])\s*(?:为|是|表示|代表|指代|定义为)\s*(?P<defn>[^。；，,;（(]{{2,34}})",
        zh,
    )
    if m_where:
        cand = m_where.group("defn").strip(" ，。；：")
        if len(re.findall(r"[\u4e00-\u9fff]", cand)) >= 2:
            return cand

    # 2. "设入射光的斯托克斯矢量为 Sin" / "，经...后的光的斯托克斯矢量为 Sout"
    m_let = re.search(
        rf"(?:设|令|，|,)\s*(?P<defn>[^，。；（）()\[\]]{{2,40}}?)\s*(?:记?为|记作|表示为|定义为)\s*{escaped}(?![A-Za-z0-9_])",
        zh,
    )
    if m_let:
        cand = m_let.group("defn").strip(" ，。；：")
        if len(re.findall(r"[\u4e00-\u9fff]", cand)) >= 2:
            return cand

    # 3. "四元素斯托克斯矢量 [18]（记为 S）"
    m_den = re.search(
        rf"(?P<before>[^，。；]{{2,30}}?)\s*(?:\[[\d,\s–-]+\])?\s*[（(]?\s*(?:记为|记作|表示为|定义为)\s*{escaped}(?![A-Za-z0-9_])",
        zh,
    )
    if m_den:
        gloss = _trim_zh_noun_phrase(m_den.group("before"))
        if gloss:
            return gloss

    # 4. Fallback parenthetical "<gloss>（S）"
    m_par = re.search(
        rf"(?P<before>[^，。；：、！？,;:\n]{{2,36}}?)\s*[（(]\s*{escaped}\s*[）)]",
        zh,
    )
    if m_par:
        return _trim_zh_noun_phrase(m_par.group("before"))
    return None


def _lookup_glossary_zh(
    symbol: str,
    definition_en: str,
    glossary_map: dict[str, str],
) -> str | None:
    if not glossary_map:
        return None
    hit = glossary_map.get(symbol.strip().lower())
    if hit:
        return hit
    hit = glossary_map.get(definition_en.strip().lower())
    if hit:
        return hit
    return None


def _extract_acronyms_from_sentence(text: str) -> list[tuple[str, str]]:
    """Return list of (acronym, definition_en) found in a single sentence."""
    found: list[tuple[str, str]] = []
    seen_local: set[str] = set()

    # Pattern 1: <Full Phrase> (<ACRONYM>)
    for match in _PAREN_ACRONYM_RE.finditer(text):
        sf = match.group(1).strip()
        if not _is_valid_acronym(sf):
            continue
        key = sf.lower()
        if key in seen_local:
            continue
        long_form = _extract_long_form_before(text[: match.start()], sf)
        if long_form:
            seen_local.add(key)
            found.append((sf, long_form))

    # Pattern 2: <ACRONYM> (<Full Phrase>)
    for match in _REVERSE_ACRONYM_RE.finditer(text):
        sf = match.group(1).strip()
        if not _is_valid_acronym(sf):
            continue
        key = sf.lower()
        if key in seen_local:
            continue
        long_form = _extract_long_form_inside(sf, match.group(2))
        if long_form:
            seen_local.add(key)
            found.append((sf, long_form))

    return found


def _extract_symbols_from_sentence(text: str) -> list[tuple[str, str]]:
    """Return list of (symbol, definition_en) explicitly defined in prose."""
    found: list[tuple[str, str]] = []
    seen_local: set[str] = set()

    def add_hit(sym: str, defn: str | None) -> None:
        cleaned_sym = sym.strip()
        if not _is_valid_symbol(cleaned_sym) or cleaned_sym in seen_local:
            return
        if not defn:
            return
        seen_local.add(cleaned_sym)
        found.append((cleaned_sym, defn))

    # Pattern S3a: "Let the <Definition> be (denoted as/by) <SYM>[, and <Definition2> as <SYM2>]"
    for match in _SYM_LET_RE.finditer(text):
        defn = _clean_symbol_definition(match.group("defn"))
        sym = match.group("sym")
        add_hit(sym, defn)
        # Handle continuation like ", and that of the reflected light as Sout"
        tail = text[match.end() :]
        cont = _SYM_LET_CONT_RE.match(tail)
        if cont:
            raw_defn2 = cont.group("defn").strip()
            if defn and re.match(r"^that\s+of\b", raw_defn2, re.IGNORECASE):
                head_noun = re.split(r"\bof\b", defn, maxsplit=1, flags=re.IGNORECASE)[0].strip()
                if head_noun:
                    raw_defn2 = re.sub(
                        r"^that\s+of\b",
                        f"{head_noun} of",
                        raw_defn2,
                        flags=re.IGNORECASE,
                    )
            add_hit(cont.group("sym"), _clean_symbol_definition(raw_defn2))

    # Pattern S3b: "Let <SYM> be/denote/represent <Definition>"
    for match in _SYM_LET_SYM_RE.finditer(text):
        add_hit(match.group("sym"), _clean_symbol_definition(match.group("defn")))

    # Pattern S1: "<Definition>, denoted/represented/defined/written/expressed/labeled as/by <SYM>"
    for match in _SYM_DENOTED_RE.finditer(text):
        sym = match.group("sym")
        if sym in seen_local:
            continue
        defn = _extract_phrase_before_denoted(text[: match.start()])
        add_hit(sym, defn)

    # Pattern S2a: "where/here <SYM> is/denotes/represents/... <Definition> [and <SYM2> ...]"
    for match in _SYM_WHERE_HEAD_RE.finditer(text):
        clause = match.group("clause")
        # Split compound "where λ is the wavelength and φ denotes the phase"
        sub_clauses = re.split(r"(?:,\s*(?:and\s+)?|\s+and\s+)(?=[A-Za-zα-ωΑ-ΩΔϵε])", clause)
        for sub in sub_clauses:
            sub_m = _SYM_WHERE_ITEM_RE.match(sub.strip())
            if sub_m:
                add_hit(sub_m.group("sym"), _clean_symbol_definition(sub_m.group("defn")))

    # Pattern S2b: standalone "<SYM> denotes/represents/stands for/refers to <Definition>"
    for match in _SYM_DIRECT_VERB_RE.finditer(text):
        sym = match.group("sym")
        if sym in seen_local:
            continue
        add_hit(sym, _clean_symbol_definition(match.group("defn")))

    # Pattern S4: Chinese papers ("其中 λ 表示入射波长")
    for match in _SYM_ZH_WHERE_RE.finditer(text):
        sym = match.group("sym")
        defn = match.group("defn").strip(" ，。；：")
        if len(defn) >= 2:
            add_hit(sym, defn)

    return found


def _count_occurrences(symbol: str, category: PaperSymbolCategory, joined_text: str) -> int:
    escaped = re.escape(symbol)
    flags = re.IGNORECASE if category == "acronym" and len(symbol) >= 3 else 0
    pattern = re.compile(rf"(?<![A-Za-z0-9_]){escaped}(?![A-Za-z0-9_])", flags)
    return max(1, len(pattern.findall(joined_text)))


def extract_paper_symbols(
    paper_id: str,
    sentences: list[SentenceItem],
    glossary: list[GlossaryTerm] | None = None,
) -> PaperSymbolsResponse:
    """Extract paper-specific acronyms and physical/math symbols locally (0 API tokens)."""
    glossary_map: dict[str, str] = {}
    for term in glossary or []:
        en = term.en.strip().lower()
        zh = term.zh.strip()
        if en and zh:
            glossary_map[en] = zh

    ordered_sentences = sorted(
        sentences,
        key=lambda s: (s.page_num, _seq_sort_key(s.seq_id)),
    )
    cleaned_texts = [_clean_text(s.source_text) for s in ordered_sentences]

    acronym_hits: dict[str, _CandidateHit] = {}
    symbol_hits: dict[str, _CandidateHit] = {}

    # Pass 1: extract acronyms across all body sentences first so we don't duplicate them as symbols
    for sent, src_clean in zip(ordered_sentences, cleaned_texts):
        if not src_clean:
            continue
        for sf, defn_en in _extract_acronyms_from_sentence(src_clean):
            key = sf.lower()
            if key in acronym_hits:
                # Backfill definition_zh if earlier hit lacked one and this sentence has translation
                existing = acronym_hits[key]
                if not existing.definition_zh and sent.translated_text:
                    zh = _extract_zh_from_translation(existing.symbol, sent.translated_text, "acronym")
                    if zh:
                        existing.definition_zh = zh
                continue
            def_zh = _lookup_glossary_zh(sf, defn_en, glossary_map) or _extract_zh_from_translation(
                sf, sent.translated_text, "acronym"
            )
            acronym_hits[key] = _CandidateHit(
                symbol=sf,
                category="acronym",
                definition_en=defn_en,
                definition_zh=def_zh,
                first_page=sent.page_num,
                first_seq_id=sent.seq_id,
                first_block_id=sent.block_id,
                evidence_en=_truncate_evidence(src_clean) or src_clean[:_MAX_EVIDENCE_LEN],
                evidence_zh=_truncate_evidence(sent.translated_text),
            )

    # Pass 2: extract explicitly defined math / physical symbols
    for sent, src_clean in zip(ordered_sentences, cleaned_texts):
        if not src_clean:
            continue
        for sym, defn_en in _extract_symbols_from_sentence(src_clean):
            if sym.lower() in acronym_hits:
                continue
            if sym in symbol_hits:
                existing = symbol_hits[sym]
                if not existing.definition_zh and sent.translated_text:
                    zh = _extract_zh_from_translation(existing.symbol, sent.translated_text, "symbol")
                    if zh:
                        existing.definition_zh = zh
                continue
            def_zh = _lookup_glossary_zh(sym, defn_en, glossary_map) or _extract_zh_from_translation(
                sym, sent.translated_text, "symbol"
            )
            if not def_zh and re.search(r"[\u4e00-\u9fff]{2,}", defn_en):
                def_zh = defn_en
            symbol_hits[sym] = _CandidateHit(
                symbol=sym,
                category="symbol",
                definition_en=defn_en,
                definition_zh=def_zh,
                first_page=sent.page_num,
                first_seq_id=sent.seq_id,
                first_block_id=sent.block_id,
                evidence_en=_truncate_evidence(src_clean) or src_clean[:_MAX_EVIDENCE_LEN],
                evidence_zh=_truncate_evidence(sent.translated_text),
            )

    all_hits = list(acronym_hits.values()) + list(symbol_hits.values())
    all_hits.sort(
        key=lambda h: (h.first_page, _seq_sort_key(h.first_seq_id), 0 if h.category == "acronym" else 1, h.symbol.lower())
    )

    joined_text = "\n".join(cleaned_texts)
    items: list[PaperSymbolItem] = []
    for hit in all_hits:
        prefix = "acr" if hit.category == "acronym" else "sym"
        item_id = f"{prefix}-{hit.symbol.lower() if hit.category == 'acronym' else hit.symbol}"
        items.append(
            PaperSymbolItem(
                id=item_id,
                symbol=hit.symbol,
                category=hit.category,
                definition_en=hit.definition_en,
                definition_zh=hit.definition_zh,
                first_page=hit.first_page,
                first_seq_id=hit.first_seq_id,
                first_block_id=hit.first_block_id,
                evidence_en=hit.evidence_en,
                evidence_zh=hit.evidence_zh,
                occurrence_count=_count_occurrences(hit.symbol, hit.category, joined_text),
            )
        )

    return PaperSymbolsResponse(
        paper_id=paper_id,
        items=items,
        acronym_count=len(acronym_hits),
        symbol_count=len(symbol_hits),
    )
