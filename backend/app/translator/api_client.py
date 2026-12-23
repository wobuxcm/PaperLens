"""OpenAI-compatible LLM translator, connectivity ping, and contextual word glosser.

Supports bounded-concurrency batch translation, incremental persistence callbacks,
and DashScope ``qwen3`` fast mode (``enable_thinking: false`` with 400 fallback).
API keys are never logged or included in error messages.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from collections.abc import Callable
from typing import Any, Literal

import httpx

from app.dictionary.gloss import normalize_apostrophes, normalize_hyphens_and_ligatures
from app.dictionary.pdf_words import RawPageToken
from app.schemas import ApiConfig, GlossaryTerm, SentenceItem, WordGlossToken
from app.translator.exchange import parse_translation_content

logger = logging.getLogger("paperlens.api_client")


def _normalize_completions_url(base_url: str) -> str:
    cleaned = base_url.strip().rstrip("/")
    if cleaned.endswith("/chat/completions"):
        return cleaned
    if cleaned.endswith("/v1"):
        return f"{cleaned}/chat/completions"
    return f"{cleaned}/chat/completions"


def _is_dashscope_qwen3(url: str, model: str) -> bool:
    return "dashscope.aliyuncs.com" in url.lower() and "qwen3" in model.lower()


def _sanitize_error(exc: Exception, api_key: str) -> str:
    msg = str(exc) or exc.__class__.__name__
    if api_key and api_key in msg:
        msg = msg.replace(api_key, "***")
    return msg[:300]


async def _post_completion(
    client: httpx.AsyncClient,
    url: str,
    headers: dict[str, str],
    payload: dict[str, Any],
) -> httpx.Response:
    """Send a chat completion request; if DashScope rejects ``enable_thinking``, retry without it."""
    response = await client.post(url, headers=headers, json=payload)
    if response.status_code == 400 and "enable_thinking" in payload:
        fallback_payload = {k: v for k, v in payload.items() if k != "enable_thinking"}
        response = await client.post(url, headers=headers, json=fallback_payload)
    return response


async def ping_llm_api(
    api_config: ApiConfig,
    *,
    timeout_s: float = 20.0,
) -> tuple[bool, int, str, str | None]:
    """Send a tiny connectivity ping and return (ok, latency_ms, reply, error)."""
    url = _normalize_completions_url(api_config.base_url)
    headers = {
        "Authorization": f"Bearer {api_config.api_key}",
        "Content-Type": "application/json",
    }
    payload: dict[str, Any] = {
        "model": api_config.model,
        "temperature": 0.0,
        "max_tokens": 16,
        "messages": [
            {"role": "user", "content": "Reply with OK only."},
        ],
    }
    if _is_dashscope_qwen3(url, api_config.model):
        payload["enable_thinking"] = False

    started = time.perf_counter()
    try:
        async with httpx.AsyncClient(timeout=timeout_s) as client:
            response = await _post_completion(client, url, headers, payload)
            latency_ms = int((time.perf_counter() - started) * 1000)
            if response.status_code >= 400:
                detail = response.text[:200].replace(api_config.api_key, "***")
                return False, latency_ms, "", f"HTTP {response.status_code}: {detail}"
            data = response.json()
            reply = (
                str(
                    data.get("choices", [{}])[0]
                    .get("message", {})
                    .get("content", "")
                )
                .strip()
            )
            return True, latency_ms, reply or "OK", None
    except Exception as exc:
        latency_ms = int((time.perf_counter() - started) * 1000)
        return False, latency_ms, "", _sanitize_error(exc, api_config.api_key)


async def translate_sentences_via_api(
    sentences: list[SentenceItem],
    glossary: list[GlossaryTerm],
    api_config: ApiConfig,
    *,
    batch_size: int = 15,
    max_concurrency: int = 3,
    timeout_s: float = 90.0,
    on_batch_done: Callable[[dict[str, str]], None] | None = None,
) -> tuple[dict[str, str], list[str]]:
    """Translate sentences in concurrent batches with retry and optional incremental persistence."""
    if not sentences:
        return {}, []

    url = _normalize_completions_url(api_config.base_url)
    headers = {
        "Authorization": f"Bearer {api_config.api_key}",
        "Content-Type": "application/json",
    }
    glossary_block = "\n".join(f"- {t.en}: {t.zh}" for t in glossary[:60])
    use_no_think = _is_dashscope_qwen3(url, api_config.model)

    batches = [
        sentences[start : start + batch_size]
        for start in range(0, len(sentences), batch_size)
    ]
    semaphore = asyncio.Semaphore(max(1, max_concurrency))

    async def run_batch(
        client: httpx.AsyncClient,
        batch: list[SentenceItem],
    ) -> tuple[dict[str, str], list[str]]:
        expected_ids = [s.seq_id for s in batch]
        user_lines = "\n".join(f"[{s.seq_id}] {s.source_text}" for s in batch)
        glossary_section = (
            f"\nPreferred user glossary (apply when contextually appropriate):\n{glossary_block}"
            if glossary_block
            else ""
        )
        payload: dict[str, Any] = {
            "model": api_config.model,
            "temperature": 0.2,
            "messages": [
                {
                    "role": "system",
                    "content": (
                        "You are an expert academic translator specializing in scientific and "
                        "engineering research papers across disciplines. Translate every English "
                        "sentence into precise, natural Simplified Chinese while respecting the "
                        "paper's domain terminology and mathematical notation. Preserve every "
                        "[Sxxx] tag strictly one per line with no extra commentary."
                        f"{glossary_section}"
                    ),
                },
                {"role": "user", "content": user_lines},
            ],
        }
        if use_no_think:
            payload["enable_thinking"] = False

        async with semaphore:
            for attempt in range(2):
                try:
                    response = await _post_completion(client, url, headers, payload)
                    response.raise_for_status()
                    data = response.json()
                    message_content = (
                        data.get("choices", [{}])[0]
                        .get("message", {})
                        .get("content", "")
                    )
                    parsed, missing, _ = parse_translation_content(
                        message_content, expected_ids
                    )
                    if parsed or attempt == 1:
                        if parsed and on_batch_done is not None:
                            on_batch_done(parsed)
                        return parsed, missing
                except (httpx.HTTPError, ValueError, KeyError, IndexError):
                    if attempt == 0:
                        await asyncio.sleep(0.8)
                        continue
                    return {}, expected_ids
            return {}, expected_ids

    async with httpx.AsyncClient(timeout=timeout_s) as client:
        results = await asyncio.gather(*(run_batch(client, batch) for batch in batches))

    translated_all: dict[str, str] = {}
    failed_seq_ids: list[str] = []
    for parsed, missing in results:
        translated_all.update(parsed)
        failed_seq_ids.extend(missing)

    return translated_all, failed_seq_ids


async def gloss_sentence_via_api(
    text: str,
    glossary: list[GlossaryTerm],
    api_config: ApiConfig,
    *,
    timeout_s: float = 45.0,
) -> list[WordGlossToken]:
    """Generate contextual interlinear word-by-word Chinese glosses via an OpenAI-compatible API."""
    url = _normalize_completions_url(api_config.base_url)
    headers = {
        "Authorization": f"Bearer {api_config.api_key}",
        "Content-Type": "application/json",
    }
    glossary_hint = ", ".join(f"{t.en}={t.zh}" for t in glossary[:40])

    glossary_hint_section = (
        f" Domain glossary hints (apply when contextually relevant): {glossary_hint}"
        if glossary_hint
        else ""
    )

    payload: dict[str, Any] = {
        "model": api_config.model,
        "temperature": 0.1,
        "messages": [
            {
                "role": "system",
                "content": (
                    "Return ONLY a JSON array of objects with keys: "
                    'word (string), lemma (string), zh (concise 1-6 char Simplified Chinese contextual gloss, empty for punctuation), '
                    "is_punctuation (boolean). Keep every token of the input sentence in exact order."
                    f"{glossary_hint_section}"
                ),
            },
            {"role": "user", "content": text},
        ],
    }
    if _is_dashscope_qwen3(url, api_config.model):
        payload["enable_thinking"] = False

    async with httpx.AsyncClient(timeout=timeout_s) as client:
        response = await _post_completion(client, url, headers, payload)
        response.raise_for_status()
        data = response.json()
        raw_content = (
            data.get("choices", [{}])[0]
            .get("message", {})
            .get("content", "")
        )

    json_match = re.search(r"\[.*\]", raw_content, re.DOTALL)
    if not json_match:
        raise ValueError("LLM response did not contain a valid JSON token array.")

    items = json.loads(json_match.group(0))
    tokens: list[WordGlossToken] = []
    for item in items:
        word = str(item.get("word", ""))
        if not word:
            continue
        is_punct = bool(item.get("is_punctuation", False))
        tokens.append(
            WordGlossToken(
                word=word,
                lemma=normalize_apostrophes(str(item.get("lemma", word.lower()))).strip().lower(),
                zh="" if is_punct else str(item.get("zh", "")).strip(),
                is_punctuation=is_punct,
                source="api",
            )
        )
    if not tokens:
        raise ValueError("LLM returned empty token list.")
    return tokens


async def enrich_words_via_api(
    words: list[str],
    paper_title: str,
    api_config: ApiConfig,
    *,
    timeout_s: float = 30.0,
) -> dict[str, str]:
    """Batch-resolve concise 1-4 char Chinese meanings for unknown English academic words."""
    cleaned_words = list(
        dict.fromkeys(
            normalize_apostrophes(w).strip().lower() for w in words if w.strip()
        )
    )
    if not cleaned_words:
        return {}

    url = _normalize_completions_url(api_config.base_url)
    headers = {
        "Authorization": f"Bearer {api_config.api_key}",
        "Content-Type": "application/json",
    }

    payload: dict[str, Any] = {
        "model": api_config.model,
        "temperature": 0.1,
        "messages": [
            {
                "role": "system",
                "content": (
                    "Return ONLY a JSON object mapping each English word (using the exact lowercase "
                    "input key) to its single most accurate, concise Simplified Chinese meaning "
                    "(1-4 Chinese characters) suited to the academic paper's context. "
                    "Translate meaningful domain acronyms and technical abbreviations concisely "
                    "(e.g. dolp->\"线偏振度\", tof->\"飞行时间\", hdr->\"高动态范围\"). "
                    "Only if a token is a person's name, place/institution name, publisher name, "
                    "non-translatable code, or gibberish, map it to an empty string \"\". "
                    "No markdown fences or commentary."
                ),
            },
            {
                "role": "user",
                "content": (
                    f"Paper title: {paper_title}\n"
                    f"Words: {json.dumps(cleaned_words, ensure_ascii=False)}"
                ),
            },
        ],
    }
    if _is_dashscope_qwen3(url, api_config.model):
        payload["enable_thinking"] = False

    async with httpx.AsyncClient(timeout=timeout_s) as client:
        response = await _post_completion(client, url, headers, payload)
        response.raise_for_status()
        data = response.json()
        raw_content = (
            data.get("choices", [{}])[0]
            .get("message", {})
            .get("content", "")
        )

    json_match = re.search(r"\{.*\}", raw_content, re.DOTALL)
    if not json_match:
        raise ValueError("LLM response did not contain a valid JSON object.")

    parsed = json.loads(json_match.group(0))
    if not isinstance(parsed, dict):
        raise ValueError("LLM word gloss response was not a JSON object.")

    result: dict[str, str] = {}
    lower_parsed = {
        normalize_apostrophes(str(k)).strip().lower(): str(v or "").strip()
        for k, v in parsed.items()
    }
    for key in cleaned_words:
        val = lower_parsed.get(key, "")
        primary = re.split(r"[/；;，,]", val, maxsplit=1)[0].strip() if val else ""
        primary = re.sub(r"[（(][^）)]*[）)]", "", primary).strip() or primary
        result[key] = primary[:6]
    return result


def _group_tokens_by_line(tokens: list[RawPageToken]) -> list[list[RawPageToken]]:
    """Group ordered tokens into visual PDF lines sharing ``(block_no, line_no)``."""
    lines: list[list[RawPageToken]] = []
    for tok in tokens:
        if (
            lines
            and lines[-1][0].block_no == tok.block_no
            and lines[-1][0].line_no == tok.line_no
        ):
            lines[-1].append(tok)
        else:
            lines.append([tok])
    return lines


def _chunk_page_tokens(
    tokens: list[RawPageToken],
    *,
    split_threshold: int = 90,
    target_chunk_size: int = 72,
) -> list[list[RawPageToken]]:
    """Split a PDF page's tokens into compact ~72-token chunks on block/line boundaries.

    Compact 5-6 line chunks ensure 100% per-line full-prose coverage without output fatigue
    or truncation, and run concurrently for fast end-to-end page alignment.
    """
    if not tokens:
        return []
    if len(tokens) <= split_threshold:
        return [tokens]

    lines = _group_tokens_by_line(tokens)
    chunks: list[list[RawPageToken]] = []
    current: list[RawPageToken] = []
    soft_block_cut = int(target_chunk_size * 0.68)

    for line in lines:
        if not current:
            current.extend(line)
            continue

        new_block = line[0].block_no != current[-1].block_no
        projected = len(current) + len(line)
        should_split = (
            (new_block and len(current) >= soft_block_cut and projected > target_chunk_size)
            or (len(current) >= target_chunk_size)
            or (projected > split_threshold)
        )
        if should_split:
            chunks.append(current)
            current = list(line)
        else:
            current.extend(line)

    if current:
        if chunks and len(current) < 25 and len(chunks[-1]) + len(current) <= split_threshold + 15:
            chunks[-1].extend(current)
        else:
            chunks.append(current)

    return chunks


def _format_tokens_for_alignment(
    chunk: list[RawPageToken],
) -> tuple[str, dict[str, list[RawPageToken]]]:
    """Format chunk into readable ``L1: word word ...`` visual lines (blank line between blocks).

    Using per-line exact English phrase alignment eliminates LLM integer-index drift and makes
    cross-line spans structurally impossible.
    """
    line_groups = _group_tokens_by_line(chunk)
    rendered_lines: list[str] = []
    line_map: dict[str, list[RawPageToken]] = {}
    prev_block: int | None = None

    for line_i, line_toks in enumerate(line_groups, start=1):
        label = f"L{line_i}"
        line_map[label] = line_toks
        block_no = line_toks[0].block_no
        if prev_block is not None and block_no != prev_block:
            rendered_lines.append("")
        parts = [
            f"{tok.text}-" if tok.is_hyphen_split else tok.text
            for tok in line_toks
        ]
        rendered_lines.append(f"{label}: " + " ".join(parts))
        prev_block = block_no

    return "\n".join(rendered_lines), line_map


def _select_chunk_glossary_hints(
    chunk: list[RawPageToken],
    glossary: list[GlossaryTerm],
    *,
    limit: int = 50,
) -> str:
    """Prioritize user glossary terms that actually appear in this chunk, plus general hints."""
    if not glossary:
        return ""
    chunk_text_lower = " ".join(t.text.lower() for t in chunk)
    matched: list[GlossaryTerm] = []
    others: list[GlossaryTerm] = []
    for term in glossary:
        en_lower = term.en.strip().lower()
        if not en_lower or not term.zh.strip():
            continue
        if en_lower in chunk_text_lower:
            matched.append(term)
        else:
            others.append(term)
    selected = (matched + others)[:limit]
    return ", ".join(f"{t.en}={t.zh}" for t in selected)


_PHRASE_WORD_RE = re.compile(
    r"(?:[Ee]\.[Gg]\.|[Ii]\.[Ee]\.|[1-4][Dd]|[A-Za-z][A-Za-z'-]*[A-Za-z](?:(?<=[sS])'(?![A-Za-z0-9]))?|[Aa](?![A-Za-z0-9'-]))"
)
_SPAN_PAIR_RE = re.compile(
    r'\[\s*"((?:\\.|[^"\\])*)"\s*,\s*"((?:\\.|[^"\\])*)"\s*\]'
)
_SPAN_TRIPLE_RE = re.compile(
    r'\[\s*(\d+)\s*,\s*(\d+)\s*,\s*"((?:\\.|[^"\\])*)"\s*\]'
)
_LINE_KEY_ANCHOR_RE = re.compile(r'"(L\d+)"\s*:', re.IGNORECASE)


def _normalize_phrase_words(phrase: str) -> list[str]:
    """Tokenize an LLM-returned English phrase using the same word filter as PDF extraction."""
    cleaned = (
        normalize_apostrophes(normalize_hyphens_and_ligatures(phrase))
        .replace("\u2013", " ")
        .replace("\u2014", " ")
    )
    return [m.group(0).lower().rstrip("-") for m in _PHRASE_WORD_RE.finditer(cleaned)]


def _match_line_items_to_tokens(
    items: list[Any],
    line_toks: list[RawPageToken],
) -> list[tuple[int, int, str]]:
    """Deterministically align per-line ``["en phrase", "zh"]`` or ``[s, e, "zh"]`` to global indices."""
    if not items or not line_toks:
        return []

    line_len = len(line_toks)
    tok_words = [
        normalize_apostrophes(normalize_hyphens_and_ligatures(t.text)).lower()
        for t in line_toks
    ]
    tok_flat = [w.replace("-", "") for w in tok_words]
    occupied = [False] * line_len
    cursor = 0
    out: list[tuple[int, int, str]] = []

    def _find_contiguous(
        needle: list[str],
        haystack: list[str],
        start_from: int,
    ) -> int | None:
        n = len(needle)
        if n == 0 or n > line_len:
            return None
        for pos in range(start_from, line_len - n + 1):
            if any(occupied[pos : pos + n]):
                continue
            if haystack[pos : pos + n] == needle:
                return pos
        for pos in range(0, min(start_from, line_len - n + 1)):
            if any(occupied[pos : pos + n]):
                continue
            if haystack[pos : pos + n] == needle:
                return pos
        return None

    for item in items:
        if not isinstance(item, (list, tuple)):
            continue

        # Support [local_start, local_end, "zh"] 3-element format
        if len(item) >= 3 and isinstance(item[0], int) and isinstance(item[1], int):
            s_local, e_local = int(item[0]), int(item[1])
            zh = str(item[2] or "").strip()
            if 0 <= s_local <= e_local < line_len and zh and not any(occupied[s_local : e_local + 1]):
                for k in range(s_local, e_local + 1):
                    occupied[k] = True
                cursor = max(cursor, e_local + 1)
                out.append((line_toks[s_local].idx, line_toks[e_local].idx, zh))
            continue

        # Primary format: ["english phrase", "简洁中文"]
        if len(item) < 2:
            continue
        en_raw = str(item[0] or "").strip()
        zh = str(item[1] or "").strip()
        if not en_raw or not zh:
            continue

        needle = _normalize_phrase_words(en_raw)
        if not needle:
            continue

        hit_pos = _find_contiguous(needle, tok_words, cursor)
        hit_len = len(needle)

        # Fallback 1: match ignoring bare articles ('a'/'an'/'the') if LLM omitted or added one
        if hit_pos is None:
            bare_articles = {"a", "an", "the"}
            needle_no_art = [w for w in needle if w not in bare_articles]
            if needle_no_art and needle_no_art != needle:
                hit_pos = _find_contiguous(needle_no_art, tok_words, cursor)
                hit_len = len(needle_no_art)

        # Fallback 2: match ignoring hyphen boundaries (e.g. "line structured" <-> "line-structured")
        if hit_pos is None:
            joined_needle = "".join(w.replace("-", "") for w in needle)
            if joined_needle:
                for pos in list(range(cursor, line_len)) + list(range(0, cursor)):
                    if occupied[pos]:
                        continue
                    acc = ""
                    for end_pos in range(pos, min(line_len, pos + 7)):
                        if occupied[end_pos]:
                            break
                        acc += tok_flat[end_pos]
                        if acc == joined_needle:
                            hit_pos = pos
                            hit_len = end_pos - pos + 1
                            break
                        if not joined_needle.startswith(acc):
                            break
                    if hit_pos is not None:
                        break

        if hit_pos is not None:
            end_pos = hit_pos + hit_len - 1
            for k in range(hit_pos, end_pos + 1):
                occupied[k] = True
            cursor = max(cursor, end_pos + 1)
            out.append((line_toks[hit_pos].idx, line_toks[end_pos].idx, zh))

    return out


def _decode_json_str(raw_escaped: str) -> str:
    try:
        return str(json.loads(f'"{raw_escaped}"')).strip()
    except json.JSONDecodeError:
        return raw_escaped.strip()


def _extract_entries_from_slice(snippet: str) -> list[list[Any]]:
    entries: list[list[Any]] = []
    for match in _SPAN_PAIR_RE.finditer(snippet):
        en = _decode_json_str(match.group(1))
        zh = _decode_json_str(match.group(2))
        if en and zh:
            entries.append([en, zh])
    if entries:
        return entries
    for match in _SPAN_TRIPLE_RE.finditer(snippet):
        s_idx = int(match.group(1))
        e_idx = int(match.group(2))
        zh = _decode_json_str(match.group(3))
        if s_idx <= e_idx and zh:
            entries.append([s_idx, e_idx, zh])
    return entries


def _parse_alignment_spans(
    raw_content: str,
    line_map: dict[str, list[RawPageToken]] | None = None,
) -> list[tuple[int, int, str]]:
    """Parse per-line JSON ``{"L1": [["en", "zh"], ...]}`` into global ``(idx0, idx1, zh)`` tuples.

    Also supports flat global ``[[start_idx, end_idx, "zh"], ...]`` fallback when ``line_map``
    is omitted or the response is a top-level array.
    """
    cleaned = raw_content.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```[a-zA-Z0-9_-]*\s*", "", cleaned)
        cleaned = re.sub(r"\s*```$", "", cleaned).strip()

    # 1. Preferred format: JSON object keyed by line label {"L1": [["en", "zh"], ...], ...}
    if line_map:
        obj_match = re.search(r"\{.*\}", cleaned, re.DOTALL)
        if obj_match:
            try:
                parsed_obj = json.loads(obj_match.group(0))
                if isinstance(parsed_obj, dict):
                    out: list[tuple[int, int, str]] = []
                    for raw_label, items in parsed_obj.items():
                        label = str(raw_label).strip().upper()
                        line_toks = line_map.get(label)
                        if line_toks and isinstance(items, list):
                            out.extend(_match_line_items_to_tokens(items, line_toks))
                    return out
            except json.JSONDecodeError:
                pass

        # Robust key-anchor slice fallback when JSON has minor truncation or trailing comma
        anchors = list(_LINE_KEY_ANCHOR_RE.finditer(cleaned))
        if anchors:
            out_fallback: list[tuple[int, int, str]] = []
            for i, anchor in enumerate(anchors):
                label = anchor.group(1).upper()
                line_toks = line_map.get(label)
                if not line_toks:
                    continue
                slice_start = anchor.end()
                slice_end = anchors[i + 1].start() if i + 1 < len(anchors) else len(cleaned)
                entries = _extract_entries_from_slice(cleaned[slice_start:slice_end])
                out_fallback.extend(_match_line_items_to_tokens(entries, line_toks))
            return out_fallback

    # 2. Fallback: flat JSON array [[start_idx, end_idx, "zh"], ...]
    arr_match = re.search(r"\[.*\]", cleaned, re.DOTALL)
    if arr_match:
        try:
            parsed = json.loads(arr_match.group(0))
            if isinstance(parsed, list):
                spans: list[tuple[int, int, str]] = []
                for item in parsed:
                    if not isinstance(item, (list, tuple)) or len(item) < 3:
                        continue
                    try:
                        s_idx = int(item[0])
                        e_idx = int(item[1])
                    except (TypeError, ValueError):
                        continue
                    zh = str(item[2] or "").strip()
                    if s_idx <= e_idx and zh:
                        spans.append((s_idx, e_idx, zh))
                return spans
        except json.JSONDecodeError:
            pass

    if cleaned in ("[]", "{}"):
        return []
    raise ValueError("LLM page alignment response did not contain a valid JSON span object/array.")


async def align_page_words_via_api(
    tokens: list[RawPageToken],
    paper_title: str,
    glossary: list[GlossaryTerm],
    api_config: ApiConfig,
    *,
    timeout_s: float = 60.0,
    max_concurrency: int = 8,
) -> list[tuple[int, int, str]]:
    """Produce page-level contextual word & phrase Chinese alignments via an OpenAI-compatible LLM.

    Splits pages into compact ~95-token visual-line chunks and maps exact per-line English spans
    deterministically onto PDF token boxes so index drift and cross-line spans cannot occur.
    """
    if not tokens:
        return []

    url = _normalize_completions_url(api_config.base_url)
    headers = {
        "Authorization": f"Bearer {api_config.api_key}",
        "Content-Type": "application/json",
    }
    use_no_think = _is_dashscope_qwen3(url, api_config.model)
    chunks = _chunk_page_tokens(tokens)
    semaphore = asyncio.Semaphore(max(1, max_concurrency))

    system_base = (
        "You are an expert academic translator aligning English research paper lines for a "
        "full-coverage in-place PDF spotlight overlay across any scientific or engineering field.\n"
        "Input: visual PDF lines labeled `L1:`, `L2:`, ... (blank lines separate paragraphs; a "
        "trailing `-` marks a line-break hyphenated prefix).\n"
        "Output: ONLY a compact JSON object mapping EVERY line label (`\"L1\"`, `\"L2\"`, ...) to "
        "an ordered array of `[\"exact English span from that line\", \"简洁中文\"]` pairs. "
        "No markdown fences, no commentary.\n"
        "STRICT RULES:\n"
        "1. COMPLETE FULL-LINE COVERAGE (CRITICAL): On EVERY title, abstract, heading, and body "
        "prose line, cover EVERY SINGLE WORD from left to right with ZERO English holes left "
        "untranslated! Keep spans tight (1-4 words normally; max 5 words ONLY for fixed academic "
        "terms like `Degree of Linear Polarization`->\"线偏振度\"). NEVER merge a full clause or 6+ words!\n"
        "2. NATURAL PHRASE MERGING & ARTICLES: Merge articles (`the`, `a`, `an`), auxiliaries, and "
        "short prepositions naturally into adjacent same-line phrases so no bare English word "
        "remains uncovered: e.g. `of the pattern`->\"图案的\", `has become a`->\"已成为\", "
        "`a mainstream solution`->\"主流方案\", `onto the target surface`->\"到目标表面\", "
        "`by projecting a pattern`->\"通过投影图案\", `the physical characteristics`->\"物理特性\", "
        "`for material identification`->\"用于材料识别\", `induced by`->\"引起的\", "
        "`are recovered`->\"被恢复\", `via triangulation`->\"通过三角测量\", "
        "`relies on`->\"依赖于\", `rather than`->\"而非\", `the monochromatic nature`->\"单色特性\". "
        "Translate parenthesized domain acronyms (`(ToF)`, `(DoLP)`, `(ID)`, `(CL)`) concisely in "
        "context rather than leaving them bare.\n"
        "3. TRANSLATE STANDALONE CONNECTORS WHEN NOT MERGED: If a connector, preposition, or "
        "auxiliary stands between phrases, translate it concisely instead of skipping it: "
        "`and`->\"和\", `or`->\"或\", `for`->\"用于\", `in`->\"在\", `of`->\"的\", `are`->\"被\", "
        "`is`->\"是\", `with`->\"具有\", `by`->\"通过\", `from`->\"从\", `to`->\"以\", `into`->\"至\", `onto`->\"到\".\n"
        "4. EXACT SAME-LINE SUBSTRINGS ONLY: Copy each English span verbatim from THAT SINGLE LINE "
        "(never combine words across two different lines). If a phrase wraps to the next line, "
        "translate each line's portion naturally on its own line.\n"
        "5. NATURAL CONCISE CHINESE (1-8 chars): Use fluent Chinese phrasing (`induced by`->\"引起的\", "
        "`are recovered`->\"被恢复\", NOT stiff word-order inversions like \"由引起\"/\"通过恢复\"). "
        "Merge any trailing bare article (`the`/`a`/`an`) at a line end into its preceding verb or "
        "preposition (`restores the`->\"恢复\", `realizing the`->\"实现\") rather than translating `the` as \"的\". "
        "Disambiguate by context (`nature`->\"特性\", `present`->\"提出\", `cue`->\"线索\", "
        "`basis`->\"依据\", `profile`->\"轮廓\"). Never use slashes `/`, ellipses `...`/`…`, or parentheses.\n"
        "6. OMIT ONLY METADATA LINES: Map journal/publisher headers (`Research Article`, `Vol.`, "
        "`Optics Express`), author names, affiliations/universities/cities, emails, dates, and "
        "copyright/license lines to `[]`. NEVER output meta-labels like \"期刊名\", \"作者\", \"机构名\", \"地名\".\n\n"
        "Example input:\n"
        "L1: Research Article Optics Express\n"
        "L2: that typically relies on highly coherent laser sources rather than conventional illumination\n"
        "L3: However the monochromatic nature of laser light restricts the acquisition of complete surface\n"
        "L4: coordinates are recovered via triangulation and high accuracy or fringe pattern\n"
        "Example output:\n"
        '{"L1":[],"L2":[["that","其"],["typically","通常"],["relies on","依赖于"],["highly coherent","高相干"],'
        '["laser sources","激光源"],["rather than","而非"],["conventional","常规"],["illumination","照明"]],'
        '"L3":[["However","然而"],["the monochromatic nature","单色特性"],["of laser light","激光的"],'
        '["restricts","限制"],["the acquisition","获取"],["of","的"],["complete surface","完整表面"]],'
        '"L4":[["coordinates","坐标"],["are recovered","被恢复"],["via triangulation","通过三角测量"],'
        '["and","和"],["high accuracy","高精度"],["or","或"],["fringe pattern","条纹图案"]]}'
    )

    async def run_chunk(
        client: httpx.AsyncClient,
        chunk: list[RawPageToken],
    ) -> list[tuple[int, int, str]]:
        min_idx = chunk[0].idx
        max_idx = chunk[-1].idx
        glossary_hint = _select_chunk_glossary_hints(chunk, glossary)
        glossary_section = (
            f"\nUser domain glossary (apply when contextually relevant): {glossary_hint}"
            if glossary_hint
            else ""
        )
        formatted, line_map = _format_tokens_for_alignment(chunk)
        payload: dict[str, Any] = {
            "model": api_config.model,
            "temperature": 0.1,
            "messages": [
                {"role": "system", "content": f"{system_base}{glossary_section}"},
                {
                    "role": "user",
                    "content": f"Paper title: {paper_title}\n\n{formatted}",
                },
            ],
        }
        if use_no_think:
            payload["enable_thinking"] = False

        last_err: Exception | None = None
        valid: list[tuple[int, int, str]] | None = None
        async with semaphore:
            for attempt in range(2):
                try:
                    response = await _post_completion(client, url, headers, payload)
                    if response.status_code >= 400:
                        detail = response.text[:200]
                        if api_config.api_key:
                            detail = detail.replace(api_config.api_key, "***")
                        raise RuntimeError(f"HTTP {response.status_code}: {detail}")
                    data = response.json()
                    raw_content = str(
                        data.get("choices", [{}])[0]
                        .get("message", {})
                        .get("content", "")
                    )
                    parsed = _parse_alignment_spans(raw_content, line_map)
                    candidate = [
                        (s, e, zh)
                        for s, e, zh in parsed
                        if min_idx <= s <= e <= max_idx
                    ]
                    # If a clearly prose chunk came back empty on attempt 0, retry once
                    lowercase_prose_count = sum(
                        1 for t in chunk if len(t.text) >= 3 and t.text.islower()
                    )
                    if not candidate and lowercase_prose_count >= 10 and attempt == 0:
                        await asyncio.sleep(0.4)
                        continue
                    valid = candidate
                    break
                except Exception as exc:
                    last_err = exc
                    if attempt == 0:
                        await asyncio.sleep(0.5)
                        continue

            if valid is None:
                raise RuntimeError(
                    _sanitize_error(
                        last_err or RuntimeError("alignment failed"),
                        api_config.api_key,
                    )
                )

            covered_idx_set = {i for s, e, _ in valid for i in range(s, e + 1)}
            missing_lines: list[str] = []
            for label, line_toks in line_map.items():
                lowercase_prose = sum(
                    1 for t in line_toks if len(t.text) >= 2 and t.text.islower()
                )
                if lowercase_prose < 2 or min(t.y0 for t in line_toks) < 0.065:
                    continue
                covered_count = sum(1 for t in line_toks if t.idx in covered_idx_set)
                is_omitted = covered_count == 0
                is_truncated = (
                    lowercase_prose >= 6
                    and (covered_count / len(line_toks)) < 0.35
                    and line_toks[-1].idx not in covered_idx_set
                )
                if is_omitted or is_truncated:
                    missing_lines.append(label)

            if missing_lines:
                missing_toks = [t for lbl in missing_lines for t in line_map[lbl]]
                followup_formatted, followup_line_map = _format_tokens_for_alignment(
                    missing_toks
                )
                followup_payload: dict[str, Any] = {
                    "model": api_config.model,
                    "temperature": 0.1,
                    "messages": [
                        {"role": "system", "content": f"{system_base}{glossary_section}"},
                        {
                            "role": "user",
                            "content": f"Paper title: {paper_title}\n\n{followup_formatted}",
                        },
                    ],
                }
                if use_no_think:
                    followup_payload["enable_thinking"] = False
                try:
                    followup_resp = await _post_completion(
                        client, url, headers, followup_payload
                    )
                    if followup_resp.status_code >= 400:
                        detail = followup_resp.text[:200]
                        if api_config.api_key:
                            detail = detail.replace(api_config.api_key, "***")
                        raise RuntimeError(
                            f"HTTP {followup_resp.status_code}: {detail}"
                        )
                    followup_data = followup_resp.json()
                    followup_raw = str(
                        followup_data.get("choices", [{}])[0]
                        .get("message", {})
                        .get("content", "")
                    )
                    followup_parsed = _parse_alignment_spans(
                        followup_raw, followup_line_map
                    )
                    for s, e, zh in followup_parsed:
                        if not (min_idx <= s <= e <= max_idx):
                            continue
                        if any(i in covered_idx_set for i in range(s, e + 1)):
                            continue
                        valid.append((s, e, zh))
                        covered_idx_set.update(range(s, e + 1))
                except Exception as exc:
                    logger.warning(
                        "Follow-up alignment failed for %d missing lines: %s",
                        len(missing_lines),
                        _sanitize_error(exc, api_config.api_key),
                    )

            return valid

    async with httpx.AsyncClient(timeout=timeout_s) as client:
        chunk_results = await asyncio.gather(*(run_chunk(client, chunk) for chunk in chunks))

    merged: list[tuple[int, int, str]] = []
    for spans in chunk_results:
        merged.extend(spans)
    merged.sort(key=lambda item: (item[0], -(item[1] - item[0])))
    return merged


_BULLET_PREFIX_RE = re.compile(r"^\s*(?:[-*•]+|\d+[.)、])\s+")


def _strip_markdown_fences(raw_text: str) -> str:
    cleaned = raw_text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```[a-zA-Z0-9_-]*\s*", "", cleaned)
        cleaned = re.sub(r"\s*```$", "", cleaned).strip()
    return cleaned


def _extract_markdown_bullets(text: str) -> list[str]:
    bullets: list[str] = []
    for raw_line in text.splitlines():
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if _BULLET_PREFIX_RE.match(stripped):
            item = _BULLET_PREFIX_RE.sub("", stripped).strip()
            if item:
                bullets.append(item)
    return bullets


async def summarize_note_via_api(
    paper_title: str,
    scope: Literal["paper", "excerpt"],
    text: str,
    translated_text: str | None,
    page_num: int | None,
    api_config: ApiConfig,
    *,
    timeout_s: float = 45.0,
) -> tuple[str, list[str]]:
    """Generate crisp Chinese reading-note takeaways for either an excerpt or an entire paper."""
    url = _normalize_completions_url(api_config.base_url)
    headers = {
        "Authorization": f"Bearer {api_config.api_key}",
        "Content-Type": "application/json",
    }

    if scope == "excerpt":
        system_prompt = (
            "You are a concise academic reading assistant across any scientific or engineering field. "
            "Distill the given paper excerpt into 1-3 ultra-crisp Simplified Chinese takeaway bullet "
            "points (`- ...`), each at most 60 Chinese characters, capturing the core claim, method, "
            "formula meaning, or quantitative result with zero fluff. "
            "Output ONLY the Markdown bullet lines (`- ...`), no heading, no preamble, no code fences."
        )
        parts = [f"Paper title: {paper_title}"]
        if page_num is not None:
            parts.append(f"Page: P.{page_num}")
        parts.append(f"Excerpt:\n{text.strip()}")
        if translated_text and translated_text.strip():
            parts.append(f"Chinese reference:\n{translated_text.strip()}")
        user_prompt = "\n\n".join(parts)
    else:
        system_prompt = (
            "You are a concise academic reading assistant across any scientific or engineering field. "
            "Given the paper title and extracted sentences, write a structured Simplified Chinese "
            "reading note in clean Markdown containing EXACTLY these four level-2 headings:\n"
            "## 核心创新点\n"
            "## 研究方法与关键参数\n"
            "## 主要实验结论\n"
            "## 局限与待验证疑问\n"
            "Under each heading, write 2-3 crisp Simplified Chinese bullet points (`- ...`), faithfully "
            "grounded strictly in the provided text (never fabricate metrics or claims). "
            "Output ONLY clean Markdown with no code fences or extra preamble."
        )
        user_prompt = f"Paper title: {paper_title}\n\nPaper excerpts:\n{text.strip()}"

    payload: dict[str, Any] = {
        "model": api_config.model,
        "temperature": 0.2,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
    }
    if _is_dashscope_qwen3(url, api_config.model):
        payload["enable_thinking"] = False

    try:
        async with httpx.AsyncClient(timeout=timeout_s) as client:
            response = await _post_completion(client, url, headers, payload)
            if response.status_code >= 400:
                detail = response.text[:200]
                if api_config.api_key:
                    detail = detail.replace(api_config.api_key, "***")
                raise RuntimeError(f"HTTP {response.status_code}: {detail}")
            data = response.json()
            raw_content = str(
                data.get("choices", [{}])[0]
                .get("message", {})
                .get("content", "")
            )
    except Exception as exc:
        raise RuntimeError(_sanitize_error(exc, api_config.api_key)) from exc

    cleaned = _strip_markdown_fences(raw_content)
    if not cleaned:
        raise ValueError("LLM returned an empty note summary.")

    bullets = _extract_markdown_bullets(cleaned)
    if scope == "excerpt":
        if not bullets:
            bullets = [line.strip() for line in cleaned.splitlines() if line.strip()]
        bullets = bullets[:3]
        markdown = "\n".join(f"- {b}" for b in bullets)
        return markdown, bullets

    if not bullets:
        bullets = [
            line.strip()
            for line in cleaned.splitlines()
            if line.strip() and not line.strip().startswith("#")
        ]
    return cleaned, bullets
