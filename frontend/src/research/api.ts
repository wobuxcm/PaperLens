import { requestJson } from '../api/client';
import type { AiNoteSummaryRequest, PaperSummary, QuickNoteDraft } from '../types/paper';

export type ModelConfig = Pick<AiNoteSummaryRequest, 'use_server_default' | 'base_url' | 'api_key' | 'model'>;
export type LibraryData = Pick<PaperSummary, 'tags' | 'group_name' | 'reading_status'>;
export type Panel = 'ask' | 'vocabulary' | 'compare' | 'recognition' | 'seminar' | 'search';
export interface ToolTarget {
  panel: Panel;
  draft?: QuickNoteDraft;
  definition?: boolean;
  box?: Box;
  annotatedImageUrl?: string;
  historyId?: string;
}
export type Jump = (paperId: string, page: number, seqId?: string, blockId?: string) => void;
export type SaveCard = (page: number, thought: string, source: string, method?: boolean) => Promise<boolean>;
export interface Hit {
  mode: 'scratch' | 'gloss' | 'manual';
  term: string;
  page_num: number;
  context: string;
  zh: string;
}
export interface VocabularyItem {
  term: string;
  zh: string;
  mastered: boolean;
  last_seen: string;
  count: number;
  scratch_count: number;
  gloss_count: number;
  sources: { paper_id: string; title: string; page_num: number; context: string; count: number }[];
}
export interface Evidence {
  seq_id: string;
  page_num: number;
  block_id: string;
  text: string;
  translation: string;
  match: 'context' | 'definition' | 'mention';
}
export interface AskFollowUpTurn {
  question: string;
  answer: string;
}
export interface AskHistoryItem {
  id: string;
  paper_id: string;
  page_num: number;
  mode: 'ask' | 'definition';
  question: string;
  excerpt: string;
  seq_id: string | null;
  bbox: Box | null;
  image_thumb_data_url: string | null;
  answer: string;
  sources: Evidence[];
  model: string | null;
  created_at: string;
}
export interface Answer {
  answer: string;
  sources: Evidence[];
  model: string | null;
  history_item?: AskHistoryItem | null;
}
export type Dimension = 'method' | 'metrics' | 'limitations';
export type Cell = { text: string; source: Evidence | null };
export type CompareRow = { paper_id: string; title: string } & Record<Dimension, Cell>;
export type Comparison = { rows: CompareRow[]; model: string | null };
export type Box = [number, number, number, number];
export type ContentKind = 'formula' | 'table' | 'text';
export type OCRMethod = 'vision' | 'windows' | 'manual';
export type Region = { kind: ContentKind; bbox: Box; page_num: number };
export type Recognition = { content: string; method: OCRMethod; model?: string };
export type Supplement = Region & Recognition & { block_id: string; created_at: string };

export type HighlightColor = 'yellow' | 'green' | 'blue' | 'red';
export interface HighlightItem {
  id: string;
  paper_id: string;
  page_num: number;
  block_id: string | null;
  color: HighlightColor;
  rects: Box[];
  quote_text: string;
  note_text: string;
  created_at: string;
  updated_at: string;
}
export interface HighlightCreateInput {
  page_num: number;
  color: HighlightColor;
  rects: Box[];
  quote_text: string;
  note_text?: string;
  block_id?: string | null;
}
export interface HighlightPatchInput {
  color?: HighlightColor;
  note_text?: string;
}

export type InkLayer = 'pdf' | 'scratchpad';
export type InkTool = 'pen' | 'highlighter';
export type InkPoint = [number, number, number];
export interface InkStrokeItem {
  id: string;
  paper_id: string;
  page_num: number;
  layer: InkLayer;
  tool: InkTool;
  color: string;
  width: number;
  opacity: number;
  points: InkPoint[];
  bbox: Box;
  created_at: string;
}
export interface InkStrokeCreateInput {
  id?: string;
  page_num: number;
  layer: InkLayer;
  tool: InkTool;
  color: string;
  width: number;
  opacity: number;
  points: InkPoint[];
  bbox: Box;
}
export interface InkStrokeBulkDeleteInput {
  stroke_ids?: string[];
  page_num?: number;
  layer?: InkLayer;
  clear_all?: boolean;
}
export interface SpeechTranscribeResponse {
  text: string;
  model: string;
}
export interface SeminarSection {
  key: string;
  title: string;
  bullets: string[];
}
export interface SeminarBriefResponse {
  markdown: string;
  sections: SeminarSection[];
  used_ai: boolean;
  model: string | null;
  figure_refs: string[];
  external_prompt: string;
  source_stats: Record<string, number>;
}
export interface SeminarBriefRequestInput extends Partial<ModelConfig> {
  use_ai: boolean;
  include_notes: boolean;
  include_highlights: boolean;
  pinned_figure_labels: string[];
  focus_hint?: string;
}

export type GlobalSearchScope = 'all' | 'papers' | 'notes' | 'highlights';
export type GlobalSearchHitSource = 'title' | 'sentence' | 'translation' | 'note' | 'highlight';
export interface GlobalSearchHit {
  paper_id: string;
  paper_title: string;
  source: GlobalSearchHitSource;
  page_num: number;
  seq_id: string | null;
  block_id: string | null;
  highlight_id: string | null;
  highlight_color: HighlightColor | null;
  snippet: string;
  secondary: string;
}
export interface GlobalSearchResponse {
  query: string;
  scope: GlobalSearchScope;
  terms: string[];
  total: number;
  paper_count: number;
  hits: GlobalSearchHit[];
}

function json<T>(path: string, data: unknown, method = 'POST', keepalive = false): Promise<T> {
  const body = JSON.stringify(data);
  return requestJson<T>(path, {
    method, body, headers: { 'Content-Type': 'application/json' },
    keepalive: keepalive && new Blob([body]).size < 48000,
  });
}
const base = (id: string) => `/api/papers/${encodeURIComponent(id)}`;
export const setLibrary = (id: string, body: LibraryData) => json<PaperSummary>(base(id) + '/library', body, 'PUT');
export const getVocabulary = () => requestJson<VocabularyItem[]>('/api/vocabulary');
export const getMastered = () => requestJson<string[]>('/api/vocabulary/mastered');
export const editTerm = (term: string, patch: { zh?: string; mastered?: boolean }) =>
  json('/api/vocabulary', { term, ...patch }, 'PATCH');
export const postHits = (id: string, hits: Hit[]) => json(base(id) + '/vocabulary', { hits }, 'POST', true);
export const ask = (id: string, data: ModelConfig & {
  question: string; page_num: number; excerpt: string; seq_id?: string; mode: 'ask' | 'definition'; use_ai: boolean;
  image_bbox?: Box;
  image_data_url?: string;
  anchor_bbox?: Box;
  save_history?: boolean;
  follow_up_context?: AskFollowUpTurn[];
}) => json<Answer>(base(id) + '/ask', data);
export const listAskHistory = (id: string) =>
  requestJson<AskHistoryItem[]>(base(id) + '/ask-history');
export const deleteAskHistoryItem = (id: string, entryId: string) =>
  requestJson<{ ok: boolean }>(base(id) + '/ask-history/' + encodeURIComponent(entryId), { method: 'DELETE' });
export const clearAskHistory = (id: string) =>
  requestJson<{ ok: boolean }>(base(id) + '/ask-history', { method: 'DELETE' });
export const compare = (ids: string[], config: ModelConfig | null) =>
  json<Comparison>('/api/compare', { paper_ids: ids, use_ai: Boolean(config), ...config });
export const languages = () => requestJson<string[]>('/api/recognition/languages');
export const recognize = (
  id: string,
  data: Region & ModelConfig & { language: string; method: OCRMethod; image_data_url?: string },
) =>
  json<Recognition>(base(id) + '/recognize', data);
export const transcribeSpeech = (
  data: ModelConfig & { audio_data_url: string; language?: string; context_hint?: string },
) => json<SpeechTranscribeResponse>('/api/speech/transcribe', data);
export const addSupplement = (id: string, data: Region & Recognition) =>
  json<Supplement>(base(id) + '/supplements', data);
export const listSupplements = (id: string) => requestJson<Supplement[]>(base(id) + '/supplements');
export const deleteSupplement = (id: string, block: string) =>
  requestJson(base(id) + '/supplements/' + encodeURIComponent(block), { method: 'DELETE' });
export const listHighlights = (id: string) => requestJson<HighlightItem[]>(base(id) + '/highlights');
export const createHighlight = (id: string, body: HighlightCreateInput) =>
  json<HighlightItem>(base(id) + '/highlights', body, 'POST');
export const patchHighlight = (id: string, hlId: string, body: HighlightPatchInput) =>
  json<HighlightItem>(base(id) + '/highlights/' + encodeURIComponent(hlId), body, 'PATCH');
export const deleteHighlight = (id: string, hlId: string) =>
  requestJson<{ ok: boolean }>(base(id) + '/highlights/' + encodeURIComponent(hlId), { method: 'DELETE' });
export const listInkStrokes = (
  paperId: string,
  opts?: { layer?: InkLayer; pageNum?: number },
): Promise<InkStrokeItem[]> => {
  const params = new URLSearchParams();
  if (opts?.layer) {
    params.set('layer', opts.layer);
  }
  if (typeof opts?.pageNum === 'number' && Number.isFinite(opts.pageNum)) {
    params.set('page_num', String(Math.max(1, Math.round(opts.pageNum))));
  }
  const qs = params.toString();
  return requestJson<InkStrokeItem[]>(`${base(paperId)}/ink${qs ? `?${qs}` : ''}`);
};
export const createInkStrokes = (
  paperId: string,
  strokes: InkStrokeCreateInput[],
): Promise<InkStrokeItem[]> =>
  json<InkStrokeItem[]>(`${base(paperId)}/ink`, { strokes }, 'POST');
export const deleteInkStroke = (
  paperId: string,
  strokeId: string,
): Promise<{ ok: boolean }> =>
  requestJson<{ ok: boolean }>(`${base(paperId)}/ink/${encodeURIComponent(strokeId)}`, {
    method: 'DELETE',
  });
export const bulkDeleteInkStrokes = (
  paperId: string,
  body: InkStrokeBulkDeleteInput,
): Promise<{ ok: boolean; deleted: number }> =>
  json<{ ok: boolean; deleted: number }>(`${base(paperId)}/ink/bulk-delete`, body, 'POST');
export const generateSeminarBrief = (id: string, body: SeminarBriefRequestInput) =>
  json<SeminarBriefResponse>(base(id) + '/seminar-brief', body, 'POST');
export const searchLibrary = (
  query: string,
  scope: GlobalSearchScope = 'all',
  limit = 80,
) =>
  requestJson<GlobalSearchResponse>(
    `/api/search?q=${encodeURIComponent(query)}&scope=${encodeURIComponent(scope)}&limit=${limit}`,
  );
export const pageImage = (id: string, page: number, box: Box = [0, 0, 1, 1]) =>
  `${base(id)}/page-crop?page=${page}&x0=${box[0]}&y0=${box[1]}&x1=${box[2]}&y1=${box[3]}`;

export function downloadText(name: string, text: string) {
  const type = name.endsWith('.tsv') ? 'text/tab-separated-values' : 'text/markdown';
  const url = URL.createObjectURL(new Blob([text], { type: type + ';charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 15000);
}
export const mdCell = (s: string) => s.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
export const errorText = (error: unknown) => error instanceof Error ? error.message : '操作失败，请重试。';
