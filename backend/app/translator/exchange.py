"""Universal external-AI zero-cost translation pack exporter, strict [S001] parser, and heuristic Chinese aligner."""

from __future__ import annotations

import bisect
import math
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from app.schemas import AlignmentMode, BlockItem, GlossaryTerm, PaperSummary, SentenceItem


PAPER_ID_MARKER_RE = re.compile(r"<!--\s*paper_id\s*:\s*([A-Za-z0-9_\-]+)\s*-->", re.IGNORECASE)
SEQ_LINE_RE = re.compile(
    r"^\s*(?:[-*]\s*)?(?:\*\*)?[\[\【]\s*(S\d{3,6})\s*[\]\】](?:\*\*)?\s*[:：\-]?\s*(.*)$",
    re.IGNORECASE,
)
CJK_RE = re.compile(r"[\u4e00-\u9fff]")

LOW_CONFIDENCE_THRESHOLD = 0.65
DEFAULT_ZH_PER_EN_WORD = 1.85

# Preprocessing regexes for un-indexed Chinese translations pasted from external LLMs.
_HTML_COMMENT_RE = re.compile(r"<!--.*?-->", re.DOTALL)
_CODE_FENCE_RE = re.compile(r"^\s*(?:```|~~~)")
_HR_LINE_RE = re.compile(r"^\s*(?:[-*_=]\s*){3,}$")
_MD_HEADING_RE = re.compile(r"^\s*#{1,6}\s+(.*)$")
_META_SKIP_SECTION_RE = re.compile(
    r"^(?:翻译指令|翻译要求|专业术语表|术语表|术语对照表|glossary|instructions?)\b",
    re.IGNORECASE,
)
_BOILERPLATE_HEADING_RE = re.compile(
    r"^(?:PaperLens\s*待翻译.*|待翻译正文.*|中文译文|全文翻译|全文译文|译文正文|翻译结果|参考译文|译文)$",
    re.IGNORECASE,
)
_METADATA_LINE_RE = re.compile(
    r"^\s*[-*•]?\s*(?:论文标题|原始文件|句子总数|适用工具|使用模型|模型|来源|总字数|字数|日期|翻译时间|paper\s*title|filename)\s*[:：]",
    re.IGNORECASE,
)
_GLOSSARY_ARROW_RE = re.compile(
    r"^\s*[-*•]\s*[A-Za-z0-9\s\-/().,]+\s*(?:=>|->|→)\s*[\u4e00-\u9fff].*$"
)
_CHITCHAT_OPENING_RE = re.compile(
    r"^(?:"
    r"(?:好的|当然|明白|没问题|您好|你好)[，,。！!\s]*"
    r"(?:(?:以下|下面|这里|这)[是为]?(?:为您)?(?:提供|整理|生成)?的?.*?(?:中文)?(?:翻译|译文).{0,25}[:：。！!]?$)?"
    r"|(?:以下|下面|这里)[是为]?(?:为您)?(?:提供|整理|生成)?的?.*?(?:中文)?(?:翻译|译文).*?[:：。！!]?$"
    r"|(?:为您)?(?:中文)?(?:翻译|译文)如下[:：。！!]?$"
    r"|(?:Sure|Certainly|Here\s+is|Below\s+is)\b.*?(?:translation|Chinese).*?[:.]?$"
    r")$",
    re.IGNORECASE,
)
_CHITCHAT_CLOSING_RE = re.compile(
    r"^(?:"
    r".*?(?:希望这对[您你]有帮助|希望对[您你]有所帮助|如有需要|如果[您你]需要|如需进一步|随时告诉我|欢迎继续|祝[您你]阅读愉快|以上[即为]全文(?:中文)?翻译|翻译完成|如需修改|如有任何问题|请随时告知).*?"
    r"|(?:注|说明|备注|译注|翻译说明)\s*[:：].*"
    r"|(?:Hope\s+this\s+helps|Let\s+me\s+know|Feel\s+free\s+to).*"
    r")$",
    re.IGNORECASE,
)
_CANONICAL_ZH_SECTION_RE = re.compile(
    r"^(?:"
    r"(?:摘要|引言|绪论|背景|研究背景|方法|研究方法|理论|理论分析|设计原理|设计与方法|实验|实验设置|实验装置|仿真|数值仿真|结果|结果与讨论|实验结果|讨论|结论|总结|结论与展望|致谢|参考文献|附录)"
    r"|(?:\d+(?:\.\d+)*\.?\s*[\u4e00-\u9fffA-Za-z][^\n。！？；]{0,32})"
    r"|(?:[一二三四五六七八九十]+[、.．]\s*[\u4e00-\u9fffA-Za-z][^\n。！？；]{0,32})"
    r")$"
)

# Abbreviations & caption labels whose dots must NOT end a Chinese sentence.
_EN_ABBREV_RE = re.compile(
    r"(?<![A-Za-z])(?:Figs?|Figures?|Eqs?|Equations?|Refs?|Secs?|Sections?|Tabs?|Tables?|No|Vol|"
    r"Dr|Prof|Mr|Mrs|Ms|Inc|Ltd|Corp|Co|St|vs|etc|al|e\.g|i\.e|cf|approx|ca|resp|"
    r"Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.",
    re.IGNORECASE,
)
_CAPTION_LABEL_DOT_RE = re.compile(
    r"(?:(?:附?图|表格?|公式|方程|式|第?\s*节|章|(?<![A-Za-z])(?:Figs?\.?|Figures?|Tabs?\.?|Tables?|Eqs?\.?|Secs?\.?))\s*\d+[A-Za-z]?\s*)\."
)
_URL_EMAIL_RE = re.compile(
    r"(?:https?://\S+|www\.\S+|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|"
    r"(?<![A-Za-z0-9])[A-Za-z0-9-]+\.(?:com|org|edu|gov|net|io|info|cn|pdf)(?![A-Za-z0-9]))",
    re.IGNORECASE,
)
_DOTTED_ABBR_RE = re.compile(r"(?<![A-Za-z])(?:[A-Za-z]\.){2,}")
_INITIAL_RE = re.compile(r"(?<![A-Za-z])[A-Z]\.(?=\s*[A-Z][a-z])")
_LEAD_NUM_LIST_RE = re.compile(r"(?:^|\s)\d+(?:\.\d+)*\.(?=\s)")

# Anchor extraction regexes (shared canonical tokens across English and Chinese, CJK-boundary safe).
_ANCHOR_FIG_RE = re.compile(r"(?:(?<![A-Za-z])(?:Figs?\.?|Figures?)|附?图)\s*(\d+)", re.IGNORECASE)
_ANCHOR_TAB_RE = re.compile(r"(?:(?<![A-Za-z])(?:Tabs?\.?|Tables?)|表格?)\s*(\d+)", re.IGNORECASE)
_ANCHOR_EQ_RE = re.compile(
    r"(?:(?<![A-Za-z])(?:Eqs?\.?|Equations?)|公式|方程|(?:^|[\s，,（(、由据按见如])式)\s*[(（]?(\d+)[)）]?",
    re.IGNORECASE,
)
_ANCHOR_PCT_RE = re.compile(r"(\d+(?:\.\d+)?)\s*%")
_ANCHOR_NUM_UNIT_RE = re.compile(
    r"(?<![A-Za-z0-9.])(\d+(?:\.\d+)?)\s*(?:nm|um|μm|mm|cm|GHz|MHz|THz|kHz|Hz|eV|meV|ms|ns|ps|fs|dB|mW)(?![A-Za-z])",
    re.IGNORECASE,
)
_ANCHOR_NUM_RE = re.compile(r"(?<![A-Za-z0-9.])(\d+(?:\.\d+)?)(?![A-Za-z0-9.%])")
_ANCHOR_ACR_RE = re.compile(r"(?<![A-Za-z])([A-Z]{3,6})(?![A-Za-z])")
_ACR_STOPWORDS = frozenset(
    {"THE", "AND", "FOR", "NOT", "BUT", "ARE", "WAS", "HAS", "FIG", "TAB", "REF", "SEC", "PDF", "ALL"}
)
_EN_WORD_RE = re.compile(r"[A-Za-z0-9]+(?:['’\-][A-Za-z0-9]+)*")
_ZH_ALNUM_RE = re.compile(r"[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*")
_BRACKET_QUOTE_RE = re.compile(r'[()（）\[\]【】《》“”‘’「」『』"]')
_NON_DECIMAL_DOT = re.compile(r"(?<!\d)\.|\.(?!\d)")
_HARD_END = re.compile(r"[。！？!?]|……")


@dataclass
class TranslationAlignmentResult:
    """Structured result of indexed or heuristic translation alignment."""

    translations: dict[str, str]
    missing_seq_ids: list[str]
    warnings: list[str]
    alignment_mode: AlignmentMode
    confidences: dict[str, float]
    low_confidence_seq_ids: list[str]


@dataclass
class _CleanedParagraph:
    text: str
    is_heading_candidate: bool
    is_explicit_heading: bool


@dataclass
class _EnParagraph:
    block_id: str
    sentences: list[SentenceItem]
    word_weight: float
    strong_anchors: set[str]
    acronyms: set[str]


@dataclass
class _AlignedEntry:
    seq_id: str
    zh_text: str
    confidence: float
    low_confidence: bool


def slugify_title(text: str, max_len: int = 42) -> str:
    """Produce a safe filesystem slug from a paper title or filename."""
    cleaned = re.sub(r"[^A-Za-z0-9]+", "_", text).strip("_").lower()
    if not cleaned:
        return "paper"
    return cleaned[:max_len].rstrip("_") or "paper"


def extract_paper_id_marker(content: str) -> str | None:
    """Extract paper_id from an HTML comment marker <!-- paper_id: ... -->."""
    match = PAPER_ID_MARKER_RE.search(content)
    return match.group(1).strip() if match else None


def build_translation_pack_content(
    paper: PaperSummary,
    sentences: list[SentenceItem],
    glossary: list[GlossaryTerm],
) -> str:
    """Build a universal Markdown translation pack for any external AI tool."""
    glossary_lines = "\n".join(f"- {term.en} => {term.zh}" for term in glossary)
    sentence_lines = "\n".join(f"[{s.seq_id}] {s.source_text}" for s in sentences)

    return (
        f"<!-- paper_id: {paper.id} -->\n"
        f"# PaperLens 待翻译学术论文包\n\n"
        f"- 论文标题：{paper.title}\n"
        f"- 原始文件：{paper.filename}\n"
        f"- 句子总数：{len(sentences)}\n"
        f"- 适用工具：任意外部 AI 工具（ChatGPT、DeepSeek、Claude、Kimi、WorkBuddy 等）\n\n"
        f"## 翻译指令（请严格遵守）\n"
        f"1. 你是资深学术论文翻译专家，请根据论文所属学科语境，将下方每条英文学术句子翻译为精准、流畅、符合中文科技论文规范的简体中文。\n"
        f"2. **严格保留文件首行的 `<!-- paper_id: {paper.id} -->` 标记**。\n"
        f"3. **严格逐行保留句首编号 `[S001]`、`[S002]`...**，每行仅输出 `[Sxxx] 对应中文译文`，不要合并、拆分、漏译或改写编号。\n"
        f"4. 公式符号、变量、缩写与数值单位保持学术规范；如上下文匹配，请优先遵循下方专业术语表。\n\n"
        f"## 专业术语表\n"
        f"{glossary_lines}\n\n"
        f"## 待翻译正文（请输出译文，保持 [Sxxx] 编号一一对应）\n"
        f"{sentence_lines}\n"
    )


def export_translation_pack(
    paper: PaperSummary,
    sentences: list[SentenceItem],
    glossary: list[GlossaryTerm],
    to_translate_dir: Path,
    translated_dir: Path,
) -> dict[str, object]:
    """Export a paper's sentence pack into workspace_exchange/to_translate/."""
    to_translate_dir.mkdir(parents=True, exist_ok=True)
    short_id = paper.id.replace("-", "")[:8]
    slug = slugify_title(paper.title or Path(paper.filename).stem)
    filename = f"{slug}_{short_id}.to_translate.md"
    target_path = (to_translate_dir / filename).resolve()

    content = build_translation_pack_content(paper, sentences, glossary)
    target_path.write_text(content, encoding="utf-8")

    expected_out_name = f"{slug}_{short_id}.translated.md"
    expected_out_path = (translated_dir / expected_out_name).resolve()

    ai_instruction = (
        f"请阅读以下待翻译论文包（本地文件路径：`{target_path}`），严格按照其中的专业术语表和格式要求，"
        f"将 `[S001]` 至 `[S{len(sentences):03d}]` 逐句翻译为精准流畅的学术简体中文。\n"
        f"要求：保留首行 `<!-- paper_id: {paper.id} -->` 及每行句首 `[Sxxx]` 编号，不要合并或漏译句子。\n"
        f"可使用任意外部 AI 工具（ChatGPT、DeepSeek、Claude、Kimi、WorkBuddy 等）完成翻译；"
        f"若工具支持本地文件写入，可直接保存至 `{expected_out_path}` 触发 PaperLens 自动导入，否则直接复制译文回贴或拖入 PaperLens 即可。"
    )

    return {
        "file_path": str(target_path),
        "filename": filename,
        "sentence_count": len(sentences),
        "content": content,
        "ai_instruction": ai_instruction,
        "workbuddy_instruction": ai_instruction,
        "expected_translated_path": str(expected_out_path),
    }


def parse_translation_content(
    content: str,
    expected_seq_ids: list[str],
) -> tuple[dict[str, str], list[str], list[str]]:
    """Parse [S001] translation lines and validate coverage against expected_seq_ids."""
    expected_set = set(expected_seq_ids)
    parsed: dict[str, str] = {}
    warnings: list[str] = []
    duplicate_ids: list[str] = []
    unknown_ids: list[str] = []

    current_seq: str | None = None
    current_lines: list[str] = []

    def commit_current() -> None:
        nonlocal current_seq, current_lines
        if current_seq is None:
            return
        text = re.sub(r"\s+", " ", " ".join(current_lines)).strip()
        if not text:
            current_seq = None
            current_lines = []
            return
        if current_seq not in expected_set:
            if current_seq not in unknown_ids:
                unknown_ids.append(current_seq)
        else:
            if current_seq in parsed:
                duplicate_ids.append(current_seq)
                # Prefer Chinese translation over duplicated English prompt line if pasted together
                prev_has_cjk = bool(CJK_RE.search(parsed[current_seq]))
                new_has_cjk = bool(CJK_RE.search(text))
                if new_has_cjk or not prev_has_cjk:
                    parsed[current_seq] = text
            else:
                parsed[current_seq] = text
        current_seq = None
        current_lines = []

    for raw_line in content.splitlines():
        line = raw_line.strip()
        if not line:
            commit_current()
            continue
        if line.startswith(("<!--", "#", "```", "---", "===")):
            commit_current()
            continue

        match = SEQ_LINE_RE.match(line)
        if match:
            commit_current()
            seq_id = match.group(1).upper()
            body = match.group(2).strip()
            current_seq = seq_id
            current_lines = [body] if body else []
        elif current_seq is not None:
            current_lines.append(line)

    commit_current()

    missing_seq_ids = [sid for sid in expected_seq_ids if sid not in parsed]

    if unknown_ids:
        warnings.append(
            f"忽略了 {len(unknown_ids)} 个不属于当前论文的句号：{', '.join(unknown_ids[:8])}"
        )
    if duplicate_ids:
        unique_dups = sorted(set(duplicate_ids))
        warnings.append(
            f"检测到 {len(unique_dups)} 个重复句号，已优先保留中文译文：{', '.join(unique_dups[:8])}"
        )
    if missing_seq_ids:
        warnings.append(
            f"尚有 {len(missing_seq_ids)} 句未包含译文（例如 {', '.join(missing_seq_ids[:5])}）。"
        )
    if not parsed:
        warnings.append("未解析到任何 `[S001]` 格式的译文行，请检查粘贴内容或文件格式。")

    return parsed, missing_seq_ids, warnings


# ----------------------------------------------------------------------
# Heuristic Un-Indexed Chinese Paragraph & Sentence Alignment Engine
# ----------------------------------------------------------------------
def _norm_number(raw: str) -> str:
    """Normalize numeric strings like '48.0' -> '48' and '001' -> '1' for anchor comparison."""
    cleaned = raw.strip()
    if not cleaned:
        return ""
    if "." in cleaned:
        int_part, frac_part = cleaned.split(".", 1)
        int_norm = int_part.lstrip("0") or "0"
        frac_norm = frac_part.rstrip("0")
        return f"{int_norm}.{frac_norm}" if frac_norm else int_norm
    return cleaned.lstrip("0") or "0"


def _extract_anchors(text: str) -> tuple[set[str], set[str]]:
    """Extract language-independent strong anchors (Fig/Table/Eq/percentages/numbers) and acronyms."""
    strong: set[str] = set()
    pct_nums: set[str] = set()

    lower = text.lower()
    if "图" in text or "fig" in lower:
        for m in _ANCHOR_FIG_RE.finditer(text):
            strong.add(f"fig:{int(m.group(1))}")
    if "表" in text or "tab" in lower:
        for m in _ANCHOR_TAB_RE.finditer(text):
            strong.add(f"tab:{int(m.group(1))}")
    if "式" in text or "方程" in text or "eq" in lower:
        for m in _ANCHOR_EQ_RE.finditer(text):
            strong.add(f"eq:{int(m.group(1))}")
    if "%" in text:
        for m in _ANCHOR_PCT_RE.finditer(text):
            norm = _norm_number(m.group(1))
            if norm:
                strong.add(f"pct:{norm}")
                pct_nums.add(norm)
    for m in _ANCHOR_NUM_UNIT_RE.finditer(text):
        norm = _norm_number(m.group(1))
        if norm:
            strong.add(f"num:{norm}")
    for m in _ANCHOR_NUM_RE.finditer(text):
        raw_num = m.group(1)
        norm = _norm_number(raw_num)
        if not norm or norm in pct_nums:
            continue
        if "." in raw_num or (norm.isdigit() and int(norm) >= 10):
            strong.add(f"num:{norm}")

    acronyms = {
        m.group(1)
        for m in _ANCHOR_ACR_RE.finditer(text)
        if m.group(1) not in _ACR_STOPWORDS
    }
    return strong, acronyms


def _en_word_weight(text: str) -> float:
    """Compute effective English word count (>= 1.0)."""
    words = _EN_WORD_RE.findall(text)
    return float(max(1, len(words)))


def _zh_effective_len(text: str) -> float:
    """Compute effective Chinese length (CJK chars + weighted alphanumeric tokens)."""
    cjk_count = len(CJK_RE.findall(text))
    alnum_count = len(_ZH_ALNUM_RE.findall(text))
    eff = cjk_count + 1.6 * alnum_count
    if eff <= 0.0 and text.strip():
        return 1.0
    return float(eff)


def _join_zh_fragments(parts: list[str]) -> str:
    """Join Chinese text segments smoothly without inserting extra spaces between CJK characters."""
    cleaned = [p.strip() for p in parts if p and p.strip()]
    if not cleaned:
        return ""
    out = cleaned[0]
    for nxt in cleaned[1:]:
        if out and nxt and re.match(r"[A-Za-z0-9,.;:)]", out[-1]) and re.match(r"[A-Za-z0-9(]", nxt[0]):
            out = f"{out} {nxt}"
        else:
            out = f"{out}{nxt}"
    return out


def _clean_inline_markdown(text: str) -> str:
    """Strip common inline Markdown wrappers while keeping academic punctuation intact."""
    cleaned = re.sub(r"^\s*>\s*", "", text).strip()
    cleaned = re.sub(r"\*\*([^\n*]+?)\*\*", r"\1", cleaned)
    cleaned = re.sub(r"[ \t]{2,}", " ", cleaned)
    return cleaned.strip()


def _is_chitchat_opening(text: str) -> bool:
    stripped = text.strip()
    if not stripped or len(stripped) > 85:
        return False
    return bool(_CHITCHAT_OPENING_RE.match(stripped))


def _is_chitchat_closing(text: str) -> bool:
    stripped = text.strip()
    if not stripped or len(stripped) > 120:
        return False
    return bool(_CHITCHAT_CLOSING_RE.match(stripped))


def _is_standalone_section_heading(text: str) -> bool:
    stripped = text.strip()
    if not stripped or len(stripped) > 36:
        return False
    if "。" in stripped or "！" in stripped or "？" in stripped or "；" in stripped:
        return False
    return bool(_CANONICAL_ZH_SECTION_RE.match(stripped))


def _preprocess_chinese_paragraphs(
    content: str,
    *,
    en_para_count: int,
    total_en_sentences: int,
) -> list[_CleanedParagraph]:
    """Clean raw pasted LLM/file output into structured Chinese paragraphs."""
    normalized = content.replace("\r\n", "\n").replace("\r", "\n")
    normalized = _HTML_COMMENT_RE.sub("", normalized)

    # First pass: classify lines into blank-separated raw groups, keeping headings isolated.
    raw_groups: list[tuple[list[str], bool, bool]] = []
    current_lines: list[str] = []
    in_meta_section = False

    def flush_current() -> None:
        nonlocal current_lines
        if current_lines:
            raw_groups.append((current_lines, False, False))
            current_lines = []

    for raw_line in normalized.splitlines():
        line = raw_line.strip()
        if not line:
            flush_current()
            continue
        if _CODE_FENCE_RE.match(line):
            continue
        if _HR_LINE_RE.match(line):
            flush_current()
            continue

        md_heading = _MD_HEADING_RE.match(line)
        if md_heading:
            in_meta_section = False
            flush_current()
            heading_text = _clean_inline_markdown(md_heading.group(1))
            if not heading_text:
                continue
            if _META_SKIP_SECTION_RE.match(heading_text):
                in_meta_section = True
                continue
            if _BOILERPLATE_HEADING_RE.match(heading_text):
                continue
            raw_groups.append(([heading_text], True, True))
            continue

        if in_meta_section:
            if (
                _GLOSSARY_ARROW_RE.match(line)
                or _METADATA_LINE_RE.match(line)
                or re.match(r"^\s*(?:[-*•]|\d+[.、)])\s+", line)
            ):
                continue
            in_meta_section = False

        if _METADATA_LINE_RE.match(line) or _GLOSSARY_ARROW_RE.match(line):
            flush_current()
            continue

        cleaned_line = _clean_inline_markdown(line)
        if not cleaned_line:
            continue

        if _BOILERPLATE_HEADING_RE.match(cleaned_line):
            flush_current()
            continue

        if _is_standalone_section_heading(cleaned_line):
            flush_current()
            raw_groups.append(([cleaned_line], True, False))
            continue

        current_lines.append(cleaned_line)

    flush_current()

    # Strip leading AI chit-chat lines and trailing AI chit-chat lines.
    while raw_groups:
        lines, is_hc, is_exp = raw_groups[0]
        while lines and _is_chitchat_opening(lines[0]):
            lines.pop(0)
        if not lines:
            raw_groups.pop(0)
            continue
        if len(lines) == 1 and _is_chitchat_opening(lines[0]):
            raw_groups.pop(0)
            continue
        raw_groups[0] = (lines, is_hc, is_exp)
        break

    while raw_groups:
        lines, is_hc, is_exp = raw_groups[-1]
        while lines and _is_chitchat_closing(lines[-1]):
            lines.pop()
        if not lines:
            raw_groups.pop()
            continue
        if len(lines) == 1 and _is_chitchat_closing(lines[0]):
            raw_groups.pop()
            continue
        raw_groups[-1] = (lines, is_hc, is_exp)
        break

    # Smart single-newline handling when the whole prose body has zero blank-line separations.
    body_groups = [g for g in raw_groups if not g[1]]
    if len(body_groups) == 1 and len(body_groups[0][0]) >= 2:
        body_lines = body_groups[0][0]
        punct_end_count = sum(
            1 for ln in body_lines if re.search(r"[。！？；.!?:：”」』）)]$", ln)
        )
        punct_ratio = punct_end_count / len(body_lines)
        near_en_paras = en_para_count >= 2 and abs(len(body_lines) - en_para_count) <= max(
            2, int(round(en_para_count * 0.35))
        )
        if (
            punct_ratio >= 0.80
            or (punct_ratio >= 0.50 and (len(body_lines) == en_para_count or len(body_lines) == total_en_sentences or near_en_paras))
        ):
            expanded: list[tuple[list[str], bool, bool]] = []
            for lines, is_hc, is_exp in raw_groups:
                if not is_hc and len(lines) >= 2:
                    for ln in lines:
                        expanded.append(([ln], False, False))
                else:
                    expanded.append((lines, is_hc, is_exp))
            raw_groups = expanded

    paragraphs: list[_CleanedParagraph] = []
    for lines, is_hc, is_exp in raw_groups:
        joined = _join_zh_fragments(lines)
        if not joined or not CJK_RE.search(joined):
            continue
        heading_candidate = is_hc or (
            is_exp and len(joined) <= 45 and "。" not in joined
        )
        paragraphs.append(
            _CleanedParagraph(
                text=joined,
                is_heading_candidate=heading_candidate,
                is_explicit_heading=is_exp,
            )
        )

    return paragraphs


def _find_protected_intervals(text: str) -> tuple[list[tuple[int, int]], list[tuple[int, int]]]:
    """Find matched bracket intervals (strictly protected) and matched quote intervals."""
    bracket_pairs = {"(": ")", "（": "）", "[": "]", "【": "】", "《": "》"}
    bracket_close_to_open = {v: k for k, v in bracket_pairs.items()}
    quote_pairs = {"“": "”", "‘": "’", "「": "」", "『": "』"}
    quote_close_to_open = {v: k for k, v in quote_pairs.items()}

    bracket_stacks: dict[str, list[int]] = {k: [] for k in bracket_pairs}
    quote_stacks: dict[str, list[int]] = {k: [] for k in quote_pairs}
    straight_quote_open: int | None = None

    strict_spans: list[tuple[int, int]] = []
    quote_spans: list[tuple[int, int]] = []

    for m in _BRACKET_QUOTE_RE.finditer(text):
        idx = m.start()
        ch = m.group(0)
        if ch in bracket_pairs:
            bracket_stacks[ch].append(idx)
        elif ch in bracket_close_to_open:
            opener = bracket_close_to_open[ch]
            if bracket_stacks[opener]:
                start = bracket_stacks[opener].pop()
                if idx - start <= 240:
                    strict_spans.append((start, idx))
        elif ch in quote_pairs:
            quote_stacks[ch].append(idx)
        elif ch in quote_close_to_open:
            opener = quote_close_to_open[ch]
            if quote_stacks[opener]:
                start = quote_stacks[opener].pop()
                if idx - start <= 180:
                    quote_spans.append((start, idx))
        elif ch == '"':
            if straight_quote_open is None:
                straight_quote_open = idx
            else:
                if idx - straight_quote_open <= 180:
                    quote_spans.append((straight_quote_open, idx))
                straight_quote_open = None

    # Protect decimals, abbreviations, caption labels, URLs, dotted abbreviations, initials, list prefixes.
    if "." in text and _NON_DECIMAL_DOT.search(text):
        for regex in (
            _URL_EMAIL_RE,
            _CAPTION_LABEL_DOT_RE,
            _EN_ABBREV_RE,
            _DOTTED_ABBR_RE,
            _INITIAL_RE,
            _LEAD_NUM_LIST_RE,
        ):
            for m in regex.finditer(text):
                strict_spans.append((m.start(), m.end() - 1))

        for m in re.finditer(r"\d\.\d", text):
            strict_spans.append((m.start(), m.end() - 1))

    return strict_spans, quote_spans


def split_chinese_sentences(text: str, *, split_semicolon: bool = True) -> list[str]:
    """Safely split Chinese academic text into sentences while protecting parens, quotes, decimals, and abbreviations."""
    cleaned = re.sub(r"[ \t]+", " ", text).strip()
    if not cleaned:
        return []
    # No boundary is possible when all periods are decimal points. A long
    # pasted run of comma-separated measurements otherwise incurs two full
    # abbreviation scans before the proportional splitter even starts.
    if not (_HARD_END.search(cleaned) or (split_semicolon and "；" in cleaned)
            or ("." in cleaned and _NON_DECIMAL_DOT.search(cleaned))):
        return [cleaned]

    strict_spans, quote_spans = _find_protected_intervals(cleaned)
    n = len(cleaned)
    strict_mask = bytearray(n)
    for s_idx, e_idx in strict_spans:
        lo = max(0, s_idx)
        hi = min(n - 1, e_idx)
        if lo <= hi:
            strict_mask[lo : hi + 1] = b"\x01" * (hi - lo + 1)

    quote_end_at: list[int] | None = None
    if quote_spans:
        quote_end_at = [-1] * n
        for s_idx, e_idx in quote_spans:
            for pos_q in range(max(0, s_idx + 1), min(n, e_idx)):
                if quote_end_at[pos_q] == -1 or e_idx < quote_end_at[pos_q]:
                    quote_end_at[pos_q] = e_idx

    def in_strict(pos: int) -> bool:
        return bool(strict_mask[pos])

    def enclosing_quote(pos: int) -> tuple[int, int] | None:
        if quote_end_at is None:
            return None
        q_end = quote_end_at[pos]
        return (pos, q_end) if q_end != -1 else None

    closing_trailers = set("”’」』）)]\"'")
    quote_continuation = set("，、；：的之等和与或中上下时为是在也却又并而")

    raw_sentences: list[str] = []
    start = 0
    idx = 0

    while idx < n:
        ch = cleaned[idx]

        # 1. Ellipsis terminator: …… or ...
        if (cleaned.startswith("……", idx) or cleaned.startswith("...", idx)) and not in_strict(idx):
            q_span = enclosing_quote(idx)
            step_len = 2 if cleaned.startswith("……", idx) else 3
            end = idx + step_len
            while end < n and cleaned[end] in "…。.!?！？":
                end += 1
            if q_span is not None:
                if end == q_span[1] and (end + 1 >= n or cleaned[end + 1] not in quote_continuation):
                    end += 1
                else:
                    idx = end
                    continue
            else:
                while end < n and cleaned[end] in closing_trailers:
                    end += 1
            piece = cleaned[start:end].strip()
            if piece:
                raw_sentences.append(piece)
            start = end
            while start < n and cleaned[start].isspace():
                start += 1
            idx = start
            continue

        # 2. Chinese hard sentence terminators: 。 ！ ？
        if ch in "。！？" and not in_strict(idx):
            q_span = enclosing_quote(idx)
            end = idx + 1
            while end < n and cleaned[end] in "。！？!?.…":
                end += 1
            if q_span is not None:
                if end == q_span[1] and (end + 1 >= n or cleaned[end + 1] not in quote_continuation):
                    end += 1
                else:
                    idx = end
                    continue
            else:
                while end < n and cleaned[end] in closing_trailers:
                    end += 1
            piece = cleaned[start:end].strip()
            if piece:
                raw_sentences.append(piece)
            start = end
            while start < n and cleaned[start].isspace():
                start += 1
            idx = start
            continue

        # 3. Semicolon terminator: ； (when enabled and both sides are substantial clauses)
        if split_semicolon and ch == "；" and not in_strict(idx) and enclosing_quote(idx) is None:
            left_part = cleaned[start : idx + 1].strip()
            right_part = cleaned[idx + 1 :].strip()
            if _zh_effective_len(left_part) >= 6.0 and _zh_effective_len(right_part) >= 6.0:
                raw_sentences.append(left_part)
                start = idx + 1
                while start < n and cleaned[start].isspace():
                    start += 1
                idx = start
                continue

        # 4. ASCII sentence terminators . ! ? when outside protected spans
        if ch in ".!?" and not in_strict(idx) and enclosing_quote(idx) is None:
            end = idx + 1
            while end < n and cleaned[end] in "!?。！？":
                end += 1
            prev_segment = cleaned[start:end].strip()
            next_ch = cleaned[end] if end < n else ""
            is_valid_ascii_end = (
                (ch in "!?" or (bool(CJK_RE.search(prev_segment)) and _zh_effective_len(prev_segment) >= 6.0))
                and (end >= n or next_ch.isspace() or bool(CJK_RE.match(next_ch)) or next_ch in closing_trailers)
            )
            if is_valid_ascii_end:
                while end < n and cleaned[end] in closing_trailers:
                    end += 1
                piece = cleaned[start:end].strip()
                if piece:
                    raw_sentences.append(piece)
                start = end
                while start < n and cleaned[start].isspace():
                    start += 1
                idx = start
                continue

        idx += 1

    tail = cleaned[start:].strip()
    if tail:
        raw_sentences.append(tail)

    # Post-pass: glue tiny stray citation/punctuation fragments back onto the previous sentence.
    merged: list[str] = []
    for sent in raw_sentences:
        if (
            merged
            and len(sent) <= 5
            and not CJK_RE.search(sent)
            and re.fullmatch(r"[\[\(\（\【\d.,\-–\s\)\]\）\】]+", sent)
        ):
            merged[-1] = _join_zh_fragments([merged[-1], sent])
        else:
            merged.append(sent)

    return merged or [cleaned]


def _group_english_paragraphs(
    sentences: list[SentenceItem],
) -> tuple[list[_EnParagraph], dict[str, tuple[float, set[str], set[str]]]]:
    """Group ordered SentenceItem entries into paragraphs by consecutive block_id and cache sentence features."""
    paragraphs: list[_EnParagraph] = []
    sent_features: dict[str, tuple[float, set[str], set[str]]] = {}

    for sent in sentences:
        en_w = _en_word_weight(sent.source_text)
        strong, acrs = _extract_anchors(sent.source_text)
        sent_features[sent.seq_id] = (en_w, strong, acrs)
        if paragraphs and paragraphs[-1].block_id == sent.block_id:
            para = paragraphs[-1]
            para.sentences.append(sent)
            para.word_weight += en_w
            para.strong_anchors.update(strong)
            para.acronyms.update(acrs)
        else:
            paragraphs.append(
                _EnParagraph(
                    block_id=sent.block_id,
                    sentences=[sent],
                    word_weight=en_w,
                    strong_anchors=set(strong),
                    acronyms=set(acrs),
                )
            )

    return paragraphs, sent_features


def _extract_local_anchor_positions(text: str) -> list[tuple[int, str]]:
    """Extract (start_offset, canonical_anchor) pairs within a local slice for O(1) split scoring."""
    items: list[tuple[int, str]] = []
    pct_nums: set[str] = set()

    lower = text.lower()
    if "图" in text or "fig" in lower:
        for m in _ANCHOR_FIG_RE.finditer(text):
            items.append((m.start(), f"fig:{int(m.group(1))}"))
    if "表" in text or "tab" in lower:
        for m in _ANCHOR_TAB_RE.finditer(text):
            items.append((m.start(), f"tab:{int(m.group(1))}"))
    if "式" in text or "方程" in text or "eq" in lower:
        for m in _ANCHOR_EQ_RE.finditer(text):
            items.append((m.start(), f"eq:{int(m.group(1))}"))
    for m in _ANCHOR_PCT_RE.finditer(text):
        norm = _norm_number(m.group(1))
        if norm:
            items.append((m.start(), f"pct:{norm}"))
            pct_nums.add(norm)
    for m in _ANCHOR_NUM_UNIT_RE.finditer(text):
        norm = _norm_number(m.group(1))
        if norm:
            items.append((m.start(), f"num:{norm}"))
    for m in _ANCHOR_NUM_RE.finditer(text):
        raw_num = m.group(1)
        norm = _norm_number(raw_num)
        if not norm or norm in pct_nums:
            continue
        if "." in raw_num or (norm.isdigit() and int(norm) >= 10):
            items.append((m.start(), f"num:{norm}"))
    return items


def _split_chinese_sentence_by_weights(
    zh_text: str,
    en_group: list[SentenceItem],
    *,
    sent_features: dict[str, tuple[float, set[str], set[str]]] | None = None,
) -> list[str]:
    """Iteratively split a merged Chinese text across k English sentences in O(L + k*W) time."""
    k = len(en_group)
    cleaned = zh_text.strip()
    if k <= 1:
        return [cleaned]
    if not cleaned:
        return [""] * k

    text_len = len(cleaned)
    if sent_features is not None:
        weights = [sent_features[s.seq_id][0] for s in en_group]
        en_anchors = [sent_features[s.seq_id][1] for s in en_group]
    else:
        weights = [_en_word_weight(s.source_text) for s in en_group]
        en_anchors = [_extract_anchors(s.source_text)[0] for s in en_group]
    rem_w = sum(weights) or float(k)

    # Precompute O(1) protected mask and candidate punctuation positions once for the whole string.
    strict_spans, quote_spans = _find_protected_intervals(cleaned)
    protected = bytearray(text_len)
    for s_idx, e_idx in strict_spans:
        lo = max(0, s_idx)
        hi = min(text_len - 1, e_idx)
        if lo <= hi:
            protected[lo : hi + 1] = b"\x01" * (hi - lo + 1)
    for s_idx, e_idx in quote_spans:
        lo = max(0, s_idx + 1)
        hi = min(text_len - 1, e_idx - 1)
        if lo <= hi:
            protected[lo : hi + 1] = b"\x01" * (hi - lo + 1)

    punct_cuts: list[int] = []
    punct_chars: list[str] = []
    for idx, ch in enumerate(cleaned):
        if ch in "；：，," and not protected[idx]:
            punct_cuts.append(idx + 1)
            punct_chars.append(ch)

    # Precompute all Chinese anchor positions ONCE in O(L) and query locally via bisect.
    all_zh_anchors: list[tuple[int, str]] = []
    zh_anchor_offsets: list[int] = []
    if punct_cuts and any(en_anchors):
        all_zh_anchors = _extract_local_anchor_positions(cleaned)
        all_zh_anchors.sort(key=lambda item: item[0])
        zh_anchor_offsets = [off for off, _ in all_zh_anchors]

    pieces: list[str] = []
    cursor = 0

    for r in range(k - 1):
        w_cur = weights[r]
        remaining_pieces = k - 1 - r
        rem_len = text_len - cursor
        if rem_len <= 1:
            fallback_piece = cleaned[cursor:].strip() or cleaned
            pieces.append(fallback_piece)
            rem_w = max(1.0, rem_w - w_cur)
            continue

        seg_target = rem_len * (w_cur / max(rem_w, 1.0))
        target_cut = cursor + seg_target
        min_cut = cursor + 1
        max_cut = max(min_cut, text_len - remaining_pieces)

        if min_cut >= max_cut:
            best_cut = min(max_cut, text_len)
        else:
            half_win = min(240, max(40, int(round(seg_target * 0.45))))
            win_lo = max(min_cut, int(target_cut) - half_win)
            win_hi = min(max_cut, int(target_cut) + half_win)

            lo_pos = bisect.bisect_left(punct_cuts, win_lo)
            hi_pos = bisect.bisect_right(punct_cuts, win_hi)

            en_a0 = en_anchors[r]
            en_a1 = en_anchors[r + 1]
            local_anchors: list[tuple[int, str]] = []
            if lo_pos < hi_pos and zh_anchor_offsets and (en_a0 or en_a1):
                local_end = min(text_len, int(target_cut + max(120.0, seg_target * 1.5)))
                a_lo = bisect.bisect_left(zh_anchor_offsets, cursor)
                a_hi = bisect.bisect_right(zh_anchor_offsets, local_end)
                if a_lo < a_hi:
                    local_anchors = all_zh_anchors[a_lo:a_hi]

            best_score = float("inf")
            best_cut = -1
            norm_denom = max(seg_target, 20.0)

            for p_idx in range(lo_pos, hi_pos):
                cut = punct_cuts[p_idx]
                ch = punct_chars[p_idx]
                dist_ratio = abs(cut - target_cut) / norm_denom
                tier_bonus = -0.14 if ch in "；：" else -0.06

                anchor_good = 0
                anchor_bad = 0
                if local_anchors:
                    left_set = {key for off, key in local_anchors if off < cut}
                    right_set = {key for off, key in local_anchors if off >= cut}
                    anchor_good = len(left_set & en_a0) + len(right_set & en_a1)
                    anchor_bad = len(left_set & en_a1) + len(right_set & en_a0)

                if dist_ratio <= 0.48 or anchor_good > anchor_bad:
                    score = dist_ratio + tier_bonus - 0.22 * anchor_good + 0.18 * anchor_bad
                    if score < best_score:
                        best_score = score
                        best_cut = cut

            if best_cut < 0:
                # Proportional cut avoiding splitting an ASCII alphanumeric/decimal token in half.
                cut = max(min_cut, min(max_cut, int(round(target_cut))))
                nudge_limit = min(max_cut, cut + 16)
                while (
                    cut < nudge_limit
                    and cleaned[cut - 1].isascii()
                    and cleaned[cut].isascii()
                    and (cleaned[cut - 1].isalnum() or cleaned[cut - 1] == ".")
                    and (cleaned[cut].isalnum() or cleaned[cut] == ".")
                ):
                    cut += 1
                best_cut = cut

        piece = cleaned[cursor:best_cut].strip()
        if not piece:
            piece = cleaned[cursor:best_cut] or cleaned
        pieces.append(piece)
        cursor = best_cut
        rem_w = max(1.0, rem_w - w_cur)

    tail_piece = cleaned[cursor:].strip()
    pieces.append(tail_piece if tail_piece else (pieces[-1] if pieces else cleaned))
    return pieces


def _pair_alignment_cost(
    en_w: float,
    zh_c: float,
    en_strong: set[str],
    en_acrs: set[str],
    zh_strong: set[str],
    zh_acrs: set[str],
    *,
    expected_ratio: float,
    pos_en: float,
    pos_zh: float,
    struct_penalty: float,
) -> float:
    """Compute DP alignment step cost from length ratio, anchors, relative position, and shape."""
    ratio = max(zh_c, 0.5) / max(en_w, 1.0)
    log_dev = abs(math.log(max(ratio, 0.05) / max(expected_ratio, 0.5)))
    length_cost = 1.35 * (log_dev ** 1.35)

    shared = len(en_strong & zh_strong)
    en_only = len(en_strong - zh_strong)
    zh_only = len(zh_strong - en_strong)
    acr_shared = len(en_acrs & zh_acrs)
    anchor_adj = -0.55 * shared + 0.30 * (en_only + zh_only) - 0.18 * acr_shared
    anchor_adj = max(-2.0, min(1.5, anchor_adj))

    pos_cost = 0.40 * abs(pos_en - pos_zh)
    return length_cost + anchor_adj + pos_cost + struct_penalty


def _score_aligned_sentence(
    en_sent: SentenceItem,
    zh_text: str,
    *,
    de: int,
    dz: int,
    soft_semicolon_merge: bool,
    para_context: Literal["exact", "fuzzy", "global"],
    expected_ratio: float,
    en_feature: tuple[float, set[str], set[str]] | None = None,
    zh_anchors_cached: tuple[set[str], set[str]] | None = None,
) -> tuple[float, bool]:
    """Compute alignment confidence in [0.05, 0.99] and low_confidence boolean."""
    if de == 1 and dz == 1:
        if para_context == "exact":
            score = 0.92
        elif para_context == "fuzzy":
            score = 0.84
        else:
            score = 0.82
    elif de == 1 and dz == 2:
        score = 0.80 if soft_semicolon_merge else 0.60
    elif de == 2 and dz == 1:
        score = 0.48
    else:
        score = 0.38

    if en_feature is not None:
        en_w, en_strong, en_acrs = en_feature
    else:
        en_w = _en_word_weight(en_sent.source_text)
        en_strong, en_acrs = _extract_anchors(en_sent.source_text)

    zh_c = _zh_effective_len(zh_text)
    ratio = zh_c / en_w

    severe_ratio_mismatch = ratio < 0.55 or ratio > 3.6
    if severe_ratio_mismatch:
        score -= 0.35
    elif ratio < 0.85 or ratio > 2.9:
        score -= 0.14
    elif 1.15 <= ratio <= 2.55:
        score += 0.03

    rel_dev = abs(math.log(max(ratio, 0.05) / max(expected_ratio, 0.5)))
    if rel_dev > 0.75:
        score -= 0.14

    if zh_anchors_cached is not None:
        zh_strong, zh_acrs = zh_anchors_cached
    else:
        zh_strong, zh_acrs = _extract_anchors(zh_text)
    if en_strong:
        overlap = len(en_strong & zh_strong) / len(en_strong)
        if overlap == 1.0 and not (zh_strong - en_strong):
            score += 0.06
        elif overlap >= 0.5:
            score += 0.02
        elif overlap == 0.0:
            score -= 0.22
    elif len(zh_strong) >= 2:
        score -= 0.15

    if en_acrs and (en_acrs & zh_acrs):
        score += 0.02

    # Hard caps to guarantee forced splits, hard multi-merges, and severe length imbalances are flagged.
    if de >= 2:
        score = min(score, 0.58)
    if dz >= 2 and not soft_semicolon_merge:
        score = min(score, 0.62)
    if severe_ratio_mismatch:
        score = min(score, 0.55)

    final_score = round(max(0.05, min(0.99, score)), 3)
    return final_score, final_score < LOW_CONFIDENCE_THRESHOLD


def _dp_align_sentences(
    en_sents: list[SentenceItem],
    zh_sents: list[str],
    *,
    expected_ratio: float,
    para_context: Literal["exact", "fuzzy", "global"],
    allow_partial: bool = False,
    sent_features: dict[str, tuple[float, set[str], set[str]]] | None = None,
) -> tuple[list[_AlignedEntry], float]:
    """Align English sentences to Chinese sentences via banded dynamic programming."""
    n = len(en_sents)
    m = len(zh_sents)
    if n == 0 or m == 0:
        return [], 0.0

    # Fast path: single English sentence absorbs all Chinese sentences in this unit.
    if n == 1:
        joined = _join_zh_fragments(zh_sents)
        soft_semi = m == 2 and zh_sents[0].rstrip().endswith("；")
        conf, low = _score_aligned_sentence(
            en_sents[0],
            joined,
            de=1,
            dz=m,
            soft_semicolon_merge=soft_semi,
            para_context=para_context,
            expected_ratio=expected_ratio,
            en_feature=sent_features[en_sents[0].seq_id] if sent_features is not None else None,
        )
        return [_AlignedEntry(en_sents[0].seq_id, joined, conf, low)], (0.0 if m == 1 else 0.5 * m)

    # Fast path: single Chinese sentence for multiple English sentences.
    if m == 1:
        total_en_w = (
            sum(sent_features[s.seq_id][0] for s in en_sents)
            if sent_features is not None
            else sum(_en_word_weight(s.source_text) for s in en_sents)
        )
        zh_c = _zh_effective_len(zh_sents[0])
        if allow_partial and (zh_c / max(total_en_w, 1.0)) < 0.72:
            # Partial single sentence -> align to the best short prefix (usually just sentence 0).
            best_k = 1
            best_dev = float("inf")
            prefix_w = 0.0
            for k_idx in range(1, min(n, 3) + 1):
                s_item = en_sents[k_idx - 1]
                prefix_w += (
                    sent_features[s_item.seq_id][0]
                    if sent_features is not None
                    else _en_word_weight(s_item.source_text)
                )
                dev = abs(math.log(max(zh_c / prefix_w, 0.05) / expected_ratio))
                if dev < best_dev:
                    best_dev = dev
                    best_k = k_idx
            target_en = en_sents[:best_k]
            pieces = _split_chinese_sentence_by_weights(
                zh_sents[0], target_en, sent_features=sent_features
            )
            entries = []
            for s, p in zip(target_en, pieces):
                conf, low = _score_aligned_sentence(
                    s,
                    p,
                    de=best_k,
                    dz=1,
                    soft_semicolon_merge=False,
                    para_context=para_context,
                    expected_ratio=expected_ratio,
                    en_feature=sent_features[s.seq_id] if sent_features is not None else None,
                )
                entries.append(_AlignedEntry(s.seq_id, p, conf, low))
            return entries, best_dev

        pieces = _split_chinese_sentence_by_weights(
            zh_sents[0], en_sents, sent_features=sent_features
        )
        entries = []
        for s, p in zip(en_sents, pieces):
            conf, low = _score_aligned_sentence(
                s,
                p,
                de=n,
                dz=1,
                soft_semicolon_merge=False,
                para_context=para_context,
                expected_ratio=expected_ratio,
                en_feature=sent_features[s.seq_id] if sent_features is not None else None,
            )
            entries.append(_AlignedEntry(s.seq_id, p, conf, low))
        return entries, 1.5 * n

    # Precompute sentence weights and anchors for O(1) lookup inside DP.
    if sent_features is not None:
        en_weights = [sent_features[s.seq_id][0] for s in en_sents]
        en_anchors = [(sent_features[s.seq_id][1], sent_features[s.seq_id][2]) for s in en_sents]
    else:
        en_weights = [_en_word_weight(s.source_text) for s in en_sents]
        en_anchors = [_extract_anchors(s.source_text) for s in en_sents]
    zh_lens = [_zh_effective_len(z) for z in zh_sents]
    zh_anchors = [_extract_anchors(z) for z in zh_sents]

    # Handle extreme count divergence (> 3x) without failing reachability.
    if not allow_partial and (m > 3 * n or n > 3 * m):
        return _fallback_proportional_align(
            en_sents,
            zh_sents,
            en_weights=en_weights,
            zh_lens=zh_lens,
            expected_ratio=expected_ratio,
            para_context=para_context,
            sent_features=sent_features,
        )

    transitions: list[tuple[int, int, float]] = [
        (1, 1, 0.0),
        (1, 2, 0.38),
        (2, 1, 0.48),
        (1, 3, 1.15),
        (3, 1, 1.25),
    ]

    prefix_en_w: list[float] = [0.0]
    for w in en_weights:
        prefix_en_w.append(prefix_en_w[-1] + w)
    total_zh_c = sum(zh_lens)

    if allow_partial:
        target_en_w = total_zh_c / max(expected_ratio, 0.5)
        w_idx = bisect.bisect_left(prefix_en_w, target_en_w, 1, n + 1)
        w_idx = max(1, min(n, w_idx))
        est_end_i = max(1, min(n, int(round(0.5 * w_idx + 0.5 * min(n, m)))))
        max_i = min(n, max(int(round(est_end_i * 1.30)) + 16, int(round(m * 1.35)) + 16))
        use_band = (max_i * m) > 10_000
        band = max(24, abs(est_end_i - m) + 20)
        slope = m / max(est_end_i, 1)
    else:
        max_i = n
        use_band = (n * m) > 10_000
        band = max(28, abs(n - m) + 22)
        slope = m / max(n, 1)

    inf = float("inf")
    dp: list[list[float]] = [[inf] * (m + 1) for _ in range(max_i + 1)]
    back: list[list[tuple[int, int, int, int, bool] | None]] = [
        [None] * (m + 1) for _ in range(max_i + 1)
    ]
    dp[0][0] = 0.0

    inv_expected = 1.0 / max(expected_ratio, 0.5)
    inv_n = 1.0 / max(n, 1)
    inv_m = 1.0 / max(m, 1)
    zh_ends_semi = [z.rstrip().endswith("；") for z in zh_sents]
    log_fn = math.log

    # Precompute 2- and 3-step sums/sets on demand or cheaply via prefix sums.
    prefix_zh_c: list[float] = [0.0]
    for zc in zh_lens:
        prefix_zh_c.append(prefix_zh_c[-1] + zc)

    for i in range(max_i):
        dp_row_i = dp[i]
        if use_band:
            center = int(round(i * slope))
            j_lo = max(0, center - band)
            j_hi = min(m, center + band + 1)
        else:
            j_lo = 0
            j_hi = m

        for j in range(j_lo, j_hi):
            cur_cost = dp_row_i[j]
            if cur_cost == inf:
                continue

            for de, dz, base_pen in transitions:
                ni = i + de
                nj = j + dz
                if ni > max_i or nj > m:
                    continue
                if use_band:
                    next_center = int(round(ni * slope))
                    if abs(nj - next_center) > band + 3:
                        continue

                if de == 1:
                    en_w = en_weights[i]
                    en_s, en_a = en_anchors[i]
                else:
                    en_w = prefix_en_w[ni] - prefix_en_w[i]
                    en_s = en_anchors[i][0] | en_anchors[i + 1][0]
                    en_a = en_anchors[i][1] | en_anchors[i + 1][1]
                    if de == 3:
                        en_s = en_s | en_anchors[i + 2][0]
                        en_a = en_a | en_anchors[i + 2][1]

                if dz == 1:
                    zh_c = zh_lens[j]
                    zh_s, zh_a = zh_anchors[j]
                else:
                    zh_c = prefix_zh_c[nj] - prefix_zh_c[j]
                    zh_s = zh_anchors[j][0] | zh_anchors[j + 1][0]
                    zh_a = zh_anchors[j][1] | zh_anchors[j + 1][1]
                    if dz == 3:
                        zh_s = zh_s | zh_anchors[j + 2][0]
                        zh_a = zh_a | zh_anchors[j + 2][1]

                soft_semi = de == 1 and dz == 2 and zh_ends_semi[j]
                eff_pen = 0.12 if soft_semi else base_pen

                ratio = (zh_c if zh_c > 0.5 else 0.5) / (en_w if en_w > 1.0 else 1.0)
                log_dev = abs(log_fn((ratio if ratio > 0.05 else 0.05) * inv_expected))
                length_cost = 1.35 * (log_dev ** 1.35)

                anchor_adj = 0.0
                if en_s or zh_s:
                    shared = len(en_s & zh_s)
                    diff_cnt = (len(en_s) - shared) + (len(zh_s) - shared)
                    anchor_adj = -0.55 * shared + 0.30 * diff_cnt
                if en_a and zh_a:
                    anchor_adj -= 0.18 * len(en_a & zh_a)
                if anchor_adj < -2.0:
                    anchor_adj = -2.0
                elif anchor_adj > 1.5:
                    anchor_adj = 1.5

                pos_cost = 0.0 if allow_partial else 0.40 * abs((i + de * 0.5) * inv_n - (j + dz * 0.5) * inv_m)
                new_cost = cur_cost + length_cost + anchor_adj + pos_cost + eff_pen
                if new_cost < dp[ni][nj]:
                    dp[ni][nj] = new_cost
                    back[ni][nj] = (i, j, de, dz, soft_semi)

    # Choose target end state.
    end_i = n
    if allow_partial:
        best_obj = inf
        best_end = -1
        for cand_i in range(1, max_i + 1):
            cost_val = dp[cand_i][m]
            if cost_val == inf:
                continue
            avg_cost = cost_val / cand_i
            prefix_ratio = total_zh_c / max(prefix_en_w[cand_i], 1.0)
            ratio_term = 0.75 * abs(log_fn(max(prefix_ratio, 0.05) * inv_expected))
            obj = avg_cost + ratio_term
            if obj < best_obj:
                best_obj = obj
                best_end = cand_i
        if best_end > 0:
            end_i = best_end

    if end_i > max_i or dp[end_i][m] == inf:
        return _fallback_proportional_align(
            en_sents,
            zh_sents,
            en_weights=en_weights,
            zh_lens=zh_lens,
            expected_ratio=expected_ratio,
            para_context=para_context,
        )

    total_cost = dp[end_i][m]
    steps: list[tuple[int, int, int, int, bool]] = []
    ci, cj = end_i, m
    while ci > 0 or cj > 0:
        prev = back[ci][cj]
        if prev is None:
            break
        pi, pj, de, dz, soft_semi = prev
        steps.append((pi, pj, de, dz, soft_semi))
        ci, cj = pi, pj
    steps.reverse()

    aligned: list[_AlignedEntry] = []
    for i, j, de, dz, soft_semi in steps:
        en_slice = en_sents[i : i + de]
        zh_slice = zh_sents[j : j + dz]
        if de == 1:
            joined = zh_slice[0] if dz == 1 else _join_zh_fragments(zh_slice)
            zh_cached = zh_anchors[j] if dz == 1 else None
            conf, low = _score_aligned_sentence(
                en_slice[0],
                joined,
                de=de,
                dz=dz,
                soft_semicolon_merge=soft_semi,
                para_context=para_context,
                expected_ratio=expected_ratio,
                en_feature=(en_weights[i], en_anchors[i][0], en_anchors[i][1]),
                zh_anchors_cached=zh_cached,
            )
            aligned.append(_AlignedEntry(en_slice[0].seq_id, joined, conf, low))
        else:
            merged_zh = _join_zh_fragments(zh_slice)
            pieces = _split_chinese_sentence_by_weights(
                merged_zh, en_slice, sent_features=sent_features
            )
            for offset_e, (s, p) in enumerate(zip(en_slice, pieces)):
                e_idx = i + offset_e
                conf, low = _score_aligned_sentence(
                    s,
                    p,
                    de=de,
                    dz=dz,
                    soft_semicolon_merge=False,
                    para_context=para_context,
                    expected_ratio=expected_ratio,
                    en_feature=(en_weights[e_idx], en_anchors[e_idx][0], en_anchors[e_idx][1]),
                )
                aligned.append(_AlignedEntry(s.seq_id, p, conf, low))

    return aligned, total_cost


def _fallback_proportional_align(
    en_sents: list[SentenceItem],
    zh_sents: list[str],
    *,
    en_weights: list[float],
    zh_lens: list[float],
    expected_ratio: float,
    para_context: Literal["exact", "fuzzy", "global"],
    sent_features: dict[str, tuple[float, set[str], set[str]]] | None = None,
) -> tuple[list[_AlignedEntry], float]:
    """Proportional fallback when sentence counts diverge by more than 3x."""
    n = len(en_sents)
    m = len(zh_sents)
    aligned: list[_AlignedEntry] = []

    if m >= n:
        # Bucket multiple Chinese sentences proportionally across English sentences.
        total_en = sum(en_weights) or 1.0
        total_zh = sum(zh_lens) or 1.0
        zh_cursor = 0
        cum_en = 0.0
        cum_zh = 0.0
        for idx, s in enumerate(en_sents):
            cum_en += en_weights[idx]
            target_zh = (cum_en / total_en) * total_zh
            bucket: list[str] = []
            remaining_en = n - idx - 1
            while zh_cursor < m - remaining_en:
                bucket.append(zh_sents[zh_cursor])
                cum_zh += zh_lens[zh_cursor]
                zh_cursor += 1
                if idx < n - 1 and cum_zh >= target_zh:
                    break
            if idx == n - 1:
                while zh_cursor < m:
                    bucket.append(zh_sents[zh_cursor])
                    zh_cursor += 1
            joined = _join_zh_fragments(bucket)
            conf, low = _score_aligned_sentence(
                s,
                joined,
                de=1,
                dz=max(2, len(bucket)),
                soft_semicolon_merge=False,
                para_context=para_context,
                expected_ratio=expected_ratio,
                en_feature=sent_features[s.seq_id] if sent_features is not None else None,
            )
            aligned.append(_AlignedEntry(s.seq_id, joined, conf, low))
        return aligned, 5.0 * n

    # Fewer Chinese sentences than English sentences (>3x gap): join & split proportionally.
    joined_all = _join_zh_fragments(zh_sents)
    pieces = _split_chinese_sentence_by_weights(
        joined_all, en_sents, sent_features=sent_features
    )
    for s, p in zip(en_sents, pieces):
        conf, low = _score_aligned_sentence(
            s,
            p,
            de=max(2, n),
            dz=1,
            soft_semicolon_merge=False,
            para_context=para_context,
            expected_ratio=expected_ratio,
            en_feature=sent_features[s.seq_id] if sent_features is not None else None,
        )
        aligned.append(_AlignedEntry(s.seq_id, p, conf, low))
    return aligned, 6.0 * n


def _align_paragraph_unit(
    en_sents: list[SentenceItem],
    zh_para_texts: list[str],
    *,
    expected_ratio: float,
    para_context: Literal["exact", "fuzzy", "global"],
    allow_partial: bool = False,
    precomputed_zh_hard: list[str] | None = None,
    sent_features: dict[str, tuple[float, set[str], set[str]]] | None = None,
) -> list[_AlignedEntry]:
    """Align a paragraph unit, splitting semicolons only when helpful."""
    if precomputed_zh_hard is not None:
        zh_hard = precomputed_zh_hard
    else:
        zh_hard = []
        for p in zh_para_texts:
            zh_hard.extend(split_chinese_sentences(p, split_semicolon=False))

    entries_hard, cost_hard = _dp_align_sentences(
        en_sents,
        zh_hard,
        expected_ratio=expected_ratio,
        para_context=para_context,
        allow_partial=allow_partial,
        sent_features=sent_features,
    )

    if len(zh_hard) < len(en_sents) and any("；" in p for p in zh_para_texts):
        zh_semi: list[str] = []
        for p in zh_para_texts:
            zh_semi.extend(split_chinese_sentences(p, split_semicolon=True))
        if len(zh_semi) > len(zh_hard):
            entries_semi, cost_semi = _dp_align_sentences(
                en_sents,
                zh_semi,
                expected_ratio=expected_ratio,
                para_context=para_context,
                allow_partial=allow_partial,
                sent_features=sent_features,
            )
            if cost_semi < cost_hard:
                return entries_semi

    return entries_hard


def _dp_align_paragraphs(
    en_paras: list[_EnParagraph],
    zh_paras: list[str],
    *,
    expected_ratio: float,
) -> list[tuple[list[_EnParagraph], list[str]]] | None:
    """Align English paragraphs to Chinese paragraphs when counts are close."""
    m_en = len(en_paras)
    k_zh = len(zh_paras)
    if m_en == 0 or k_zh == 0:
        return None
    if k_zh > 3 * m_en or m_en > 3 * k_zh:
        return None

    zh_lens = [_zh_effective_len(z) for z in zh_paras]
    zh_anchors = [_extract_anchors(z) for z in zh_paras]
    transitions: list[tuple[int, int, float]] = [
        (1, 1, 0.0),
        (1, 2, 0.42),
        (2, 1, 0.42),
        (1, 3, 1.20),
        (3, 1, 1.20),
    ]

    use_band = (m_en * k_zh) > 5_000
    band = max(25, abs(m_en - k_zh) + 15)
    slope = k_zh / max(m_en, 1)

    inf = float("inf")
    dp: dict[tuple[int, int], float] = {(0, 0): 0.0}
    back: dict[tuple[int, int], tuple[int, int, int, int]] = {}

    for i in range(m_en):
        if use_band:
            center = int(round(i * slope))
            j_lo = max(0, center - band)
            j_hi = min(k_zh, center + band + 1)
        else:
            j_lo = 0
            j_hi = k_zh
        for j in range(j_lo, j_hi):
            cur = dp.get((i, j), inf)
            if cur == inf:
                continue
            for de, dz, pen in transitions:
                ni, nj = i + de, j + dz
                if ni > m_en or nj > k_zh:
                    continue
                en_w = sum(p.word_weight for p in en_paras[i:ni])
                zh_c = sum(zh_lens[j:nj])
                en_s: set[str] = set()
                en_a: set[str] = set()
                for idx_e in range(i, ni):
                    en_s.update(en_paras[idx_e].strong_anchors)
                    en_a.update(en_paras[idx_e].acronyms)
                zh_s: set[str] = set()
                zh_a: set[str] = set()
                for idx_z in range(j, nj):
                    zh_s.update(zh_anchors[idx_z][0])
                    zh_a.update(zh_anchors[idx_z][1])

                step = _pair_alignment_cost(
                    en_w,
                    zh_c,
                    en_s,
                    en_a,
                    zh_s,
                    zh_a,
                    expected_ratio=expected_ratio,
                    pos_en=(i + de * 0.5) / m_en,
                    pos_zh=(j + dz * 0.5) / k_zh,
                    struct_penalty=pen,
                )
                cand = cur + step
                if cand < dp.get((ni, nj), inf):
                    dp[(ni, nj)] = cand
                    back[(ni, nj)] = (i, j, de, dz)

    if (m_en, k_zh) not in dp:
        return None

    groups: list[tuple[list[_EnParagraph], list[str]]] = []
    ci, cj = m_en, k_zh
    while ci > 0 or cj > 0:
        pi, pj, de, dz = back[(ci, cj)]
        groups.append((en_paras[pi : pi + de], zh_paras[pj : pj + dz]))
        ci, cj = pi, pj
    groups.reverse()
    return groups


def _detect_partial_prefix(
    sentences: list[SentenceItem],
    zh_para_texts: list[str],
    zh_hard_count: int,
    total_en_w: float,
    total_zh_c: float,
    *,
    sent_features: dict[str, tuple[float, set[str], set[str]]] | None = None,
) -> tuple[bool, float]:
    """Distinguish a partial prefix translation (e.g. first 20%-75% of paper) from a full-paper translation."""
    n = len(sentences)
    raw_doc_ratio = total_zh_c / max(total_en_w, 1.0)
    default_expected = (
        min(2.8, max(1.1, raw_doc_ratio))
        if raw_doc_ratio >= 0.80
        else DEFAULT_ZH_PER_EN_WORD
    )

    if zh_hard_count <= 0 or zh_hard_count >= int(n * 0.88) or n <= 2:
        return False, default_expected

    prefix_count = min(n, zh_hard_count)
    prefix_en_w = (
        sum(sent_features[s.seq_id][0] for s in sentences[:prefix_count])
        if sent_features is not None
        else sum(_en_word_weight(s.source_text) for s in sentences[:prefix_count])
    )
    prefix_ratio = total_zh_c / max(prefix_en_w, 1.0)

    full_log_err = abs(math.log(max(raw_doc_ratio, 0.05) / DEFAULT_ZH_PER_EN_WORD))
    prefix_log_err = abs(math.log(max(prefix_ratio, 0.05) / DEFAULT_ZH_PER_EN_WORD))

    is_partial = (
        raw_doc_ratio < 1.48
        and 0.85 <= prefix_ratio <= 3.2
        and (prefix_log_err + 0.12 < full_log_err or raw_doc_ratio < 0.85)
    )
    if not is_partial:
        return False, default_expected

    # Tail-anchor veto: if Chinese contains strong anchors unique to the paper's uncovered tail, it is full-paper.
    head_anchors: set[str] = set()
    for s in sentences[:prefix_count]:
        head_anchors.update(
            sent_features[s.seq_id][1] if sent_features is not None else _extract_anchors(s.source_text)[0]
        )
    tail_anchors: set[str] = set()
    for s in sentences[prefix_count:]:
        tail_anchors.update(
            sent_features[s.seq_id][1] if sent_features is not None else _extract_anchors(s.source_text)[0]
        )
    tail_unique = tail_anchors - head_anchors

    zh_anchors: set[str] = set()
    for p in zh_para_texts:
        zh_anchors.update(_extract_anchors(p)[0])
    tail_hits = len(tail_unique & zh_anchors)

    if tail_hits >= 2 or (tail_hits >= 1 and raw_doc_ratio >= 1.25):
        return False, default_expected

    est_ratio = (
        min(2.6, max(1.25, prefix_ratio))
        if prefix_count >= 4
        else DEFAULT_ZH_PER_EN_WORD
    )
    return True, est_ratio


def align_translation_content(
    content: str,
    sentences: list[SentenceItem],
    blocks: list[BlockItem] | None = None,
) -> TranslationAlignmentResult:
    """Align translation text to paper sentences via strict [S001] index or heuristic Chinese fallback."""
    expected_seq_ids = [s.seq_id for s in sentences]
    if not sentences:
        return TranslationAlignmentResult(
            translations={},
            missing_seq_ids=[],
            warnings=["当前论文不包含可对齐的英文句子。"],
            alignment_mode="indexed",
            confidences={},
            low_confidence_seq_ids=[],
        )

    # Step 1: Try strict [S001] indexed parsing first.
    parsed, missing_seq_ids, warnings = parse_translation_content(content, expected_seq_ids)
    if parsed:
        return TranslationAlignmentResult(
            translations=parsed,
            missing_seq_ids=missing_seq_ids,
            warnings=warnings,
            alignment_mode="indexed",
            confidences={sid: 1.0 for sid in parsed},
            low_confidence_seq_ids=[],
        )

    # If the text clearly used [Sxxx] index tags that belonged to a different paper, keep indexed errors.
    has_indexed_markers = any(SEQ_LINE_RE.match(ln.strip()) for ln in content.splitlines() if ln.strip())
    if has_indexed_markers:
        return TranslationAlignmentResult(
            translations={},
            missing_seq_ids=missing_seq_ids,
            warnings=warnings,
            alignment_mode="indexed",
            confidences={},
            low_confidence_seq_ids=[],
        )

    # Step 2: Heuristic pure-Chinese alignment.
    en_paras, sent_features = _group_english_paragraphs(sentences)
    cleaned_paras = _preprocess_chinese_paragraphs(
        content,
        en_para_count=len(en_paras),
        total_en_sentences=len(sentences),
    )

    if not cleaned_paras:
        return TranslationAlignmentResult(
            translations={},
            missing_seq_ids=expected_seq_ids,
            warnings=["未解析到任何 `[S001]` 格式的译文行，且未检测到有效中文内容，请检查粘贴内容或文件格式。"],
            alignment_mode="indexed",
            confidences={},
            low_confidence_seq_ids=[],
        )

    # Decide whether structural Markdown/section headings should be excluded because
    # PaperLens stores headings in non-sentence blocks (block_type == "heading").
    has_heading_blocks = bool(blocks and any(b.block_type == "heading" for b in blocks))
    en_has_heading_like_sents = any(
        sent_features[s.seq_id][0] <= 4.0
        and not s.source_text.rstrip().endswith((".", "!", "?"))
        for s in sentences
    )
    body_only = [p for p in cleaned_paras if not p.is_heading_candidate]
    if body_only and len(body_only) < len(cleaned_paras):
        closer_without_headings = abs(len(body_only) - len(en_paras)) < abs(
            len(cleaned_paras) - len(en_paras)
        )
        strip_structural_for_partial = (
            has_heading_blocks
            and not en_has_heading_like_sents
            and len(cleaned_paras) != len(en_paras)
        )
        if closer_without_headings or strip_structural_for_partial:
            zh_para_texts = [p.text for p in body_only]
        else:
            zh_para_texts = [p.text for p in cleaned_paras]
    else:
        zh_para_texts = [p.text for p in cleaned_paras]

    total_en_w = sum(p.word_weight for p in en_paras)
    total_zh_c = sum(_zh_effective_len(p) for p in zh_para_texts)
    raw_doc_ratio = total_zh_c / max(total_en_w, 1.0)
    zh_hard_per_para = [split_chinese_sentences(p, split_semicolon=False) for p in zh_para_texts]
    zh_hard_count = sum(len(sents) for sents in zh_hard_per_para)
    is_partial_prefix, expected_ratio = _detect_partial_prefix(
        sentences,
        zh_para_texts,
        zh_hard_count,
        total_en_w,
        total_zh_c,
        sent_features=sent_features,
    )

    m_en = len(en_paras)
    k_zh = len(zh_para_texts)
    aligned_entries: list[_AlignedEntry] = []
    strategy_label = "段落/句子"

    if is_partial_prefix:
        # Check whether the partial translation preserves exact paragraph breaks for the first K paragraphs.
        can_use_para_prefix = False
        if k_zh >= 2 and k_zh < m_en:
            para_prefix_en_w = sum(en_paras[idx].word_weight for idx in range(k_zh))
            para_prefix_sents = sum(len(en_paras[idx].sentences) for idx in range(k_zh))
            para_prefix_ratio = total_zh_c / max(para_prefix_en_w, 1.0)
            if (
                1.0 <= para_prefix_ratio <= 3.1
                and abs(zh_hard_count - para_prefix_sents) <= max(2, int(round(para_prefix_sents * 0.25)))
            ):
                can_use_para_prefix = True

        if can_use_para_prefix:
            for en_p, zh_p, zh_hard in zip(en_paras[:k_zh], zh_para_texts, zh_hard_per_para):
                aligned_entries.extend(
                    _align_paragraph_unit(
                        en_p.sentences,
                        [zh_p],
                        expected_ratio=expected_ratio,
                        para_context="exact",
                        allow_partial=False,
                        precomputed_zh_hard=zh_hard,
                        sent_features=sent_features,
                    )
                )
        else:
            strategy_label = "全文序列"
            aligned_entries = _align_paragraph_unit(
                sentences,
                zh_para_texts,
                expected_ratio=expected_ratio,
                para_context="global",
                allow_partial=True,
                precomputed_zh_hard=[s for grp in zh_hard_per_para for s in grp],
                sent_features=sent_features,
            )
    elif k_zh == m_en and m_en >= 1 and (m_en == 1 or raw_doc_ratio >= 0.60):
        # Exact paragraph count match: align each paragraph pair independently to prevent drift.
        for en_p, zh_p, zh_hard in zip(en_paras, zh_para_texts, zh_hard_per_para):
            aligned_entries.extend(
                _align_paragraph_unit(
                    en_p.sentences,
                    [zh_p],
                    expected_ratio=expected_ratio,
                    para_context="exact",
                    allow_partial=False,
                    precomputed_zh_hard=zh_hard,
                    sent_features=sent_features,
                )
            )
    elif (
        m_en >= 2
        and k_zh >= 2
        and 0.5 <= (k_zh / m_en) <= 1.65
        and abs(k_zh - m_en) <= max(2, int(round(m_en * 0.35)))
        and raw_doc_ratio >= 0.72
    ):
        # Close paragraph counts: run paragraph-level DP, then intra-paragraph sentence DP.
        para_groups = _dp_align_paragraphs(en_paras, zh_para_texts, expected_ratio=expected_ratio)
        if para_groups is not None:
            for en_p_slice, zh_p_slice in para_groups:
                en_sents_slice = [s for p in en_p_slice for s in p.sentences]
                ctx: Literal["exact", "fuzzy"] = (
                    "exact" if (len(en_p_slice) == 1 and len(zh_p_slice) == 1) else "fuzzy"
                )
                aligned_entries.extend(
                    _align_paragraph_unit(
                        en_sents_slice,
                        zh_p_slice,
                        expected_ratio=expected_ratio,
                        para_context=ctx,
                        allow_partial=False,
                        sent_features=sent_features,
                    )
                )
        else:
            strategy_label = "全文序列"
            aligned_entries = _align_paragraph_unit(
                sentences,
                zh_para_texts,
                expected_ratio=expected_ratio,
                para_context="global",
                allow_partial=False,
                precomputed_zh_hard=[s for grp in zh_hard_per_para for s in grp],
                sent_features=sent_features,
            )
    else:
        # Un-paragraphed paste, single giant block, or sentence-per-line paste.
        strategy_label = "全文序列"
        aligned_entries = _align_paragraph_unit(
            sentences,
            zh_para_texts,
            expected_ratio=expected_ratio,
            para_context="global",
            allow_partial=False,
            precomputed_zh_hard=[s for grp in zh_hard_per_para for s in grp],
            sent_features=sent_features,
        )

    translations: dict[str, str] = {}
    confidences: dict[str, float] = {}
    low_flag_map: dict[str, bool] = {}

    for entry in aligned_entries:
        text_clean = entry.zh_text.strip()
        if not text_clean:
            continue
        translations[entry.seq_id] = text_clean
        confidences[entry.seq_id] = entry.confidence
        low_flag_map[entry.seq_id] = entry.low_confidence

    low_confidence_seq_ids = [
        s.seq_id for s in sentences if s.seq_id in translations and low_flag_map.get(s.seq_id, False)
    ]
    missing_after = [sid for sid in expected_seq_ids if sid not in translations]

    heuristic_warnings: list[str] = []
    if low_confidence_seq_ids:
        heuristic_warnings.append(
            f"未检测到 [S001] 编号，已自动启用{strategy_label}启发式对齐"
            f"（共对齐 {len(translations)}/{len(sentences)} 句，其中 {len(low_confidence_seq_ids)} 句置信度较低，已在视图 B 中标黄待人工微调）。"
        )
    else:
        heuristic_warnings.append(
            f"未检测到 [S001] 编号，已自动启用{strategy_label}启发式对齐"
            f"（共对齐 {len(translations)}/{len(sentences)} 句，均为高置信度匹配）。"
        )

    if missing_after:
        heuristic_warnings.append(
            f"尚有 {len(missing_after)} 句未包含译文（例如 {', '.join(missing_after[:5])}）。"
        )

    return TranslationAlignmentResult(
        translations=translations,
        missing_seq_ids=missing_after,
        warnings=heuristic_warnings,
        alignment_mode="heuristic",
        confidences=confidences,
        low_confidence_seq_ids=low_confidence_seq_ids,
    )
