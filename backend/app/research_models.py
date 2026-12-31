"""Additional reader contracts. Model usage always requires an explicit request."""
from __future__ import annotations

import base64
import binascii
import re
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator

ShortText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
PaperId = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
Coord = Annotated[float, Field(ge=0, le=1, allow_inf_nan=False)]
Area = tuple[Coord, Coord, Coord, Coord]
ContentKind = Literal["text", "formula", "table"]
RecognitionMethod = Literal["windows", "vision", "manual"]
_INK_ID_RE = re.compile(r"\A[A-Za-z0-9_-]+\Z")
_IMAGE_DATA_URL_RE = re.compile(r"\Adata:image/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+\Z")
_AUDIO_DATA_URL_RE = re.compile(r"\Adata:audio/(?:wav|mpeg|mp3|mp4|webm|ogg);base64,([A-Za-z0-9+/=]+)\Z")
_MAX_AUDIO_BYTES = 4 * 1024 * 1024


class StrictRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class LibraryFields(StrictRequest):
    group_name: str = Field(default="", max_length=50)
    tags: list[Annotated[str, StringConstraints(max_length=32)]] = Field(default_factory=list, max_length=24)
    reading_status: Literal["unread", "reading", "read"]

    @field_validator("tags")
    @classmethod
    def unique_tags(cls, values: list[str]) -> list[str]:
        result: dict[str, str] = {}
        for value in values:
            if value:
                result.setdefault(value.casefold(), value)
        return list(result.values())


class WordHit(StrictRequest):
    term: ShortText
    zh: str = Field(default="", max_length=300)
    page_num: int = Field(ge=1)
    context: str = Field(default="", max_length=480)
    mode: Literal["scratch", "gloss", "manual"]


class VocabularyLog(StrictRequest):
    hits: list[WordHit] = Field(min_length=1, max_length=500)


class VocabularyEdit(StrictRequest):
    term: ShortText
    mastered: bool | None = None
    zh: str | None = Field(default=None, max_length=300)


class WordSource(BaseModel):
    paper_id: str
    title: str
    page_num: int
    context: str
    count: int


class VocabularyItem(BaseModel):
    term: str
    zh: str
    count: int
    scratch_count: int
    gloss_count: int
    mastered: bool
    last_seen: str
    sources: list[WordSource]


class ModelOptions(StrictRequest):
    use_server_default: bool = True
    base_url: str | None = Field(default=None, max_length=1000)
    api_key: str | None = Field(default=None, max_length=4096, repr=False)
    model: str | None = Field(default=None, max_length=200)


class AskFollowUpTurn(StrictRequest):
    question: str = Field(min_length=1, max_length=1000)
    answer: str = Field(min_length=1, max_length=4000)


class AskRequest(ModelOptions):
    mode: Literal["ask", "definition"] = "ask"
    question: str = Field(min_length=1, max_length=1000)
    excerpt: str = Field(default="", max_length=4000)
    page_num: int = Field(ge=1)
    seq_id: str | None = Field(default=None, max_length=80)
    use_ai: bool = False
    image_bbox: Area | None = None
    image_data_url: str | None = Field(default=None, max_length=3_000_000)
    anchor_bbox: Area | None = None
    save_history: bool = True
    follow_up_context: list[AskFollowUpTurn] = Field(default_factory=list, max_length=6)

    @field_validator("image_data_url")
    @classmethod
    def valid_image_data_url(cls, value: str | None) -> str | None:
        if value is None:
            return None
        if not _IMAGE_DATA_URL_RE.match(value):
            raise ValueError("图片数据格式无效，仅支持 png/jpeg/webp 的 base64 data URL。")
        return value


class Evidence(BaseModel):
    seq_id: str
    page_num: int
    block_id: str
    text: str
    translation: str = ""
    match: Literal["definition", "mention", "context"] = "context"


class AskHistoryItem(BaseModel):
    id: str
    paper_id: str
    page_num: int
    mode: Literal["ask", "definition"] = "ask"
    question: str
    excerpt: str = ""
    seq_id: str | None = None
    bbox: Area | None = None
    image_thumb_data_url: str | None = None
    answer: str
    sources: list[Evidence] = Field(default_factory=list)
    model: str | None = None
    created_at: str


class Answer(BaseModel):
    answer: str
    sources: list[Evidence]
    model: str | None = None
    history_item: AskHistoryItem | None = None


class CompareRequest(ModelOptions):
    paper_ids: list[PaperId] = Field(min_length=2, max_length=10)
    use_ai: bool = False

    @field_validator("paper_ids")
    @classmethod
    def distinct_papers(cls, ids: list[str]) -> list[str]:
        if len(set(ids)) != len(ids):
            raise ValueError("请选择不同的论文。")
        return ids


class CompareCell(BaseModel):
    text: str
    source: Evidence | None = None


class CompareRow(BaseModel):
    paper_id: str
    title: str
    method: CompareCell
    metrics: CompareCell
    limitations: CompareCell


class CompareResponse(BaseModel):
    rows: list[CompareRow]
    model: str | None = None


class PageArea(StrictRequest):
    page_num: int = Field(ge=1)
    bbox: Area = (0, 0, 1, 1)
    kind: ContentKind = "text"

    @model_validator(mode="after")
    def valid_area(self) -> PageArea:
        x0, y0, x1, y1 = self.bbox
        if x1 - x0 < 0.01 or y1 - y0 < 0.01 or (x1 - x0)*(y1-y0) < .0005:
            raise ValueError("框选区域太小，请放大选区后重试。")
        return self


class RecognizeRequest(PageArea, ModelOptions):
    method: Literal["windows", "vision"] = "windows"
    language: Literal["en-US", "zh-Hans-CN"] = "en-US"
    image_data_url: str | None = Field(default=None, max_length=6_000_000)

    @field_validator("image_data_url")
    @classmethod
    def valid_image_data_url(cls, value: str | None) -> str | None:
        if value is None:
            return None
        if not _IMAGE_DATA_URL_RE.match(value):
            raise ValueError("图片数据格式无效，仅支持 png/jpeg/webp 的 base64 data URL。")
        return value


class SpeechTranscribeRequest(ModelOptions):
    audio_data_url: str = Field(min_length=1, max_length=6_000_000)
    language: str | None = Field(default=None, max_length=24)
    context_hint: str | None = Field(default=None, max_length=300)

    @field_validator("audio_data_url")
    @classmethod
    def valid_audio_data_url(cls, value: str) -> str:
        match = _AUDIO_DATA_URL_RE.match(value)
        if not match:
            raise ValueError("音频数据格式无效，仅支持 wav/mpeg/mp3/mp4/webm/ogg 的 base64 data URL。")
        try:
            raw = base64.b64decode(match.group(1), validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ValueError("音频 base64 数据损坏，无法解码。") from exc
        if not raw:
            raise ValueError("音频内容为空。")
        if len(raw) > _MAX_AUDIO_BYTES:
            raise ValueError("音频大小超过 4MB 上限，请分段录音后重试。")
        return value


class SpeechTranscribeResponse(BaseModel):
    text: str
    model: str


class SaveSupplement(PageArea):
    method: RecognitionMethod
    content: str = Field(min_length=1, max_length=30000)


class Supplement(SaveSupplement):
    block_id: str
    created_at: str


class RecognitionResult(BaseModel):
    content: str
    model: str | None = None
    method: RecognitionMethod


HighlightColor = Literal["yellow", "green", "blue", "red"]


class HighlightCreate(StrictRequest):
    page_num: int = Field(ge=1)
    color: HighlightColor = "yellow"
    rects: list[Area] = Field(min_length=1, max_length=24)
    quote_text: str = Field(default="", max_length=3000)
    note_text: str = Field(default="", max_length=3000)
    block_id: str | None = Field(default=None, max_length=100)

    @field_validator("rects")
    @classmethod
    def valid_rects(cls, values: list[Area]) -> list[Area]:
        for x0, y0, x1, y1 in values:
            if x1 - x0 < 0.002 or y1 - y0 < 0.002:
                raise ValueError("高亮选区过小，请重新框选。")
        return values


class HighlightPatch(StrictRequest):
    color: HighlightColor | None = None
    note_text: str | None = Field(default=None, max_length=3000)


class HighlightItem(BaseModel):
    id: str
    paper_id: str
    page_num: int
    block_id: str | None = None
    color: HighlightColor
    rects: list[Area]
    quote_text: str
    note_text: str
    created_at: str
    updated_at: str


class SeminarBriefRequest(ModelOptions):
    use_ai: bool = False
    include_notes: bool = True
    include_highlights: bool = True
    pinned_figure_labels: list[Annotated[str, StringConstraints(max_length=40)]] = Field(
        default_factory=list, max_length=20
    )
    focus_hint: str = Field(default="", max_length=500)


class SeminarSection(BaseModel):
    key: str
    title: str
    bullets: list[str]


class SeminarBriefResponse(BaseModel):
    markdown: str
    sections: list[SeminarSection]
    used_ai: bool
    model: str | None = None
    figure_refs: list[str]
    external_prompt: str
    source_stats: dict[str, int]


GlobalSearchScope = Literal["all", "papers", "notes", "highlights"]
GlobalSearchHitSource = Literal["title", "sentence", "translation", "note", "highlight"]


class GlobalSearchHit(BaseModel):
    paper_id: str
    paper_title: str
    source: GlobalSearchHitSource
    page_num: int
    seq_id: str | None = None
    block_id: str | None = None
    highlight_id: str | None = None
    highlight_color: HighlightColor | None = None
    snippet: str
    secondary: str = ""


class GlobalSearchResponse(BaseModel):
    query: str
    scope: GlobalSearchScope
    terms: list[str]
    total: int
    paper_count: int
    hits: list[GlobalSearchHit]


PaperSymbolCategory = Literal["acronym", "symbol"]


class PaperSymbolItem(BaseModel):
    id: str
    symbol: str
    category: PaperSymbolCategory
    definition_en: str
    definition_zh: str | None = None
    first_page: int
    first_seq_id: str
    first_block_id: str | None = None
    evidence_en: str
    evidence_zh: str | None = None
    occurrence_count: int = 1


class PaperSymbolsResponse(BaseModel):
    paper_id: str
    items: list[PaperSymbolItem]
    acronym_count: int
    symbol_count: int


DigestSectionKey = Literal["problem", "method", "innovation", "metrics", "limitations"]


class DigestBullet(BaseModel):
    text: str
    page_num: int | None = None
    seq_id: str | None = None
    block_id: str | None = None
    quote: str = ""


class DigestSection(BaseModel):
    key: DigestSectionKey
    title: str
    bullets: list[DigestBullet] = Field(default_factory=list)


class PaperDigestRequest(ModelOptions):
    use_ai: bool = False
    force_refresh: bool = False


class PaperDigestResponse(BaseModel):
    paper_id: str
    mode: Literal["local", "ai"]
    model: str = ""
    cached: bool = False
    one_liner: str = ""
    sections: list[DigestSection] = Field(default_factory=list)
    stats: dict[str, int] = Field(default_factory=dict)
    updated_at: str = ""


class ArchiveExportStats(BaseModel):
    highlights_count: int = 0
    symbols_count: int = 0
    figures_count: int = 0
    equations_count: int = 0
    has_digest: bool = False
    has_notes: bool = False


class PaperArchiveExportResponse(BaseModel):
    paper_id: str
    filename: str
    markdown: str
    stats: ArchiveExportStats


InkLayer = Literal["pdf", "scratchpad"]
InkTool = Literal["pen", "highlighter"]
InkPoint = tuple[Coord, Coord, Coord]


class InkStrokeCreate(StrictRequest):
    id: str | None = Field(default=None, min_length=1, max_length=80)
    page_num: int = Field(ge=1)
    layer: InkLayer = "pdf"
    tool: InkTool = "pen"
    color: Annotated[str, StringConstraints(pattern=r"^#[0-9a-fA-F]{6}$")] = "#1d4ed8"
    width: float = Field(gt=0, le=0.08, allow_inf_nan=False)
    opacity: float = Field(gt=0, le=1.0, allow_inf_nan=False)
    points: list[InkPoint] = Field(min_length=1, max_length=2500)
    bbox: Area

    @field_validator("id")
    @classmethod
    def valid_id(cls, value: str | None) -> str | None:
        if value is None:
            return None
        if not _INK_ID_RE.match(value):
            raise ValueError("墨迹 ID 仅允许字母、数字、下划线和连字符。")
        return value

    @field_validator("bbox")
    @classmethod
    def valid_bbox(cls, value: Area) -> Area:
        x0, y0, x1, y1 = value
        if x0 > x1 or y0 > y1:
            raise ValueError("墨迹边界框无效，要求 x0 <= x1 且 y0 <= y1。")
        return value


class InkStrokeBatchCreate(StrictRequest):
    strokes: list[InkStrokeCreate] = Field(min_length=1, max_length=100)


class InkStrokeBulkDelete(StrictRequest):
    stroke_ids: list[Annotated[str, StringConstraints(min_length=1, max_length=80)]] | None = Field(
        default=None, max_length=500
    )
    page_num: int | None = Field(default=None, ge=1)
    layer: InkLayer | None = None
    clear_all: bool = False

    @model_validator(mode="after")
    def require_target(self) -> InkStrokeBulkDelete:
        if not self.clear_all and not self.stroke_ids and self.page_num is None:
            raise ValueError("批量删除至少需要提供非空的 stroke_ids、page_num 或 clear_all=true。")
        return self


class InkStrokeItem(BaseModel):
    id: str
    paper_id: str
    page_num: int
    layer: InkLayer
    tool: InkTool
    color: str
    width: float
    opacity: float
    points: list[InkPoint]
    bbox: Area
    created_at: str


class InkBulkDeleteResponse(BaseModel):
    ok: bool = True
    deleted: int


ChatMessageRole = Literal["user", "assistant", "summary"]
ChatContextMode = Literal["full", "focused"]


class ChatAttachmentInput(StrictRequest):
    page_num: int = Field(ge=1)
    quote_text: str = Field(default="", max_length=4000)
    bbox: Area | None = None
    seq_id: str | None = Field(default=None, max_length=80)
    image_data_url: str | None = Field(default=None, max_length=3_000_000)

    @field_validator("image_data_url")
    @classmethod
    def valid_chat_image_data_url(cls, value: str | None) -> str | None:
        if value is None:
            return None
        if not _IMAGE_DATA_URL_RE.match(value):
            raise ValueError("图片数据格式无效，仅支持 png/jpeg/webp 的 base64 data URL。")
        return value


class ChatAttachmentStored(BaseModel):
    page_num: int
    quote_text: str = ""
    bbox: Area | None = None
    seq_id: str | None = None
    image_thumb_data_url: str | None = None


class ChatMessageItem(BaseModel):
    id: str
    session_id: str
    paper_id: str
    role: ChatMessageRole
    content: str
    attachments: list[ChatAttachmentStored] = Field(default_factory=list)
    model: str | None = None
    created_at: str


class ChatSessionSummary(BaseModel):
    id: str
    paper_id: str
    title: str
    message_count: int = 0
    has_compaction: bool = False
    created_at: str
    updated_at: str


class ChatSessionDetail(BaseModel):
    session: ChatSessionSummary
    messages: list[ChatMessageItem] = Field(default_factory=list)
    context_mode: ChatContextMode = "full"
    paper_char_count: int = 0


class ChatSessionCreate(StrictRequest):
    title: str = Field(default="", max_length=120)


ThinkingEffort = Literal["off", "low", "medium", "high"]

MAX_CHAT_CONTEXT_PAPERS = 5
MAX_CHAT_LOCAL_FILES = 8
MAX_CHAT_LOCAL_FILE_CHARS = 12_000
MAX_CHAT_LOCAL_FILES_TOTAL_CHARS = 24_000


class ChatLocalFileInput(StrictRequest):
    name: str = Field(min_length=1, max_length=180)
    relative_path: str = Field(default="", max_length=320)
    content_text: str = Field(min_length=1, max_length=MAX_CHAT_LOCAL_FILE_CHARS)


class ChatTokenUsage(BaseModel):
    prompt_tokens: int = 0
    completion_tokens: int = 0
    total_tokens: int = 0


class LocalFileExtractResponse(BaseModel):
    name: str
    content_text: str
    char_count: int
    page_count: int | None = None
    truncated: bool = False


class ChatSendRequest(ModelOptions):
    content: str = Field(default="", max_length=4000)
    attachments: list[ChatAttachmentInput] = Field(default_factory=list, max_length=3)
    context_paper_ids: list[str] = Field(default_factory=list, max_length=MAX_CHAT_CONTEXT_PAPERS)
    local_files: list[ChatLocalFileInput] = Field(default_factory=list, max_length=MAX_CHAT_LOCAL_FILES)
    current_page: int = Field(default=1, ge=1)
    thinking_effort: ThinkingEffort = "medium"

    @model_validator(mode="after")
    def require_content_or_attachment(self) -> ChatSendRequest:
        total_local_chars = sum(len(item.content_text) for item in self.local_files)
        if total_local_chars > MAX_CHAT_LOCAL_FILES_TOTAL_CHARS:
            raise ValueError(
                f"本轮附带的本地文本总字数超过 {MAX_CHAT_LOCAL_FILES_TOTAL_CHARS} 字上限，请精简后再发送。"
            )
        if (
            not self.content.strip()
            and not self.attachments
            and not self.context_paper_ids
            and not self.local_files
        ):
            raise ValueError("请输入问题，或附带圈选内容、参考论文或本地文件。")
        return self


class ChatCompactRequest(ModelOptions):
    pass


class ChatCompactResponse(BaseModel):
    session: ChatSessionSummary
    summary_message: ChatMessageItem
    compacted_count: int


READER_PROFILE_MAX_CHARS = 1200


class ReaderProfileResponse(BaseModel):
    content: str = ""
    updated_at: str | None = None


class ReaderProfileUpdate(StrictRequest):
    content: str = Field(default="", max_length=READER_PROFILE_MAX_CHARS)



