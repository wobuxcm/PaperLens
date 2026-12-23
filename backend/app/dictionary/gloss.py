"""Offline word-by-word interlinear glosser with lemmatization, apostrophe/possessive, prefix, and compound support."""

from __future__ import annotations

import re

from app.dictionary.lexicon import IRREGULAR_LEMMAS, OFFLINE_LEXICON
from app.schemas import GlossSource, GlossaryTerm, WordGlossToken


_APOSTROPHE_TRANS = str.maketrans(
    {
        "\u2019": "'",  # RIGHT SINGLE QUOTATION MARK ’
        "\u2018": "'",  # LEFT SINGLE QUOTATION MARK ‘
        "\u02bc": "'",  # MODIFIER LETTER APOSTROPHE ʼ
        "\u2032": "'",  # PRIME ′
    }
)

_HYPHEN_LIGATURE_TRANS = str.maketrans(
    {
        "\u00ad": "-",  # SOFT HYPHEN
        "\u2010": "-",  # HYPHEN ‐
        "\u2011": "-",  # NON-BREAKING HYPHEN ‑
        "\u2012": "-",  # FIGURE DASH ‒
        "\u2212": "-",  # MINUS SIGN −
        "\ufb00": "ff",  # ﬀ
        "\ufb01": "fi",  # ﬁ
        "\ufb02": "fl",  # ﬂ
        "\ufb03": "ffi",  # ﬃ
        "\ufb04": "ffl",  # ﬄ
        "\ufb05": "st",  # ﬅ
        "\ufb06": "st",  # ﬆ
    }
)


def normalize_apostrophes(text: str) -> str:
    """Normalize typographic/curly apostrophes (’, ‘, ʼ, ′) into plain ASCII apostrophe (')."""
    if not text:
        return text
    return text.translate(_APOSTROPHE_TRANS)


def normalize_hyphens_and_ligatures(text: str) -> str:
    """Normalize non-ASCII hyphens (soft/NB hyphen, minus) and PDF ligatures (fi/fl/ff/ffi/ffl)."""
    if not text:
        return text
    return text.translate(_HYPHEN_LIGATURE_TRANS)


TOKEN_RE = re.compile(
    r"""
    (?P<abbr>(?:Fig|Figs|Eq|Eqs|Ref|Refs|Sec|Tab|Dr|Prof|vs|etc|al|e\.g|i\.e)\.)
    | (?P<math_func>[A-Za-z]\([A-Za-zλφθωr0-9,\s]+\))
    | (?P<number>\d+(?:\.\d+)?%?)
    | (?P<word>[A-Za-z]+(?:[-'’‘ʼ′/][A-Za-z0-9]+)*(?:(?<=[sS])['’‘ʼ′](?![A-Za-z0-9]))?)
    | (?P<punct>[^\sA-Za-z0-9]+)
    """,
    re.VERBOSE,
)

ABBR_GLOSS: dict[str, str] = {
    "fig.": "图",
    "figs.": "图",
    "eq.": "式",
    "eqs.": "式",
    "ref.": "文献",
    "refs.": "文献",
    "sec.": "节",
    "tab.": "表",
    "dr.": "博士",
    "prof.": "教授",
    "vs.": "对比",
    "etc.": "等",
    "al.": "等人",
    "e.g.": "例如",
    "i.e.": "即",
}

CONTRACTION_GLOSS: dict[str, str] = {
    "it's": "它是",
    "that's": "那是",
    "there's": "存在/有",
    "here's": "这里是",
    "what's": "什么是",
    "who's": "谁是",
    "he's": "他是",
    "she's": "她是",
    "let's": "让我们",
    "don't": "不",
    "doesn't": "不",
    "didn't": "没有",
    "can't": "不能",
    "cannot": "不能",
    "won't": "不会",
    "isn't": "不是",
    "aren't": "不是",
    "wasn't": "不是",
    "weren't": "不是",
    "hasn't": "尚未",
    "haven't": "尚未",
    "hadn't": "未曾",
    "couldn't": "不能",
    "wouldn't": "不会",
    "shouldn't": "不应",
    "mustn't": "禁止",
    "needn't": "不必",
    "i'm": "我是",
    "you're": "你是",
    "we're": "我们是",
    "they're": "它们是",
    "i've": "我已",
    "we've": "我们已",
    "they've": "它们已",
    "i'll": "我将",
    "we'll": "我们将",
    "it'll": "它将",
    "they'll": "它们将",
    "i'd": "我会",
    "we'd": "我们会",
    "it'd": "它会",
}

# Ordered longest-prefix-first so e.g. "inter" / "intra" win before "in".
ACADEMIC_PREFIXES: tuple[tuple[str, str], ...] = (
    ("electro", "电"),
    ("thermo", "热"),
    ("pseudo", "伪"),
    ("micro", "微"),
    ("multi", "多"),
    ("super", "超"),
    ("ultra", "超"),
    ("under", "欠/低"),
    ("inter", "间/互"),
    ("intra", "内部"),
    ("quasi", "准"),
    ("photo", "光"),
    ("hyper", "超"),
    ("trans", "跨"),
    ("macro", "宏"),
    ("anti", "抗/反"),
    ("semi", "半"),
    ("auto", "自动"),
    ("nano", "纳米"),
    ("over", "过"),
    ("post", "后"),
    ("poly", "多"),
    ("mono", "单"),
    ("meta", "超构"),
    ("non", "非"),
    ("dis", "非/去"),
    ("mis", "误"),
    ("sub", "亚"),
    ("pre", "预"),
    ("bio", "生物"),
    ("tri", "三"),
    ("un", "非"),
    ("in", "非"),
    ("im", "非"),
    ("ir", "非"),
    ("il", "非"),
    ("re", "再/重"),
    ("co", "共/协同"),
    ("de", "去"),
    ("bi", "双"),
)

# Short function words excluded from blind two-word compound splitting to avoid bogus parses.
_COMPOUND_STOP_PARTS: frozenset[str] = frozenset(
    {
        "the",
        "and",
        "for",
        "are",
        "was",
        "has",
        "had",
        "his",
        "her",
        "its",
        "you",
        "our",
        "who",
        "how",
        "why",
        "yet",
        "too",
        "any",
        "all",
        "but",
        "nor",
        "she",
        "him",
        "did",
        "per",
        "via",
    }
)


def _normalize_gloss_source(raw_source: str) -> GlossSource:
    if raw_source in ("dict", "glossary", "api", "manual"):
        return raw_source  # type: ignore[return-value]
    return "api"


def _normalize_word_cache(
    word_cache: dict[str, tuple[str, str]] | None,
) -> dict[str, tuple[str, str]]:
    if not word_cache:
        return {}
    normalized: dict[str, tuple[str, str]] = {}
    for raw_k, (zh, src) in word_cache.items():
        key = normalize_apostrophes(raw_k).strip().lower()
        if not key:
            continue
        cleaned_zh = (zh or "").strip()
        if not cleaned_zh or src == "skip":
            continue
        normalized[key] = (cleaned_zh, src)
    return normalized


def _format_possessive_zh(base_zh: str) -> str:
    primary = re.split(r"[/；;，,]", base_zh.strip(), maxsplit=1)[0].strip()
    if not primary:
        return ""
    if primary.endswith("的"):
        return primary
    return f"{primary}的"


def lemmatize_word(word: str, known_words: set[str]) -> str:
    """Return the best base lemma for an English word using irregulars + suffix rules."""
    lower = normalize_apostrophes(word).lower()
    if lower in IRREGULAR_LEMMAS:
        return IRREGULAR_LEMMAS[lower]
    if lower in known_words:
        return lower

    candidates: list[str] = []

    if lower.endswith("ies") and len(lower) > 4:
        candidates.append(lower[:-3] + "y")
    if lower.endswith("ves") and len(lower) > 4:
        candidates.extend([lower[:-3] + "f", lower[:-3] + "fe"])
    if lower.endswith("es") and len(lower) > 3:
        candidates.extend([lower[:-2], lower[:-1]])
    if lower.endswith("s") and not lower.endswith("ss") and len(lower) > 3:
        candidates.append(lower[:-1])

    if lower.endswith("ied") and len(lower) > 4:
        candidates.append(lower[:-3] + "y")
    if lower.endswith("ed") and len(lower) > 4:
        stem = lower[:-2]
        candidates.extend([stem, stem + "e"])
        if len(stem) >= 2 and stem[-1] == stem[-2]:
            candidates.append(stem[:-1])

    if lower.endswith("ing") and len(lower) >= 5:
        stem = lower[:-3]
        candidates.extend([stem, stem + "e"])
        if len(stem) >= 2 and stem[-1] == stem[-2]:
            candidates.append(stem[:-1])

    if lower.endswith("ily") and len(lower) > 5:
        candidates.append(lower[:-3] + "y")
    if lower.endswith("ally") and len(lower) > 6:
        candidates.append(lower[:-2])
    if lower.endswith("ly") and len(lower) > 4:
        candidates.extend([lower[:-2], lower[:-2] + "e"])

    if lower.endswith("ier") and len(lower) > 4:
        candidates.append(lower[:-3] + "y")
    if lower.endswith("er") and len(lower) > 4:
        stem = lower[:-2]
        candidates.extend([stem, stem + "e"])
        if len(stem) >= 2 and stem[-1] == stem[-2]:
            candidates.append(stem[:-1])

    if lower.endswith("iest") and len(lower) > 5:
        candidates.append(lower[:-4] + "y")
    if lower.endswith("est") and len(lower) > 5:
        stem = lower[:-3]
        candidates.extend([stem, stem + "e"])
        if len(stem) >= 2 and stem[-1] == stem[-2]:
            candidates.append(stem[:-1])

    for cand in candidates:
        if cand in known_words:
            return cand

    return lower


def _lookup_direct_or_lemma(
    token: str,
    glossary_single: dict[str, str],
    cache_map: dict[str, tuple[str, str]],
    known_words: set[str],
) -> tuple[str, str, str]:
    """Direct + lemmatized lookup across glossary -> word_cache -> OFFLINE_LEXICON."""
    lower = normalize_apostrophes(token).lower()

    if lower in glossary_single:
        return lower, glossary_single[lower], "glossary"
    if lower in cache_map:
        zh, src = cache_map[lower]
        return lower, zh, _normalize_gloss_source(src)
    if lower in OFFLINE_LEXICON:
        return lower, OFFLINE_LEXICON[lower], "dict"

    lemma = lemmatize_word(lower, known_words)
    if lemma in glossary_single:
        return lemma, glossary_single[lemma], "glossary"
    if lemma in cache_map:
        zh, src = cache_map[lemma]
        return lemma, zh, _normalize_gloss_source(src)
    if lemma in OFFLINE_LEXICON:
        return lemma, OFFLINE_LEXICON[lemma], "dict"

    return lemma, "", "dict"


def _lookup_single_word(
    word: str,
    glossary_single: dict[str, str],
    known_words: set[str],
    word_cache: dict[str, tuple[str, str]] | None = None,
    _depth: int = 0,
) -> tuple[str, str, str]:
    """Return (lemma, zh, source) for a single token with full morphological fallbacks."""
    norm_word = normalize_apostrophes(word).strip()
    lower = norm_word.lower()
    if not lower:
        return lower, "", "dict"

    cache_map = _normalize_word_cache(word_cache) if _depth == 0 else (word_cache or {})
    effective_known = known_words | set(cache_map.keys()) if (cache_map and _depth == 0) else known_words

    # 1-4. Exact & lemmatized match: glossary -> word_cache -> OFFLINE_LEXICON
    lemma, direct_zh, direct_src = _lookup_direct_or_lemma(
        lower, glossary_single, cache_map, effective_known
    )
    if direct_zh:
        return lemma, direct_zh, direct_src

    # 5a. Common English contractions (it's, don't, can't, cannot, etc.)
    if lower in CONTRACTION_GLOSS:
        return lower, CONTRACTION_GLOSS[lower], "dict"

    # 5b. Singular possessive ('s) -> base + "的"
    if _depth < 2 and lower.endswith("'s") and len(lower) >= 4:
        base = lower[:-2]
        base_lemma, base_zh, base_src = _lookup_single_word(
            base, glossary_single, effective_known, word_cache=cache_map, _depth=_depth + 1
        )
        if base_zh:
            return base_lemma, _format_possessive_zh(base_zh), base_src

    # 5c. Plural possessive (s') -> base + "的"
    if _depth < 2 and lower.endswith("s'") and len(lower) >= 4:
        base_plural = lower[:-1]
        base_lemma, base_zh, base_src = _lookup_single_word(
            base_plural, glossary_single, effective_known, word_cache=cache_map, _depth=_depth + 1
        )
        if not base_zh and len(lower) >= 5:
            base_lemma, base_zh, base_src = _lookup_single_word(
                lower[:-2], glossary_single, effective_known, word_cache=cache_map, _depth=_depth + 1
            )
        if base_zh:
            return base_lemma, _format_possessive_zh(base_zh), base_src

    # 6. Compound hyphenated / slash word decomposition
    if _depth < 2 and ("-" in norm_word or "/" in norm_word):
        sep = "/" if "/" in norm_word else "-"
        parts = [p for p in norm_word.split(sep) if p]
        if len(parts) >= 2:
            sub_glosses: list[str] = []
            any_glossary = False
            any_api = False
            for part in parts:
                _, part_zh, part_src = _lookup_single_word(
                    part, glossary_single, effective_known, word_cache=cache_map, _depth=_depth + 1
                )
                if part_zh:
                    sub_glosses.append(part_zh.split("/")[0])
                    if part_src == "glossary":
                        any_glossary = True
                    elif part_src == "api":
                        any_api = True
            if sub_glosses:
                src_out = "glossary" if any_glossary else ("api" if any_api else "dict")
                return lower, "".join(sub_glosses), src_out

    # 7. Academic prefix decomposition (e.g. incoherent -> 非相干的, nonuniform -> 非均匀的)
    if _depth == 0 and lower.isalpha() and len(lower) >= 6:
        for prefix, prefix_zh in ACADEMIC_PREFIXES:
            if not lower.startswith(prefix):
                continue
            rest = lower[len(prefix) :]
            if len(rest) < 3:
                continue
            # Restrict assimilated negation prefixes to valid following consonants to avoid false splits.
            if prefix == "im" and rest[0] not in "pbm":
                continue
            if prefix == "ir" and rest[0] != "r":
                continue
            if prefix == "il" and rest[0] != "l":
                continue
            if len(rest) == 3 and rest not in effective_known:
                continue
            _, rest_zh, rest_src = _lookup_direct_or_lemma(
                rest, glossary_single, cache_map, effective_known
            )
            if rest_zh:
                p_clean = prefix_zh.split("/")[0]
                r_clean = rest_zh.split("/")[0]
                combined = r_clean if r_clean.startswith(p_clean) else f"{p_clean}{r_clean}"
                return lower, combined, ("glossary" if rest_src == "glossary" else rest_src)

    # 8. Common two-word compound decomposition (both halves >= 3 letters and hit dictionary)
    if _depth == 0 and lower.isalpha() and len(lower) >= 6:
        for split_idx in range(3, len(lower) - 2):
            left = lower[:split_idx]
            right = lower[split_idx:]
            if left in _COMPOUND_STOP_PARTS or right in _COMPOUND_STOP_PARTS:
                continue
            # Require left half to be an exact dictionary word (prevents spurious splits)
            left_zh = ""
            left_src = "dict"
            if left in glossary_single:
                left_zh, left_src = glossary_single[left], "glossary"
            elif left in cache_map:
                left_zh, left_src = cache_map[left][0], _normalize_gloss_source(cache_map[left][1])
            elif left in OFFLINE_LEXICON:
                left_zh, left_src = OFFLINE_LEXICON[left], "dict"
            if not left_zh:
                continue
            _, right_zh, right_src = _lookup_direct_or_lemma(
                right, glossary_single, cache_map, effective_known
            )
            if not right_zh:
                continue
            if left == "can" and right == "not":
                return lower, "不能", "dict"
            l_clean = left_zh.split("/")[0]
            r_clean = right_zh.split("/")[0]
            src_out = (
                "glossary"
                if (left_src == "glossary" or right_src == "glossary")
                else ("api" if (left_src == "api" or right_src == "api") else "dict")
            )
            return lower, f"{l_clean}{r_clean}", src_out

    return lemma, "", "dict"


def gloss_sentence_offline(
    text: str,
    glossary_terms: list[GlossaryTerm],
    word_cache: dict[str, tuple[str, str]] | None = None,
) -> list[WordGlossToken]:
    """Produce interlinear WordGlossTokens offline with glossary, word_cache, and morphological rules."""
    glossary_single: dict[str, str] = {}
    glossary_phrases: list[tuple[list[str], str]] = []

    for term in glossary_terms:
        en_clean = normalize_apostrophes(term.en).strip().lower()
        zh_clean = term.zh.strip()
        if not en_clean or not zh_clean:
            continue
        words = en_clean.split()
        if len(words) == 1:
            glossary_single[en_clean] = zh_clean
        else:
            glossary_phrases.append((words, zh_clean))

    # Longest multi-word phrases first so e.g. "bound state in the continuum" wins over sub-phrases
    glossary_phrases.sort(key=lambda item: len(item[0]), reverse=True)

    cache_map = _normalize_word_cache(word_cache)
    known_words = set(OFFLINE_LEXICON.keys()) | set(glossary_single.keys()) | set(cache_map.keys())

    # Tokenize input text (normalizing soft hyphens & PDF ligatures while preserving single quotes)
    normalized_text = normalize_hyphens_and_ligatures(text)
    raw_tokens: list[tuple[str, str]] = []
    for match in TOKEN_RE.finditer(normalized_text):
        kind = match.lastgroup or "punct"
        val = match.group(0)
        # If a word ending in -s' / -s’ is immediately preceded by an opening single quote
        # (e.g. ‘users’ or 'users'), detach the closing quote instead of treating it as possessive.
        if (
            kind == "word"
            and len(val) >= 2
            and val[-1] in "'’‘ʼ′"
            and raw_tokens
            and raw_tokens[-1][0] == "punct"
            and raw_tokens[-1][1][-1] in "'‘"
        ):
            raw_tokens.append(("word", val[:-1]))
            raw_tokens.append(("punct", val[-1]))
        else:
            raw_tokens.append((kind, val))

    tokens: list[WordGlossToken] = []
    idx = 0
    total = len(raw_tokens)

    while idx < total:
        kind, value = raw_tokens[idx]

        # Attempt multi-word glossary phrase match when on a word token
        if kind == "word" and glossary_phrases:
            matched_phrase = False
            for phrase_words, phrase_zh in glossary_phrases:
                span_len = len(phrase_words)
                if idx + span_len > total:
                    continue
                slice_items = raw_tokens[idx : idx + span_len]
                if not all(item_kind == "word" for item_kind, _ in slice_items):
                    continue
                candidate_words = [
                    normalize_apostrophes(item_val).lower() for _, item_val in slice_items
                ]
                # Exact match or pluralized last word match (e.g. "Mie resonances", "photonic crystals")
                last_lemma = lemmatize_word(candidate_words[-1], known_words | {phrase_words[-1]})
                if candidate_words == phrase_words or (
                    candidate_words[:-1] == phrase_words[:-1] and last_lemma == phrase_words[-1]
                ):
                    original_phrase = " ".join(item_val for _, item_val in slice_items)
                    tokens.append(
                        WordGlossToken(
                            word=original_phrase,
                            lemma=" ".join(phrase_words),
                            zh=phrase_zh,
                            is_punctuation=False,
                            source="glossary",
                        )
                    )
                    idx += span_len
                    matched_phrase = True
                    break
            if matched_phrase:
                continue

        if kind == "punct":
            tokens.append(
                WordGlossToken(
                    word=value,
                    lemma=value,
                    zh="",
                    is_punctuation=True,
                    source="dict",
                )
            )
        elif kind == "abbr":
            zh = ABBR_GLOSS.get(value.lower(), value)
            tokens.append(
                WordGlossToken(
                    word=value,
                    lemma=value.lower(),
                    zh=zh,
                    is_punctuation=False,
                    source="dict",
                )
            )
        elif kind == "number":
            tokens.append(
                WordGlossToken(
                    word=value,
                    lemma=value,
                    zh=value,
                    is_punctuation=False,
                    source="dict",
                )
            )
        elif kind == "math_func":
            tokens.append(
                WordGlossToken(
                    word=value,
                    lemma=value,
                    zh=f"函数{value}",
                    is_punctuation=False,
                    source="dict",
                )
            )
        else:
            lemma, zh, source = _lookup_single_word(
                value, glossary_single, known_words, word_cache=cache_map
            )
            tokens.append(
                WordGlossToken(
                    word=value,
                    lemma=lemma,
                    zh=zh,
                    is_punctuation=False,
                    source=_normalize_gloss_source(source),
                )
            )

        idx += 1

    return tokens
