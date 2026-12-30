export interface HealthResponse {
  status: string;
  version: string;
  exchange_dir: string;
  lan_mode: boolean;
  server_mode?: boolean;
  local_zotero_available?: boolean;
}

export interface GlossaryTerm {
  en: string;
  zh: string;
  category: string;
}

export interface GlossaryResponse {
  terms: GlossaryTerm[];
}

export type PaperSourceOrigin = 'upload' | 'sample' | 'zotero' | 'local_path';

export interface PaperSummary {
  id: string;
  title: string;
  filename: string;
  page_count: number;
  total_sentences: number;
  translated_sentences: number;
  revealed_sentences: number;
  created_at: string;
  updated_at: string;
  pdf_url?: string;
  translated_pdf_url?: string | null;
  source_origin?: PaperSourceOrigin;
  zotero_item_key?: string | null;
  tags: string[];
  group_name: string;
  reading_status: 'unread' | 'reading' | 'read';
  last_page_num: number;
  last_read_at: string | null;
}

export interface PageSize {
  width: number;
  height: number;
}

export type BlockType = 'heading' | 'text' | 'figure' | 'equation';

export interface BlockItem {
  id: string;
  paper_id: string;
  page_num: number;
  block_index: number;
  block_type: BlockType;
  bbox: [number, number, number, number];
  image_url: string | null;
  source_text: string;
}

export type TranslationSource = 'none' | 'external_ai' | 'workbuddy' | 'api' | 'manual';

export type TranslationAlignmentMode = 'indexed' | 'heuristic';

export type WordGlossSource = 'dict' | 'glossary' | 'api' | 'manual';

export interface WordGlossToken {
  word: string;
  lemma: string;
  zh: string;
  is_punctuation: boolean;
  source: WordGlossSource;
}

export interface SentenceItem {
  id: string;
  paper_id: string;
  block_id: string;
  seq_id: string;
  page_num: number;
  source_text: string;
  translated_text: string | null;
  translation_source: TranslationSource;
  is_revealed: boolean;
  word_glosses: WordGlossToken[] | null;
  alignment_confidence?: number | null;
  low_confidence?: boolean;
}

export interface NoteItem {
  paper_id: string;
  content_md: string;
  updated_at: string;
}

export interface ReadingStateItem {
  paper_id: string;
  last_page_num: number;
  last_active_view: ActiveView;
  pdf_scratched_word_ids: string[];
  updated_at: string | null;
}

export interface ReadingStateUpdateRequest {
  last_page_num?: number;
  last_active_view?: ActiveView;
  pdf_scratched_word_ids?: string[];
  add_pdf_scratched_word_ids?: string[];
}

export interface OutlineItem {
  id: string;
  title: string;
  level: number;
  page_num: number;
  block_id: string | null;
  source: 'pdf_toc' | 'headings';
}

export interface PaperOutlineResponse {
  paper_id: string;
  items: OutlineItem[];
}

export type ReferenceKind = 'figure' | 'table' | 'equation' | 'citation';

export interface FigureRefItem {
  id: string;
  kind: 'figure' | 'table';
  label: string;
  display_label: string;
  caption: string;
  page_num: number;
  block_id: string | null;
  bbox: [number, number, number, number] | null;
  image_url: string | null;
  crop_url: string | null;
}

export interface EquationRefItem {
  id: string;
  label: string;
  display_label: string;
  text: string;
  page_num: number;
  block_id: string | null;
  bbox: [number, number, number, number] | null;
  crop_url: string | null;
}

export interface CitationRefItem {
  id: string;
  label: string;
  display_label: string;
  text: string;
  page_num: number;
  block_id: string | null;
  authors?: string | null;
  title?: string | null;
  venue?: string | null;
  year?: string | null;
  doi?: string | null;
  arxiv_id?: string | null;
  matched_paper_id?: string | null;
  matched_paper_title?: string | null;
}

export interface PaperReferencesResponse {
  paper_id: string;
  figures: FigureRefItem[];
  equations: EquationRefItem[];
  citations: CitationRefItem[];
}

export interface SentenceRectItem {
  seq_id: string;
  block_id: string;
  rects: Array<[number, number, number, number]>;
}

export interface PageSentenceRectsResponse {
  paper_id: string;
  page_num: number;
  sentences: SentenceRectItem[];
}

export interface PinnedReferenceItem {
  id: string;
  kind: ReferenceKind;
  displayLabel: string;
  pageNum: number;
  captionOrText: string;
  imageUrl: string | null;
  cropUrl: string | null;
}

export interface ReferenceHoverPayload {
  kind: ReferenceKind;
  label: string;
  anchorX: number;
  anchorY: number;
  pinnedByClick?: boolean;
}

export interface PaperDetailResponse {
  paper: PaperSummary;
  blocks: BlockItem[];
  sentences: SentenceItem[];
  note: NoteItem;
  page_sizes?: Record<string, PageSize>;
  reading_state?: ReadingStateItem | null;
  header_footer_seq_ids?: string[];
  reference_seq_ids?: string[];
}

export interface ExportTranslationPackResponse {
  file_path: string;
  filename: string;
  sentence_count: number;
  content: string;
  ai_instruction?: string;
  workbuddy_instruction?: string;
}

export interface ImportTranslationResponse {
  updated_count: number;
  total_sentences: number;
  missing_seq_ids: string[];
  warnings: string[];
  alignment_mode?: TranslationAlignmentMode;
  low_confidence_seq_ids?: string[];
}

export interface ApplySampleTranslationResponse {
  updated_count: number;
  total_sentences: number;
}

export interface ServerLlmStatus {
  configured: boolean;
  provider_label: string;
  base_url: string;
  default_model: string;
  available_models: string[];
  key_masked: string | null;
  key_source: string | null;
}

export interface LlmTestRequest {
  use_server_default?: boolean;
  base_url?: string;
  api_key?: string;
  model?: string;
}

export interface LlmTestResponse {
  ok: boolean;
  model: string;
  latency_ms: number;
  reply: string;
  error: string | null;
}

export interface TranslateApiRequest {
  use_server_default?: boolean;
  base_url?: string;
  api_key?: string;
  model?: string;
  only_missing?: boolean;
  max_sentences?: number | null;
  page_nums?: number[] | null;
  skip_noise?: boolean;
  priority_page?: number | null;
}

export interface TranslateApiResponse {
  updated_count: number;
  total_sentences: number;
  failed_seq_ids: string[];
  skipped_noise?: number;
}

export interface StreamingTranslateState {
  active: boolean;
  paperId: string;
  currentPage: number | null;
  completed: number;
  total: number;
  skippedNoise: number;
}

export type PaperSymbolCategory = 'acronym' | 'symbol';

export interface PaperSymbolItem {
  id: string;
  symbol: string;
  category: PaperSymbolCategory;
  definition_en: string;
  definition_zh: string | null;
  first_page: number;
  first_seq_id: string;
  first_block_id: string | null;
  evidence_en: string;
  evidence_zh: string | null;
  occurrence_count: number;
}

export interface PaperSymbolsResponse {
  paper_id: string;
  items: PaperSymbolItem[];
  acronym_count: number;
  symbol_count: number;
}

export interface ExchangeImportSummary {
  filename?: string;
  updated_count?: number;
  total_sentences?: number;
  missing_seq_ids?: string[];
  warnings?: string[];
  alignment_mode?: TranslationAlignmentMode;
  low_confidence_seq_ids?: string[];
  [key: string]: unknown;
}

export interface ExchangeStatusResponse {
  pending_files: string[];
  last_auto_imported_at: string | null;
  last_import_summary: ExchangeImportSummary | string | null;
}

export interface GlossApiConfig {
  base_url: string;
  api_key: string;
  model: string;
}

export interface GlossRequestPayload {
  allow_gap_fill?: boolean;
  text?: string;
  force_refresh?: boolean;
  use_server_default_api?: boolean;
  model?: string;
  api_config?: GlossApiConfig | null;
}

export interface GlossResponse {
  seq_id: string;
  tokens: WordGlossToken[];
}

export interface ZoteroPdfPreview {
  filename: string;
  title: string;
  item_key: string | null;
  already_imported: boolean;
}

export interface ZoteroStatusResponse {
  installed: boolean;
  data_dir: string;
  storage_dir: string;
  pdf_count: number;
  imported_count: number;
  pdf_preview: ZoteroPdfPreview[];
}

export interface ZoteroImportFailure {
  filename: string;
  error: string;
}

export interface ZoteroImportResponse {
  imported_count: number;
  skipped_count: number;
  failed: ZoteroImportFailure[];
  papers: PaperSummary[];
}

export interface MountTranslatedPdfResponse {
  paper: PaperSummary;
  translated_pdf_url: string;
}

export interface LanInfoResponse {
  lan_mode: boolean;
  host: string;
  port: number;
  local_url: string;
  lan_urls: string[];
  primary_lan_url: string | null;
  pair_token?: string | null;
}

export interface SyncNoteZoteroRequest {
  user_id: string;
  api_key: string;
  parent_item_key: string;
}

export interface SyncNoteZoteroResponse {
  ok: boolean;
  zotero_note_key: string;
}

export type PdfWordSource = 'glossary' | 'cache' | 'dict' | 'api' | 'ai_align' | 'missing';

export type PageAlignmentMode = 'ai_cached' | 'offline';

export interface PdfWordItem {
  id: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  text: string;
  lookup_key: string;
  zh: string;
  source: PdfWordSource;
}

export interface PageWordsResponse {
  paper_id: string;
  page_num: number;
  page_width: number;
  page_height: number;
  words: PdfWordItem[];
  missing_words: string[];
  alignment_mode?: PageAlignmentMode;
  alignment_model?: string | null;
}

export interface AlignPageWordsRequest {
  page_num: number;
  force_refresh?: boolean;
  use_server_default?: boolean;
  base_url?: string;
  api_key?: string;
  model?: string;
}

export type NoteCategory = 'innovation' | 'method' | 'result' | 'question' | 'quote';

export interface AiNoteSummaryRequest {
  scope: 'paper' | 'excerpt';
  text?: string;
  translated_text?: string;
  page_num?: number;
  use_server_default?: boolean;
  base_url?: string;
  api_key?: string;
  model?: string;
}

export interface AiNoteSummaryResponse {
  markdown: string;
  bullets: string[];
  model: string;
}

export interface QuickNoteDraft {
  equation?: EquationRefItem;
  blockId?: string;
  x: number;
  y: number;
  pageNum: number;
  sourceText: string;
  translatedText?: string;
  seqId?: string;
  box?: [number, number, number, number];
  cropUrl?: string;
  annotatedImageUrl?: string;
  source?: 'lasso' | 'context';
}

export interface PageJumpRequest {
  pageNum: number;
  nonce: number;
  seqId?: string;
  blockId?: string;
}

export interface EnrichWordsRequest {
  words: string[];
  use_server_default?: boolean;
  base_url?: string;
  api_key?: string;
  model?: string;
}

export interface EnrichWordsResponse {
  resolved: Record<string, string>;
  newly_cached: number;
}

export interface ApiSettings {
  baseUrl: string;
  apiKey: string;
  model: string;
  rememberInBrowser: boolean;
  useApiForGloss: boolean;
}

export type ActiveView = 'reflow' | 'pdf' | 'bilingual';

export type BilingualLayoutMode = 'pdf_split' | 'row_aligned' | 'dual_pdf';

export type BilingualGranularity = 'paragraph' | 'sentence';

export type BilingualZhFlowMode = 'prose' | 'sentence';

export type ReadingTheme = 'paper' | 'warm' | 'dark';

export interface ThemePrefs {
  theme: ReadingTheme;
  darkPdfInvert: boolean;
}

export interface BilingualPrefs {
  layout: BilingualLayoutMode;
  granularity: BilingualGranularity;
  zhFlowMode: BilingualZhFlowMode;
  swapSides: boolean;
  syncScroll: boolean;
  splitRatio: number;
  cropMargins: boolean;
  zhFontSize: number;
}

export type ReadingMode = 'browse' | 'spotlight' | 'scratch' | 'gloss';

export type ToastKind = 'success' | 'error' | 'info' | 'warning';

export interface ToastMessage {
  id: string;
  kind: ToastKind;
  title: string;
  detail?: string;
}

export type DigestSectionKey = 'problem' | 'method' | 'innovation' | 'metrics' | 'limitations';

export interface DigestBullet {
  text: string;
  page_num: number | null;
  seq_id: string | null;
  block_id: string | null;
  quote: string;
}

export interface DigestSection {
  key: DigestSectionKey;
  title: string;
  bullets: DigestBullet[];
}

export interface PaperDigestRequest {
  use_ai?: boolean;
  force_refresh?: boolean;
  use_server_default?: boolean;
  base_url?: string;
  api_key?: string;
  model?: string;
}

export interface PaperDigestResponse {
  paper_id: string;
  mode: 'local' | 'ai';
  model: string;
  cached: boolean;
  one_liner: string;
  sections: DigestSection[];
  stats: Record<string, number>;
  updated_at: string;
}

export interface ArchiveExportStats {
  highlights_count: number;
  symbols_count: number;
  figures_count: number;
  equations_count: number;
  has_digest: boolean;
  has_notes: boolean;
}

export interface PaperArchiveExportResponse {
  paper_id: string;
  filename: string;
  markdown: string;
  stats: ArchiveExportStats;
}
