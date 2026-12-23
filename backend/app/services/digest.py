"""30-Second Structured Paper Digest Card builder (0-Token local + optional AI refinement)."""

from __future__ import annotations

import json
import re
import unicodedata
from datetime import datetime, timezone

from app.parser.noise import _is_clear_metadata_block, classify_paper_noise
from app.research_models import (
    DigestBullet,
    DigestSection,
    DigestSectionKey,
    PaperDigestResponse,
)
from app.schemas import ApiConfig, BlockItem, PageSize, PaperSummary, SentenceItem
from app.services.reading_assistant import ResearchModelError, complete

DIGEST_SECTIONS_META: tuple[tuple[DigestSectionKey, str], ...] = (
    ("problem", "痛点与背景"),
    ("method", "核心方法"),
    ("innovation", "主要创新"),
    ("metrics", "关键指标与结果"),
    ("limitations", "局限与展望"),
)

_MAX_BULLETS_PER_SECTION = 3
_MAX_BULLET_TEXT_LEN = 180
_MAX_QUOTE_LEN = 140
_MAX_ONELINER_LEN = 200
_MAX_AI_CANDIDATES = 45

_REFERENCES_HEADING_RE = re.compile(
    r"^(?:(?:\d+\.?|[IVXLCDM]+\.)\s+)?(?:references|bibliography|参\s*考\s*文\s*献)\s*[:：]?$",
    re.IGNORECASE,
)
_CAPTION_PREFIX_RE = re.compile(
    r"^(?:fig(?:ure)?s?\.?|tab(?:le)?s?\.?|图|表)\s*[SsEe]?\d",
    re.IGNORECASE,
)
_BOILERPLATE_PREFIX_RE = re.compile(
    r"^(?:funding|acknowledg(?:e)?ments?|disclosures?|data\s+availability|"
    r"author\s+contributions?|competing\s+interests?|conflict\s+of\s+interest|"
    r"correspondence|keywords?|ocis\s+codes?|supplemental\s+document|"
    r"关键词|基金项目|致谢|作者简介)\b",
    re.IGNORECASE,
)
_AFFILIATION_RE = re.compile(
    r"(?:\b(?:department\s+of|school\s+of|college\s+of|university\s+of|institute\s+of|"
    r"key\s+laboratory|national\s+laboratory|corresponding\s+author)\b|"
    r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})",
    re.IGNORECASE,
)
_BIB_ENTRY_RE = re.compile(
    r"^(?:\[\d{1,3}\]|\d{1,3}\.\s+[A-Z]\.\s|doi\s*:|https?://|vol\.\s*\d)",
    re.IGNORECASE,
)
_SECTION_HEADING_ONLY_RE = re.compile(
    r"^(?:(?:\d+(?:\.\d+){0,3}\.?|[IVXLCDM]+\.)\s+[A-Z\u4e00-\u9fff][^.。!?！？;；]{1,65}|"
    r"(?:abstract|introduction|background|related\s+work|methods?|methodology|theory|"
    r"experiments?|results?|results\s+and\s+discussion|discussion|conclusions?|summary|"
    r"摘要|引言|方法|实验|结果|讨论|结论)\s*[:：]?)$",
    re.IGNORECASE,
)

# Section rhetorical cue patterns
_PROBLEM_RE = re.compile(
    r"\b(?:however|challeng(?:e|es|ing)|limitation\w*|suffer\w*|conventional|"
    r"traditional|existing|struggl(?:e|es|ing)|difficult(?:y|ies)?|cannot|"
    r"inevitably|drawback\w*|bottleneck\w*|sever(?:e|ely)|degrad\w*|"
    r"ambiguit(?:y|ies)|sensitive\s+to|lack\s+of)\b|"
    r"瓶颈|局限|难以|痛点|挑战|传统|现有|无法|制约|不足|面临",
    re.IGNORECASE,
)
_PROBLEM_STRONG_RE = re.compile(
    r"\b(?:however|challeng(?:e|es|ing)|suffer\w*|conventional|traditional|"
    r"struggl(?:e|es|ing)|inevitably|drawback\w*|bottleneck\w*)\b|"
    r"瓶颈|痛点|传统|现有|难以|制约",
    re.IGNORECASE,
)

_METHOD_RE = re.compile(
    r"\b(?:propos(?:e|ed|es|ing)|present(?:s|ed|ing)?|employ(?:s|ed|ing)?|"
    r"introduc(?:e|ed|es|ing)|framework|design(?:s|ed|ing)?|architecture|"
    r"system|method(?:ology|s)?|algorithm\w*|pipeline|strategy|approach|"
    r"technique|formulat(?:e|ed|es)|integrat(?:e|ed|es)|based\s+on)\b|"
    r"提出|采用|方法|框架|架构|设计|算法|系统|模型|构建|基于",
    re.IGNORECASE,
)
_METHOD_DIRECT_RE = re.compile(
    r"\b(?:we\s+(?:propose|present|employ|introduce|design|develop|construct)|"
    r"this\s+(?:paper|work|study)\s+(?:proposes|presents|introduces)|"
    r"the\s+proposed\s+(?:method|framework|system|architecture|algorithm|model))\b|"
    r"本文(?:提出|采用|设计|构建)|我们(?:提出|采用|设计)",
    re.IGNORECASE,
)

_INNOVATION_RE = re.compile(
    r"\b(?:novel\w*|first(?:\s+time)?|unlike|imperceptible|synergistic\w*|"
    r"outperform\w*|advantage\w*|enabl(?:e|es|ed|ing)|without|unique\w*|"
    r"breakthrough|contribution\w*|superior|simultaneously|eliminat(?:e|es|ed)|"
    r"avoid(?:s|ing)?|free\s+of|distinct\s+from|in\s+contrast\s+to)\b|"
    r"创新|首次|优势|突破|不同于|无需|同时实现|贡献|显著优于",
    re.IGNORECASE,
)
_INNOVATION_STRONG_RE = re.compile(
    r"\b(?:novel\w*|first\s+time|unlike|imperceptible|synergistic\w*|"
    r"outperform\w*|advantage\w*|breakthrough|contribution\w*|without)\b|"
    r"创新|首次|优势|突破|不同于|无需|显著优于",
    re.IGNORECASE,
)

_METRICS_CUE_RE = re.compile(
    r"\b(?:RMSE|PSNR|MAE|SSIM|SNR|IoU|mAP|F1|AUC|MSE|error\w*|accurac(?:y|ies)|"
    r"experiment(?:s|al)?|achiev(?:e|es|ed|ing)|improv(?:e|es|ed|ing|ement)|"
    r"reduc(?:e|es|ed|ing|tion)|increas(?:e|es|ed|ing)|outperform\w*|"
    r"measur(?:e|ed|ement)|efficienc(?:y|ies)|precision|resolution|speed|"
    r"gain|rate|demonstrat(?:e|es|ed)|validat(?:e|es|ed))\b|"
    r"精度|误差|实验|达到|提升|提高|降低|效率|准确率|结果|信噪比|均方根",
    re.IGNORECASE,
)
_METRICS_STRONG_VALUE_RE = re.compile(
    r"(?:\d+(?:\.\d+)?\s*(?:[%％×]|mm\b|μm\b|µm\b|um\b|nm\b|cm\b|dB\b|"
    r"ms\b|μs\b|ns\b|fps\b|[kMGT]?Hz\b|°|deg\b|rad\b|mW\b|px\b|倍)|"
    r"\b(?:RMSE|PSNR|MAE|SSIM|SNR|IoU|mAP|F1|AUC|MSE)\b[^.;]{0,30}\d+(?:\.\d+)?|"
    r"\d+(?:\.\d+)?[^.;]{0,30}\b(?:RMSE|PSNR|MAE|SSIM|SNR|IoU|mAP|F1|AUC|MSE)\b)",
    re.IGNORECASE,
)
_METRICS_DIGIT_RE = re.compile(
    r"(?:\b\d+\.\d+\b|\b\d+\s*(?:times|orders|points|frames|samples|levels|fold)\b)",
    re.IGNORECASE,
)
_MASK_NON_METRIC_NUMS_RE = re.compile(
    r"(?:\[\s*\d+(?:\s*[-–—,]\s*\d+)*\s*\]|"
    r"\b(?:figs?|figures?|tabs?|tables?|eqs?|equations?|secs?|sections?|refs?)\.?\s*\d+(?:\.\d+)?[a-z]?|"
    r"\b(?:19|20)\d{2}\b)",
    re.IGNORECASE,
)

_LIMITATIONS_RE = re.compile(
    r"\b(?:limitation\w*|limited\s+(?:by|to)|future(?:\s+(?:work|research|study|direction|investigation))?|"
    r"remain(?:s|ing)?|assumption\w*|constraint\w*|trade-?off\w*|"
    r"further\s+(?:work|study|research|improv\w*|explor\w*|investigat\w*|develop\w*|refin\w*|optimi[sz]\w*)|"
    r"conclusion\w*|drawback\w*|restrict(?:ed|s|ion)?|open\s+problem|"
    r"will\s+(?:focus|explore|investigate)|nonetheless|still\s+(?:need|require|face|suffer))\b|"
    r"局限|未来|展望|不足|受限|假设|约束|权衡|进一步(?:研究|改进|提高|探索|优化|提升|完善)|仍需|有待|结论|后续",
    re.IGNORECASE,
)
_LIMITATIONS_EXPLICIT_RE = re.compile(
    r"\b(?:limitation\w*|limited\s+(?:by|to)|future\s+(?:work|research|study|direction)|"
    r"trade-?off\w*|assumption\w*|constraint\w*|further\s+(?:work|study|research|improv\w*|optimi[sz]\w*)|"
    r"will\s+(?:focus|explore|investigate))\b|"
    r"局限|未来|展望|有待|仍需|权衡|进一步(?:研究|改进|提高|探索|优化|提升)",
    re.IGNORECASE,
)
_OVERCOME_LIMIT_RE = re.compile(
    r"(?:\b(?:overcom(?:e|es|ing)|eliminat(?:e|es|ing)|address(?:es|ing)?|solv(?:e|es|ing)|mitigat(?:e|es|ing))\b.{0,60}"
    r"\b(?:limitation\w*|drawback\w*|shortcoming\w*|bottleneck\w*|constraint\w*|restriction\w*)\b|"
    r"(?:克服|解决|消除|突破).{0,35}(?:局限|限制|不足|瓶颈|缺点|约束))",
    re.IGNORECASE,
)
_PRIOR_WORK_LIMIT_RE = re.compile(
    r"\b(?:conventional|traditional|previous|prior\s+work|existing\s+methods?|overcom(?:e|es|ing))\b|"
    r"传统|克服|以往|已有|现有方法",
    re.IGNORECASE,
)
_OWNERSHIP_RE = re.compile(
    r"\b(?:we|our|this\s+(?:paper|work|study|method|approach)|the\s+proposed)\b|"
    r"本文|本研究|本工作|本方法|我们",
    re.IGNORECASE,
)
_CITATION_CUE_RE = re.compile(r"\[\s*\d+(?:\s*[-–—,]\s*\d+)*\s*\]|\bet\s+al\.", re.IGNORECASE)
_SEQ_ID_CLEAN_RE = re.compile(r"^\s*[\[\(]?\s*(S\d+)\s*[\]\)]?\s*$", re.IGNORECASE)


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _clean(text: str | None) -> str:
    """Collapse whitespace without altering CJK full-width punctuation."""
    return re.sub(r"\s+", " ", text or "").strip()


def _clean_match(text: str | None) -> str:
    return re.sub(r"\s+", " ", unicodedata.normalize("NFKC", text or "")).strip()


def _trim_text(text: str, max_len: int) -> str:
    cleaned = _clean(text)
    if len(cleaned) <= max_len:
        return cleaned
    return cleaned[: max_len - 1].rstrip() + "…"


def _is_cjk_heavy(text: str) -> bool:
    cjk = sum(1 for ch in text if "\u4e00" <= ch <= "\u9fff")
    return cjk >= max(4, len(text) // 4)


def _filter_body_sentences(
    sentences: list[SentenceItem],
    page_count: int,
    *,
    blocks: list[BlockItem] | None = None,
    page_sizes: dict[str, PageSize] | None = None,
) -> list[SentenceItem]:
    """Keep clean body prose sentences, excluding references, headers/footers, and journal metadata."""
    if not sentences:
        return []

    noise_seq_ids: set[str] = set()
    if blocks:
        noise = classify_paper_noise(blocks, sentences, page_sizes or {})
        noise_seq_ids = noise.all_noise_seq_ids

    safe_pages = max(1, page_count, max(s.page_num for s in sentences))
    min_ref_page = safe_pages * 0.5
    kept: list[SentenceItem] = []
    non_ref_fallback: list[SentenceItem] = []

    for sent in sentences:
        src = _clean(sent.source_text)
        if not src:
            continue
        if (
            safe_pages >= 2
            and sent.page_num >= min_ref_page
            and len(src) < 65
            and _REFERENCES_HEADING_RE.fullmatch(src)
        ):
            break
        if sent.seq_id in noise_seq_ids:
            continue
        if _BIB_ENTRY_RE.match(src) or _is_clear_metadata_block(src, is_edge=False):
            continue
        non_ref_fallback.append(sent)
        min_len = 10 if _is_cjk_heavy(src) else 18
        if len(src) < min_len:
            continue
        if _BOILERPLATE_PREFIX_RE.match(src) or _AFFILIATION_RE.search(src):
            continue
        if _SECTION_HEADING_ONLY_RE.fullmatch(src):
            continue
        kept.append(sent)

    return kept if kept else non_ref_fallback


def _score_sentence_for_section(
    key: DigestSectionKey,
    sent: SentenceItem,
    *,
    idx: int,
    total: int,
    page_count: int,
) -> float:
    src = _clean_match(sent.source_text)
    zh = _clean_match(sent.translated_text or "")
    combined = f"{src} {zh}".strip()
    if not combined:
        return 0.0

    rel_pos = idx / max(1, total - 1) if total > 1 else 0.0
    is_early = sent.page_num <= 2 or rel_pos <= 0.30
    is_late = sent.page_num >= max(2, int(page_count * 0.65)) or rel_pos >= 0.68
    has_ownership = bool(_OWNERSHIP_RE.search(combined))
    has_citation = bool(_CITATION_CUE_RE.search(combined))
    is_caption = bool(_CAPTION_PREFIX_RE.match(src))
    score = 0.0

    if key == "problem":
        hits = _PROBLEM_RE.findall(combined)
        if not hits:
            return 0.0
        score = min(len(hits), 4) * 2.0
        if _PROBLEM_STRONG_RE.search(combined):
            score += 2.0
        if sent.page_num == 1:
            score += 4.0
        elif is_early:
            score += 2.5
        if is_late and (has_ownership or re.search(r"\b(?:future|conclusion)\b|未来|结论", combined, re.I)):
            score -= 6.0
        if _METHOD_DIRECT_RE.search(combined) and not _PROBLEM_STRONG_RE.search(combined):
            score -= 2.5
        if has_citation and not _PROBLEM_STRONG_RE.search(combined):
            score -= 1.0

    elif key == "method":
        hits = _METHOD_RE.findall(combined)
        if not hits:
            return 0.0
        score = min(len(hits), 4) * 1.8
        if has_ownership:
            score += 3.5
        if _METHOD_DIRECT_RE.search(combined):
            score += 3.5
        if sent.page_num <= max(2, int(page_count * 0.6)):
            score += 2.0
        if has_citation:
            score -= 3.0

    elif key == "innovation":
        hits = _INNOVATION_RE.findall(combined)
        if not hits:
            return 0.0
        score = min(len(hits), 4) * 2.0
        if _INNOVATION_STRONG_RE.search(combined):
            score += 2.5
        if has_ownership:
            score += 2.5
        if is_early:
            score += 2.0
        if has_citation:
            score -= 2.5

    elif key == "metrics":
        metric_text = _MASK_NON_METRIC_NUMS_RE.sub(" ", combined)
        strong_val = _METRICS_STRONG_VALUE_RE.findall(metric_text)
        cues = _METRICS_CUE_RE.findall(combined)
        has_generic_digit = bool(_METRICS_DIGIT_RE.search(metric_text))
        if not strong_val and not (cues and has_generic_digit):
            return 0.0
        score = min(len(cues), 4) * 1.8
        if strong_val:
            score += 4.5 + min(len(strong_val), 3) * 1.2
        elif has_generic_digit:
            score += 2.0
        if has_ownership:
            score += 1.5
        if has_citation:
            score -= 2.5

    elif key == "limitations":
        hits = _LIMITATIONS_RE.findall(combined)
        if not hits:
            return 0.0
        if _OVERCOME_LIMIT_RE.search(combined) and not re.search(
            r"\b(?:future|remain\w*|still\s+(?:need|require)|trade-?off|further\s+(?:work|improv\w*))\b|未来|展望|仍需|有待|进一步(?:改进|提高|研究)",
            combined,
            re.I,
        ):
            return 0.0
        explicit = bool(_LIMITATIONS_EXPLICIT_RE.search(combined))
        if _PRIOR_WORK_LIMIT_RE.search(combined) and not (explicit or has_ownership):
            return 0.0
        if _PRIOR_WORK_LIMIT_RE.search(combined) and not is_late:
            return 0.0
        if page_count >= 4 and sent.page_num <= 2 and not has_ownership and not re.search(
            r"\bfuture\b|未来|展望|仍需|有待", combined, re.I
        ):
            return 0.0
        score = min(len(hits), 4) * 1.8
        if explicit:
            score += 4.0
        if has_ownership:
            score += 2.5
        if is_late:
            score += 4.5
        elif sent.page_num == 1 and not explicit:
            score -= 3.5
        if has_citation:
            score -= 2.5

    if is_caption:
        score -= 3.0
    if 45 <= len(src) <= 320:
        score += 1.0
    elif len(src) > 520:
        score -= 1.5
    return max(0.0, score)


def _sentence_to_bullet(sent: SentenceItem) -> DigestBullet:
    preferred = _clean(sent.translated_text or "") or _clean(sent.source_text)
    return DigestBullet(
        text=_trim_text(preferred, _MAX_BULLET_TEXT_LEN),
        page_num=sent.page_num,
        seq_id=sent.seq_id,
        block_id=sent.block_id,
        quote=_trim_text(sent.source_text, _MAX_QUOTE_LEN),
    )


def _pick_one_liner(
    paper: PaperSummary,
    body_sentences: list[SentenceItem],
    scored_by_section: dict[DigestSectionKey, list[tuple[float, int, SentenceItem]]],
) -> str:
    """Build a crisp 1-sentence TL;DR from the strongest proposal/innovation or opening body sentence."""
    best_sent: SentenceItem | None = None
    best_score = -1.0

    for key in ("method", "innovation"):
        for base_score, idx, sent in scored_by_section.get(key, [])[:6]:
            src = _clean(sent.source_text)
            combined = f"{src} {_clean(sent.translated_text or '')}"
            bonus = 0.0
            if sent.page_num == 1:
                bonus += 4.0
            elif sent.page_num == 2:
                bonus += 1.5
            if _METHOD_DIRECT_RE.search(combined):
                bonus += 4.0
            if _INNOVATION_STRONG_RE.search(combined):
                bonus += 2.0
            if idx <= 6:
                bonus += 1.5
            total = base_score + bonus
            if total > best_score:
                best_score = total
                best_sent = sent

    if best_sent is None and body_sentences:
        best_sent = body_sentences[0]

    if best_sent is not None:
        preferred = _clean(best_sent.translated_text or "") or _clean(best_sent.source_text)
        if preferred:
            return _trim_text(preferred, _MAX_ONELINER_LEN)
    return _trim_text(paper.title, _MAX_ONELINER_LEN)


def _build_local_digest_with_scores(
    paper: PaperSummary,
    body_sentences: list[SentenceItem],
    stats: dict[str, int],
) -> tuple[PaperDigestResponse, dict[DigestSectionKey, list[tuple[float, int, SentenceItem]]]]:
    page_count = max(1, paper.page_count, max((s.page_num for s in body_sentences), default=1))
    total = len(body_sentences)

    scored: dict[DigestSectionKey, list[tuple[float, int, SentenceItem]]] = {
        key: [] for key, _ in DIGEST_SECTIONS_META
    }
    for idx, sent in enumerate(body_sentences):
        for key, _ in DIGEST_SECTIONS_META:
            sc = _score_sentence_for_section(
                key, sent, idx=idx, total=total, page_count=page_count
            )
            if sc > 0.0:
                scored[key].append((sc, idx, sent))

    for key in scored:
        scored[key].sort(key=lambda item: (-item[0], item[1]))

    chosen: dict[DigestSectionKey, list[SentenceItem]] = {
        key: [] for key, _ in DIGEST_SECTIONS_META
    }
    used_seq_ids: set[str] = set()
    allow_reuse_for_tiny = total <= 5

    # Round-robin fill (scarcest section first per round) so every section gets distinct high-signal bullets.
    for _slot in range(_MAX_BULLETS_PER_SECTION):
        remaining_order = sorted(
            (key for key, _ in DIGEST_SECTIONS_META if len(chosen[key]) < _MAX_BULLETS_PER_SECTION),
            key=lambda k: sum(1 for _, _, s in scored[k] if s.seq_id not in used_seq_ids),
        )
        for key in remaining_order:
            picked = next(
                (s for _, _, s in scored[key] if s.seq_id not in used_seq_ids),
                None,
            )
            if picked is None and allow_reuse_for_tiny and not chosen[key] and scored[key]:
                picked = scored[key][0][2]
            if picked is not None:
                chosen[key].append(picked)
                used_seq_ids.add(picked.seq_id)

    # Gentle local fallback for problem/method on sparse papers so overview is never blank if body exists.
    if body_sentences:
        if not chosen["method"]:
            fallback = next((s for s in body_sentences if s.seq_id not in used_seq_ids), body_sentences[0])
            chosen["method"].append(fallback)
            used_seq_ids.add(fallback.seq_id)
        if not chosen["problem"]:
            fallback = next(
                (s for s in body_sentences if s.page_num == 1 and s.seq_id not in used_seq_ids),
                None,
            )
            if fallback is not None:
                chosen["problem"].append(fallback)
                used_seq_ids.add(fallback.seq_id)

    sections = [
        DigestSection(
            key=key,
            title=title,
            bullets=[_sentence_to_bullet(s) for s in chosen[key]],
        )
        for key, title in DIGEST_SECTIONS_META
    ]
    one_liner = _pick_one_liner(paper, body_sentences, scored)
    digest = PaperDigestResponse(
        paper_id=paper.id,
        mode="local",
        model="",
        cached=False,
        one_liner=one_liner,
        sections=sections,
        stats=dict(stats),
        updated_at=_utc_now_iso(),
    )
    return digest, scored


def _select_ai_candidates(
    body_sentences: list[SentenceItem],
    scored: dict[DigestSectionKey, list[tuple[float, int, SentenceItem]]],
) -> list[SentenceItem]:
    """Select <= 45 compact candidate body sentences (abstract + top per-section + conclusion)."""
    if len(body_sentences) <= _MAX_AI_CANDIDATES:
        return list(body_sentences)

    order_index = {s.seq_id: idx for idx, s in enumerate(body_sentences)}
    selected: dict[str, SentenceItem] = {}

    def _add(sent: SentenceItem) -> None:
        if len(selected) < _MAX_AI_CANDIDATES and sent.seq_id not in selected:
            selected[sent.seq_id] = sent

    # Opening / abstract sentences
    for sent in body_sentences[:8]:
        _add(sent)
    # Top scored candidates per section
    for key, _ in DIGEST_SECTIONS_META:
        for _, _, sent in scored.get(key, [])[:6]:
            _add(sent)
    # Conclusion / tail sentences
    for sent in body_sentences[-6:]:
        _add(sent)

    return sorted(selected.values(), key=lambda s: order_index.get(s.seq_id, 10**9))


def _parse_json_object(raw: str) -> dict[str, object]:
    text = raw.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.IGNORECASE | re.DOTALL).strip()
    start = text.find("{")
    end = text.rfind("}")
    if start < 0 or end <= start:
        raise ValueError("Missing JSON object boundaries")
    parsed = json.loads(text[start : end + 1])
    if not isinstance(parsed, dict):
        raise ValueError("Parsed JSON root is not an object")
    return parsed


def _normalize_seq_id(raw_seq: object) -> str | None:
    if not isinstance(raw_seq, str):
        return None
    m = _SEQ_ID_CLEAN_RE.match(raw_seq)
    if not m:
        return None
    return m.group(1).upper()


async def build_paper_digest(
    paper: PaperSummary,
    sentences: list[SentenceItem],
    *,
    stats: dict[str, int],
    model: ApiConfig | None = None,
    blocks: list[BlockItem] | None = None,
    page_sizes: dict[str, PageSize] | None = None,
) -> PaperDigestResponse:
    """Build a 30-second structured paper digest (local 0-token, or opt-in AI refinement)."""
    body_sentences = _filter_body_sentences(
        sentences,
        paper.page_count,
        blocks=blocks,
        page_sizes=page_sizes,
    )
    local_digest, scored = _build_local_digest_with_scores(paper, body_sentences, stats)
    if model is None:
        return local_digest

    candidates = _select_ai_candidates(body_sentences, scored)
    if not candidates:
        return local_digest.model_copy(update={"mode": "ai", "model": model.model})

    candidate_lines = [
        f"[{s.seq_id} | P.{s.page_num}] {_trim_text(s.source_text, 260)}"
        for s in candidates
    ]
    user_prompt = (
        f"论文标题：{paper.title}\n"
        f"候选正文句段（仅可引用下列编号）：\n"
        + "\n".join(candidate_lines)
    )
    system_prompt = (
        "你是学术论文 30 秒结构化速览助手。仅依据提供的候选正文句段，输出严格 JSON 对象，不要输出任何额外说明或 Markdown 代码块。\n"
        'JSON 格式：{"one_liner": "一句话中文概括核心方法与价值（<=80字）", "sections": {'
        '"problem": [{"text": "精炼中文要点", "seq_id": "S001"}], '
        '"method": [...], "innovation": [...], "metrics": [...], "limitations": [...]}}。\n'
        "要求：\n"
        "1. 每个栏目 2-3 条中文要点，忠实原文，严禁编造指标、数字或原文没有的结论。\n"
        "2. 每条要点必须绑定一条最匹配的候选句编号 seq_id（如 S023），严禁编造编号或页码。"
    )

    raw_reply = await complete(model, system_prompt, user_prompt, max_tokens=1800)
    try:
        parsed = _parse_json_object(raw_reply)
    except (ValueError, TypeError, json.JSONDecodeError) as exc:
        raise ResearchModelError("模型未返回有效的结构化速览 JSON，请重试或改用本地模式。") from exc

    # Strict hallucination guard: only real body sentences can ground page_num/seq_id/block_id/quote.
    sent_by_seq: dict[str, SentenceItem] = {s.seq_id.upper(): s for s in body_sentences}
    local_by_key = {sec.key: sec for sec in local_digest.sections}
    raw_sections = parsed.get("sections")
    sections_dict = raw_sections if isinstance(raw_sections, dict) else {}

    ai_sections: list[DigestSection] = []
    for key, title in DIGEST_SECTIONS_META:
        raw_items = sections_dict.get(key)
        bullets: list[DigestBullet] = []
        if isinstance(raw_items, list):
            for entry in raw_items:
                if not isinstance(entry, dict):
                    continue
                raw_text = entry.get("text")
                if not isinstance(raw_text, str):
                    continue
                clean_text = _trim_text(raw_text, _MAX_BULLET_TEXT_LEN)
                if not clean_text:
                    continue
                norm_seq = _normalize_seq_id(entry.get("seq_id"))
                matched_sent = sent_by_seq.get(norm_seq) if norm_seq else None
                if matched_sent is not None:
                    bullets.append(
                        DigestBullet(
                            text=clean_text,
                            page_num=matched_sent.page_num,
                            seq_id=matched_sent.seq_id,
                            block_id=matched_sent.block_id,
                            quote=_trim_text(matched_sent.source_text, _MAX_QUOTE_LEN),
                        )
                    )
                else:
                    # Fabricated or missing seq_id -> strip anchor completely; never invent fake page_num!
                    bullets.append(
                        DigestBullet(
                            text=clean_text,
                            page_num=None,
                            seq_id=None,
                            block_id=None,
                            quote="",
                        )
                    )
                if len(bullets) >= _MAX_BULLETS_PER_SECTION:
                    break
        if not bullets:
            bullets = list(local_by_key[key].bullets)
        ai_sections.append(DigestSection(key=key, title=title, bullets=bullets))

    raw_one_liner = parsed.get("one_liner")
    one_liner = (
        _trim_text(raw_one_liner, _MAX_ONELINER_LEN)
        if isinstance(raw_one_liner, str) and raw_one_liner.strip()
        else local_digest.one_liner
    )

    return PaperDigestResponse(
        paper_id=paper.id,
        mode="ai",
        model=model.model,
        cached=False,
        one_liner=one_liner,
        sections=ai_sections,
        stats=dict(stats),
        updated_at=_utc_now_iso(),
    )
