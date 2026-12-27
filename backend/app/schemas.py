"""Pydantic schemas defining the exact PaperLens REST API contract."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


BlockType = Literal["heading", "text", "figure", "equation"]
ActiveView = Literal["pdf", "reflow", "bilingual"]
TranslationSource = Literal["none", "external_ai", "workbuddy", "api", "manual"]
AlignmentMode = Literal["indexed", "heuristic"]
GlossSource = Literal["dict", "glossary", "api", "manual"]
SourceOrigin = Literal["upload", "sample", "zotero", "local_path"]


class HealthResponse(BaseModel):
    status: Literal["ok"] = "ok"
    version: str
    exchange_dir: str
    lan_mode: bool
    server_mode: bool = False
    local_zotero_available: bool = True
    project_root: str | None = None
    data_dir: str | None = None
    db_path: str | None = None


class GlossaryTerm(BaseModel):
    en: str = Field(min_length=1)
    zh: str = Field(min_length=1)
    category: str = "general"


class GlossaryListResponse(BaseModel):
    terms: list[GlossaryTerm]


class GlossaryUpdateRequest(BaseModel):
    terms: list[GlossaryTerm]


class GlossaryUpdateResponse(BaseModel):
    ok: bool = True
    count: int


class WordGlossToken(BaseModel):
    word: str
    lemma: str
    zh: str
    is_punctuation: bool = False
    source: GlossSource = "dict"


class PaperSummary(BaseModel):
    id: str
    title: str
    filename: str
    page_count: int
    total_sentences: int
    translated_sentences: int
    revealed_sentences: int
    created_at: str
    updated_at: str
    pdf_url: str
    translated_pdf_url: str | None = None
    source_origin: SourceOrigin = "upload"
    zotero_item_key: str | None = None
    tags: list[str] = Field(default_factory=list)
    group_name: str = ""
    reading_status: Literal["unread", "reading", "read"] = "unread"
    last_page_num: int = 1
    last_read_at: str | None = None


class PageSize(BaseModel):
    width: float
    height: float


class PaperListResponse(BaseModel):
    papers: list[PaperSummary]


class PaperSingleResponse(BaseModel):
    paper: PaperSummary


class BlockItem(BaseModel):
    id: str
    paper_id: str
    page_num: int
    block_index: int
    block_type: BlockType
    bbox: list[float]
    image_url: str | None = None
    source_text: str


class SentenceItem(BaseModel):
    id: str
    paper_id: str
    block_id: str
    seq_id: str
    page_num: int
    source_text: str
    translated_text: str | None = None
    translation_source: TranslationSource = "none"
    is_revealed: bool = False
    word_glosses: list[WordGlossToken] | None = None
    alignment_confidence: float | None = None
    low_confidence: bool = False


class NoteItem(BaseModel):
    paper_id: str
    content_md: str
    updated_at: str


class ReadingStateItem(BaseModel):
    paper_id: str
    last_page_num: int = 1
    last_active_view: ActiveView = "pdf"
    pdf_scratched_word_ids: list[str] = Field(default_factory=list)
    updated_at: str | None = None


class ReadingStateUpdateRequest(BaseModel):
    last_page_num: int | None = Field(default=None, ge=1)
    last_active_view: ActiveView | None = None
    pdf_scratched_word_ids: list[str] | None = None
    add_pdf_scratched_word_ids: list[str] = Field(default_factory=list, max_length=20000)


class PaperDetailResponse(BaseModel):
    paper: PaperSummary
    blocks: list[BlockItem]
    sentences: list[SentenceItem]
    note: NoteItem
    page_sizes: dict[str, PageSize]
    reading_state: ReadingStateItem | None = None
    header_footer_seq_ids: list[str] = Field(default_factory=list)
    reference_seq_ids: list[str] = Field(default_factory=list)


class OkResponse(BaseModel):
    ok: bool = True


class ExportTranslationPackResponse(BaseModel):
    file_path: str
    filename: str
    sentence_count: int
    content: str
    ai_instruction: str
    workbuddy_instruction: str  # Deprecated alias of ai_instruction, kept for older clients.
    expected_translated_path: str


class ImportTranslationRequest(BaseModel):
    content: str
    source: TranslationSource = "external_ai"


class ImportTranslationResponse(BaseModel):
    updated_count: int
    total_sentences: int
    missing_seq_ids: list[str]
    warnings: list[str]
    alignment_mode: AlignmentMode = "indexed"
    low_confidence_seq_ids: list[str] = Field(default_factory=list)


class ApplySampleTranslationResponse(BaseModel):
    updated_count: int
    total_sentences: int


class SentencePatchRequest(BaseModel):
    translated_text: str | None = None
    is_revealed: bool | None = None


class SentenceSingleResponse(BaseModel):
    sentence: SentenceItem


class RevealBatchRequest(BaseModel):
    seq_ids: list[str]
    is_revealed: bool


class RevealBatchResponse(BaseModel):
    updated_count: int


class ApiConfig(BaseModel):
    base_url: str = Field(min_length=1)
    api_key: str = Field(min_length=1)
    model: str = Field(min_length=1)


class ServerLlmStatusResponse(BaseModel):
    configured: bool
    provider_label: str
    base_url: str
    default_model: str
    available_models: list[str]
    key_masked: str | None = None
    key_source: str | None = None


class LlmTestRequest(BaseModel):
    use_server_default: bool = True
    base_url: str | None = None
    api_key: str | None = None
    model: str | None = None


class LlmTestResponse(BaseModel):
    ok: bool
    model: str
    latency_ms: int
    reply: str
    error: str | None = None


class TranslateApiRequest(BaseModel):
    use_server_default: bool = True
    base_url: str | None = None
    api_key: str | None = None
    model: str | None = None
    only_missing: bool = True
    max_sentences: int | None = Field(default=None, ge=1)
    page_nums: list[int] | None = Field(default=None, min_length=1, max_length=200)
    skip_noise: bool = False
    priority_page: int | None = Field(default=None, ge=1)


class TranslateApiResponse(BaseModel):
    updated_count: int
    total_sentences: int
    failed_seq_ids: list[str]


class ExchangeImportSummary(BaseModel):
    filename: str
    updated_count: int
    total_sentences: int
    missing_seq_ids: list[str]
    warnings: list[str]
    alignment_mode: AlignmentMode = "indexed"
    low_confidence_seq_ids: list[str] = Field(default_factory=list)


class ExchangeStatusResponse(BaseModel):
    pending_files: list[str]
    last_auto_imported_at: str | None = None
    last_import_summary: ExchangeImportSummary | None = None


class GlossRequest(BaseModel):
    allow_gap_fill: bool = True  # Preserve older clients. The current reader opts in explicitly.
    text: str | None = None
    force_refresh: bool = False
    use_server_default_api: bool = False
    model: str | None = None
    api_config: ApiConfig | None = None


class GlossUpdateRequest(BaseModel):
    tokens: list[WordGlossToken]


class GlossResponse(BaseModel):
    seq_id: str
    tokens: list[WordGlossToken]


class NoteUpdateRequest(BaseModel):
    content_md: str
    expected_updated_at: str | None = None


class AppendNoteRequest(BaseModel):
    entry_md: str = Field(min_length=1, max_length=120000)
    operation_id: str = Field(min_length=1, max_length=100)


class NoteSingleResponse(BaseModel):
    note: NoteItem


# ----------------------------------------------------------------------
# Phase 2: translated PDF mount
# ----------------------------------------------------------------------
class MountTranslatedPdfResponse(BaseModel):
    paper: PaperSummary
    translated_pdf_url: str


class UnmountTranslatedPdfResponse(BaseModel):
    ok: bool = True
    paper: PaperSummary


# ----------------------------------------------------------------------
# Phase 3: Zotero, local path bridge, LAN info, note sync
# ----------------------------------------------------------------------
class ZoteroPdfPreview(BaseModel):
    filename: str
    title: str
    item_key: str | None = None
    already_imported: bool


class ZoteroStatusResponse(BaseModel):
    installed: bool
    data_dir: str
    storage_dir: str
    pdf_count: int
    imported_count: int
    pdf_preview: list[ZoteroPdfPreview]


class ZoteroImportRequest(BaseModel):
    zotero_dir: str | None = None


class ZoteroImportFailure(BaseModel):
    filename: str
    error: str


class ZoteroImportResponse(BaseModel):
    imported_count: int
    skipped_count: int
    failed: list[ZoteroImportFailure]
    papers: list[PaperSummary]


class OpenLocalPathRequest(BaseModel):
    path: str = Field(min_length=1)


class OpenLocalPathResponse(BaseModel):
    paper: PaperSummary
    created: bool


class LanInfoResponse(BaseModel):
    lan_mode: bool
    host: str
    port: int
    local_url: str
    lan_urls: list[str]
    primary_lan_url: str | None = None
    pair_token: str | None = None


class ZoteroNoteSyncRequest(BaseModel):
    user_id: str = Field(min_length=1)
    api_key: str = Field(min_length=1)
    parent_item_key: str = Field(min_length=1)


class ZoteroNoteSyncResponse(BaseModel):
    ok: bool = True
    zotero_note_key: str


# ----------------------------------------------------------------------
# View A: Word-Level PDF Coordinate Overlay & Page-Level AI Alignment
# ----------------------------------------------------------------------
PdfWordSource = Literal["glossary", "cache", "dict", "api", "ai_align", "missing"]
PageAlignmentMode = Literal["ai_cached", "offline"]


class PdfWordItem(BaseModel):
    id: str
    x0: float
    y0: float
    x1: float
    y1: float
    text: str
    lookup_key: str
    zh: str
    source: PdfWordSource


class PageWordsResponse(BaseModel):
    paper_id: str
    page_num: int
    page_width: float
    page_height: float
    words: list[PdfWordItem]
    missing_words: list[str]
    alignment_mode: PageAlignmentMode = "offline"
    alignment_model: str | None = None


class AlignPageWordsRequest(BaseModel):
    page_num: int = Field(default=1, ge=1)
    force_refresh: bool = False
    use_server_default: bool = True
    base_url: str | None = None
    api_key: str | None = None
    model: str | None = None


class EnrichWordsRequest(BaseModel):
    words: list[str] = Field(default_factory=list, max_length=120)
    use_server_default: bool = True
    base_url: str | None = None
    api_key: str | None = None
    model: str | None = None


class EnrichWordsResponse(BaseModel):
    resolved: dict[str, str]
    newly_cached: int


# ----------------------------------------------------------------------
# AI Note Summary / Excerpt Condense
# ----------------------------------------------------------------------
class AiNoteSummaryRequest(BaseModel):
    scope: Literal["paper", "excerpt"] = "excerpt"
    text: str | None = None
    translated_text: str | None = None
    page_num: int | None = Field(default=None, ge=1)
    use_server_default: bool = True
    base_url: str | None = None
    api_key: str | None = None
    model: str | None = None


class AiNoteSummaryResponse(BaseModel):
    markdown: str
    bullets: list[str]
    model: str


# ----------------------------------------------------------------------
# Batch 1: Outline & Structured References (0 API tokens)
# ----------------------------------------------------------------------
class OutlineItem(BaseModel):
    id: str
    title: str
    level: int = Field(ge=1, le=3)
    page_num: int = Field(ge=1)
    block_id: str | None = None
    source: Literal["pdf_toc", "headings"] = "headings"


class PaperOutlineResponse(BaseModel):
    paper_id: str
    items: list[OutlineItem]


class FigureRefItem(BaseModel):
    id: str
    kind: Literal["figure", "table"] = "figure"
    label: str
    display_label: str
    caption: str
    page_num: int = Field(ge=1)
    block_id: str | None = None
    bbox: list[float] | None = None
    image_url: str | None = None
    crop_url: str | None = None


class EquationRefItem(BaseModel):
    id: str
    label: str
    display_label: str
    text: str
    page_num: int = Field(ge=1)
    block_id: str | None = None
    bbox: list[float] | None = None
    crop_url: str | None = None


class CitationRefItem(BaseModel):
    id: str
    label: str
    display_label: str
    text: str
    page_num: int = Field(ge=1)
    block_id: str | None = None
    authors: str | None = None
    title: str | None = None
    venue: str | None = None
    year: str | None = None
    doi: str | None = None
    arxiv_id: str | None = None
    matched_paper_id: str | None = None
    matched_paper_title: str | None = None


class PaperReferencesResponse(BaseModel):
    paper_id: str
    figures: list[FigureRefItem]
    equations: list[EquationRefItem]
    citations: list[CitationRefItem]


class PdfReferenceLine(BaseModel):
    text: str
    boxes: list[tuple[float, float, float, float]]


class SentenceRectItem(BaseModel):
    seq_id: str
    block_id: str
    rects: list[tuple[float, float, float, float]]


class PageSentenceRectsResponse(BaseModel):
    paper_id: str
    page_num: int = Field(ge=1)
    sentences: list[SentenceRectItem]
