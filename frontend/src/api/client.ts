import type {
  AiNoteSummaryRequest,
  AiNoteSummaryResponse,
  AlignPageWordsRequest,
  ApplySampleTranslationResponse,
  EnrichWordsRequest,
  EnrichWordsResponse,
  ExchangeStatusResponse,
  ExportTranslationPackResponse,
  GlossaryResponse,
  GlossaryTerm,
  GlossRequestPayload,
  GlossResponse,
  HealthResponse,
  ImportTranslationResponse,
  LanInfoResponse,
  LlmTestRequest,
  LlmTestResponse,
  MountTranslatedPdfResponse,
  NoteItem,
  PageSentenceRectsResponse,
  PageWordsResponse,
  PaperArchiveExportResponse,
  PaperDetailResponse,
  PaperDigestRequest,
  PaperDigestResponse,
  PaperOutlineResponse,
  PaperReferencesResponse,
  PaperSummary,
  PaperSymbolsResponse,
  ReadingStateItem,
  ReadingStateUpdateRequest,
  SentenceItem,
  ServerLlmStatus,
  SyncNoteZoteroRequest,
  SyncNoteZoteroResponse,
  TranslateApiRequest,
  TranslateApiResponse,
  WordGlossToken,
  ZoteroImportResponse,
  ZoteroStatusResponse,
} from '../types/paper';

export class ApiError extends Error {
  public readonly status: number;
  public readonly detail: string;

  constructor(status: number, message: string, detail = '') {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
  }
}

function extractErrorDetail(payload: unknown): string {
  if (typeof payload === 'string') {
    return payload;
  }
  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>;
    if (typeof record.detail === 'string') {
      return record.detail;
    }
    if (Array.isArray(record.detail)) {
      return record.detail
        .map((item) => {
          if (item && typeof item === 'object' && 'msg' in item && typeof item.msg === 'string') {
            return item.msg;
          }
          return JSON.stringify(item);
        })
        .join('; ');
    }
    if (typeof record.message === 'string') {
      return record.message;
    }
  }
  return '';
}

export async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : '网络连接异常';
    throw new ApiError(0, `无法连接到 PaperLens 本地服务 (${reason})`, reason);
  }

  const contentType = response.headers.get('content-type') ?? '';
  let parsed: unknown = null;

  if (contentType.includes('application/json')) {
    try {
      parsed = await response.json();
    } catch {
      parsed = null;
    }
  } else {
    try {
      const text = await response.text();
      parsed = text.length > 0 ? text : null;
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const detail = extractErrorDetail(parsed);
    const friendly = detail
      ? `请求失败 (${response.status})：${detail}`
      : `请求失败 (${response.status} ${response.statusText})`;
    throw new ApiError(response.status, friendly, detail);
  }

  return parsed as T;
}

export function getHealth(): Promise<HealthResponse> {
  return requestJson<HealthResponse>('/api/health');
}

export function getLlmStatus(): Promise<ServerLlmStatus> {
  return requestJson<ServerLlmStatus>('/api/llm/status');
}

export function testLlmConnection(payload: LlmTestRequest = {}): Promise<LlmTestResponse> {
  return requestJson<LlmTestResponse>('/api/llm/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function getGlossary(): Promise<GlossaryResponse> {
  return requestJson<GlossaryResponse>('/api/glossary');
}

export function updateGlossary(terms: GlossaryTerm[]): Promise<{ ok: boolean; count: number }> {
  return requestJson<{ ok: boolean; count: number }>('/api/glossary', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ terms }),
  });
}

export function listPapers(): Promise<{ papers: PaperSummary[] }> {
  return requestJson<{ papers: PaperSummary[] }>('/api/papers');
}

export function uploadPaper(file: File): Promise<{ paper: PaperSummary }> {
  const formData = new FormData();
  formData.append('file', file);
  return requestJson<{ paper: PaperSummary }>('/api/papers/upload', {
    method: 'POST',
    body: formData,
  });
}

export function loadSamplePaper(): Promise<{ paper: PaperSummary }> {
  return requestJson<{ paper: PaperSummary }>('/api/papers/load-sample', {
    method: 'POST',
  });
}

export function openLocalPath(path: string): Promise<{ paper: PaperSummary; created: boolean }> {
  return requestJson<{ paper: PaperSummary; created: boolean }>('/api/papers/open-local-path', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });
}

export function getPaper(paperId: string): Promise<PaperDetailResponse> {
  return requestJson<PaperDetailResponse>(`/api/papers/${encodeURIComponent(paperId)}`);
}

export function deletePaper(paperId: string): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>(`/api/papers/${encodeURIComponent(paperId)}`, {
    method: 'DELETE',
  });
}

export function exportTranslationPack(paperId: string): Promise<ExportTranslationPackResponse> {
  return requestJson<ExportTranslationPackResponse>(
    `/api/papers/${encodeURIComponent(paperId)}/export-translation-pack`,
    { method: 'POST' },
  );
}

export function importTranslation(
  paperId: string,
  content: string,
  source = 'external_ai',
): Promise<ImportTranslationResponse> {
  return requestJson<ImportTranslationResponse>(
    `/api/papers/${encodeURIComponent(paperId)}/import-translation`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, source }),
    },
  );
}

export function importTranslationFile(
  paperId: string,
  file: File,
): Promise<ImportTranslationResponse> {
  const formData = new FormData();
  formData.append('file', file);
  return requestJson<ImportTranslationResponse>(
    `/api/papers/${encodeURIComponent(paperId)}/import-translation-file`,
    {
      method: 'POST',
      body: formData,
    },
  );
}

export function applySampleTranslation(paperId: string): Promise<ApplySampleTranslationResponse> {
  return requestJson<ApplySampleTranslationResponse>(
    `/api/papers/${encodeURIComponent(paperId)}/apply-sample-translation`,
    { method: 'POST' },
  );
}

export function mountTranslatedPdf(
  paperId: string,
  file: File,
): Promise<MountTranslatedPdfResponse> {
  const formData = new FormData();
  formData.append('file', file);
  return requestJson<MountTranslatedPdfResponse>(
    `/api/papers/${encodeURIComponent(paperId)}/mount-translated-pdf`,
    {
      method: 'POST',
      body: formData,
    },
  );
}

export function unmountTranslatedPdf(
  paperId: string,
): Promise<{ ok: boolean; paper: PaperSummary }> {
  return requestJson<{ ok: boolean; paper: PaperSummary }>(
    `/api/papers/${encodeURIComponent(paperId)}/mount-translated-pdf`,
    { method: 'DELETE' },
  );
}

export function patchSentence(
  paperId: string,
  seqId: string,
  payload: { translated_text?: string; is_revealed?: boolean },
): Promise<{ sentence: SentenceItem }> {
  return requestJson<{ sentence: SentenceItem }>(
    `/api/papers/${encodeURIComponent(paperId)}/sentences/${encodeURIComponent(seqId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
}

export function revealBatch(
  paperId: string,
  seqIds: string[],
  isRevealed: boolean,
): Promise<{ updated_count: number }> {
  const body = JSON.stringify({ seq_ids: seqIds, is_revealed: isRevealed });
  return requestJson<{ updated_count: number }>(
    `/api/papers/${encodeURIComponent(paperId)}/reveal-batch`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: body.length < 48000,
    },
  );
}

export function translateWithApi(
  paperId: string,
  payload: TranslateApiRequest,
): Promise<TranslateApiResponse> {
  return requestJson<TranslateApiResponse>(
    `/api/papers/${encodeURIComponent(paperId)}/translate-api`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
}

export interface TranslateStreamStartEvent {
  total_targets: number;
  skipped_noise: number;
  ordered_pages: number[];
}

export interface TranslateStreamBatchEvent {
  page_num: number;
  translations: Record<string, string>;
  updated_count: number;
  completed_targets: number;
  total_targets: number;
  failed_seq_ids: string[];
}

export interface TranslateStreamDoneEvent {
  updated_count: number;
  total_sentences: number;
  skipped_noise: number;
  failed_seq_ids: string[];
}

export interface TranslateStreamCallbacks {
  onStart?: (e: TranslateStreamStartEvent) => void;
  onBatch?: (e: TranslateStreamBatchEvent) => void;
  onDone?: (e: TranslateStreamDoneEvent) => void;
  onError?: (detail: string) => void;
}

function isAbortError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === 'AbortError') {
    return true;
  }
  return err instanceof Error && err.name === 'AbortError';
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === 'string');
}

function asNumberArray(value: unknown): number[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is number => typeof item === 'number' && Number.isFinite(item));
}

function asStringRecord(value: unknown): Record<string, string> {
  const rec = asRecord(value);
  if (!rec) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(rec)) {
    if (typeof v === 'string') {
      out[k] = v;
    }
  }
  return out;
}

export async function translateWithApiStream(
  paperId: string,
  body: TranslateApiRequest,
  callbacks: TranslateStreamCallbacks = {},
  signal?: AbortSignal,
): Promise<TranslateApiResponse> {
  let response: Response;
  try {
    response = await fetch(
      `/api/papers/${encodeURIComponent(paperId)}/translate-api/stream`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify(body),
        signal,
      },
    );
  } catch (err: unknown) {
    if (isAbortError(err) || signal?.aborted) {
      return {
        updated_count: 0,
        total_sentences: 0,
        failed_seq_ids: [],
        skipped_noise: 0,
      };
    }
    const reason = err instanceof Error ? err.message : '网络连接异常';
    throw new ApiError(0, `无法连接到 PaperLens 本地服务 (${reason})`, reason);
  }

  if (!response.ok) {
    const contentType = response.headers.get('content-type') ?? '';
    let parsed: unknown = null;
    if (contentType.includes('application/json')) {
      try {
        parsed = await response.json();
      } catch {
        parsed = null;
      }
    } else {
      try {
        const text = await response.text();
        parsed = text.length > 0 ? text : null;
      } catch {
        parsed = null;
      }
    }
    const detail = extractErrorDetail(parsed);
    const friendly = detail
      ? `请求失败 (${response.status})：${detail}`
      : `请求失败 (${response.status} ${response.statusText})`;
    throw new ApiError(response.status, friendly, detail);
  }

  let accumulatedUpdated = 0;
  let lastTotalSentences = 0;
  let lastSkippedNoise = 0;
  const failedSet = new Set<string>();
  let doneResult: TranslateApiResponse | null = null;
  let streamErrorDetail: string | null = null;
  let buffer = '';

  const handleDataLine = (rawJson: string): void => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      return;
    }
    const rec = asRecord(parsed);
    if (!rec || typeof rec.event !== 'string') {
      return;
    }
    if (rec.event === 'start') {
      const startEvent: TranslateStreamStartEvent = {
        total_targets: asNumber(rec.total_targets),
        skipped_noise: asNumber(rec.skipped_noise),
        ordered_pages: asNumberArray(rec.ordered_pages),
      };
      lastSkippedNoise = startEvent.skipped_noise;
      callbacks.onStart?.(startEvent);
      return;
    }
    if (rec.event === 'batch') {
      const batchEvent: TranslateStreamBatchEvent = {
        page_num: asNumber(rec.page_num),
        translations: asStringRecord(rec.translations),
        updated_count: asNumber(rec.updated_count),
        completed_targets: asNumber(rec.completed_targets),
        total_targets: asNumber(rec.total_targets),
        failed_seq_ids: asStringArray(rec.failed_seq_ids),
      };
      accumulatedUpdated += batchEvent.updated_count;
      for (const id of batchEvent.failed_seq_ids) {
        failedSet.add(id);
      }
      callbacks.onBatch?.(batchEvent);
      return;
    }
    if (rec.event === 'done') {
      const doneEvent: TranslateStreamDoneEvent = {
        updated_count: asNumber(rec.updated_count, accumulatedUpdated),
        total_sentences: asNumber(rec.total_sentences),
        skipped_noise: asNumber(rec.skipped_noise, lastSkippedNoise),
        failed_seq_ids: asStringArray(rec.failed_seq_ids),
      };
      lastTotalSentences = doneEvent.total_sentences;
      lastSkippedNoise = doneEvent.skipped_noise;
      doneResult = {
        updated_count: doneEvent.updated_count,
        total_sentences: doneEvent.total_sentences,
        failed_seq_ids: doneEvent.failed_seq_ids,
        skipped_noise: doneEvent.skipped_noise,
      };
      callbacks.onDone?.(doneEvent);
      return;
    }
    if (rec.event === 'error') {
      const detail =
        typeof rec.detail === 'string' && rec.detail.trim()
          ? rec.detail.trim()
          : '流式翻译发生错误';
      streamErrorDetail = detail;
      callbacks.onError?.(detail);
    }
  };

  const processBuffer = (flushAll: boolean): void => {
    const lines = buffer.split('\n');
    buffer = flushAll ? '' : (lines.pop() ?? '');
    for (const rawLine of lines) {
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      if (!line || line.startsWith(':')) {
        continue;
      }
      if (line.startsWith('data:')) {
        const dataText = line.slice(5).trim();
        if (dataText) {
          handleDataLine(dataText);
        }
      }
    }
  };

  if (!response.body) {
    try {
      buffer = await response.text();
      processBuffer(true);
    } catch (err: unknown) {
      if (isAbortError(err) || signal?.aborted) {
        return {
          updated_count: accumulatedUpdated,
          total_sentences: lastTotalSentences,
          failed_seq_ids: Array.from(failedSet),
          skipped_noise: lastSkippedNoise,
        };
      }
      throw err;
    }
    if (streamErrorDetail) {
      throw new ApiError(502, streamErrorDetail, streamErrorDetail);
    }
    return (
      doneResult ?? {
        updated_count: accumulatedUpdated,
        total_sentences: lastTotalSentences,
        failed_seq_ids: Array.from(failedSet),
        skipped_noise: lastSkippedNoise,
      }
    );
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let readerDone = false;

  try {
    while (true) {
      if (signal?.aborted) {
        break;
      }
      const { value, done } = await reader.read();
      if (done) {
        readerDone = true;
        buffer += decoder.decode();
        processBuffer(true);
        break;
      }
      if (value) {
        buffer += decoder.decode(value, { stream: true });
        processBuffer(false);
        if (streamErrorDetail) {
          break;
        }
      }
    }
  } catch (err: unknown) {
    if (isAbortError(err) || signal?.aborted) {
      return {
        updated_count: accumulatedUpdated,
        total_sentences: lastTotalSentences,
        failed_seq_ids: Array.from(failedSet),
        skipped_noise: lastSkippedNoise,
      };
    }
    throw err;
  } finally {
    if (!readerDone) {
      try {
        await reader.cancel();
      } catch {
        // Ignore stream cancellation error
      }
    }
    try {
      reader.releaseLock();
    } catch {
      // Ignore already released reader lock
    }
  }

  if (streamErrorDetail) {
    throw new ApiError(502, streamErrorDetail, streamErrorDetail);
  }

  return (
    doneResult ?? {
      updated_count: accumulatedUpdated,
      total_sentences: lastTotalSentences,
      failed_seq_ids: Array.from(failedSet),
      skipped_noise: lastSkippedNoise,
    }
  );
}

export function getExchangeStatus(paperId: string): Promise<ExchangeStatusResponse> {
  return requestJson<ExchangeStatusResponse>(
    `/api/papers/${encodeURIComponent(paperId)}/exchange-status`,
  );
}

export function generateSentenceGloss(
  paperId: string,
  seqId: string,
  payload: GlossRequestPayload = {},
): Promise<GlossResponse> {
  return requestJson<GlossResponse>(
    `/api/papers/${encodeURIComponent(paperId)}/sentences/${encodeURIComponent(seqId)}/gloss`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
}

export function updateSentenceGloss(
  paperId: string,
  seqId: string,
  tokens: WordGlossToken[],
): Promise<GlossResponse> {
  return requestJson<GlossResponse>(
    `/api/papers/${encodeURIComponent(paperId)}/sentences/${encodeURIComponent(seqId)}/gloss`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tokens }),
    },
  );
}

export function saveNote(paperId: string, contentMd: string, expected?: string): Promise<{ note: NoteItem }> {
  return requestJson<{ note: NoteItem }>(`/api/papers/${encodeURIComponent(paperId)}/note`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content_md: contentMd, expected_updated_at: expected }),
    keepalive: new Blob([contentMd]).size < 43000,
  });
}

export function appendNote(paperId: string, entry: string, operationId: string) {
  return requestJson<{ note: NoteItem }>(`/api/papers/${encodeURIComponent(paperId)}/note/append`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entry_md: entry, operation_id: operationId }),
    keepalive: new Blob([entry]).size < 43000,
  });
}

export function readNote(paperId: string) {
  return requestJson<{ note: NoteItem }>(`/api/papers/${encodeURIComponent(paperId)}/note`);
}

export function getZoteroStatus(): Promise<ZoteroStatusResponse> {
  return requestJson<ZoteroStatusResponse>('/api/zotero/status');
}

export function importZoteroLocal(zoteroDir?: string | null): Promise<ZoteroImportResponse> {
  return requestJson<ZoteroImportResponse>('/api/zotero/import-local', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ zotero_dir: zoteroDir ?? null }),
  });
}

export function getLanInfo(): Promise<LanInfoResponse> {
  return requestJson<LanInfoResponse>('/api/network/lan-info');
}

export function getOfflineHtmlExportUrl(paperId: string): string {
  return `/api/papers/${encodeURIComponent(paperId)}/export-offline-html`;
}

export function syncNoteToZotero(
  paperId: string,
  payload: SyncNoteZoteroRequest,
): Promise<SyncNoteZoteroResponse> {
  return requestJson<SyncNoteZoteroResponse>(
    `/api/papers/${encodeURIComponent(paperId)}/sync-note-zotero`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
}

export function getPaperPageWords(paperId: string, pageNum: number): Promise<PageWordsResponse> {
  return requestJson<PageWordsResponse>(
    `/api/papers/${encodeURIComponent(paperId)}/page-words?page=${encodeURIComponent(String(pageNum))}`,
  );
}

export function alignPaperPageWords(
  paperId: string,
  payload: AlignPageWordsRequest,
): Promise<PageWordsResponse> {
  return requestJson<PageWordsResponse>(
    `/api/papers/${encodeURIComponent(paperId)}/align-page-words`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
}

export function generateAiNoteSummary(
  paperId: string,
  payload: AiNoteSummaryRequest,
): Promise<AiNoteSummaryResponse> {
  return requestJson<AiNoteSummaryResponse>(
    `/api/papers/${encodeURIComponent(paperId)}/ai-note-summary`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
}

export function enrichPaperWords(
  paperId: string,
  payload: EnrichWordsRequest,
): Promise<EnrichWordsResponse> {
  return requestJson<EnrichWordsResponse>(
    `/api/papers/${encodeURIComponent(paperId)}/enrich-words`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
}

export function getReadingState(paperId: string): Promise<ReadingStateItem> {
  return requestJson<ReadingStateItem>(
    `/api/papers/${encodeURIComponent(paperId)}/reading-state`,
  );
}

export function updateReadingState(
  paperId: string,
  payload: ReadingStateUpdateRequest,
  keepalive = false,
): Promise<ReadingStateItem> {
  return requestJson<ReadingStateItem>(
    `/api/papers/${encodeURIComponent(paperId)}/reading-state`,
    {
      method: 'PUT',
      keepalive,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  );
}

export function getPaperOutline(paperId: string): Promise<PaperOutlineResponse> {
  return requestJson<PaperOutlineResponse>(
    `/api/papers/${encodeURIComponent(paperId)}/outline`,
  );
}

export function getPaperReferences(paperId: string): Promise<PaperReferencesResponse> {
  return requestJson<PaperReferencesResponse>(
    `/api/papers/${encodeURIComponent(paperId)}/references`,
  );
}

export function getPaperSymbols(paperId: string): Promise<PaperSymbolsResponse> {
  return requestJson<PaperSymbolsResponse>(
    `/api/papers/${encodeURIComponent(paperId)}/symbols`,
  );
}

export function getPaperSentenceRects(
  paperId: string,
  pageNum: number,
): Promise<PageSentenceRectsResponse> {
  return requestJson<PageSentenceRectsResponse>(
    `/api/papers/${encodeURIComponent(paperId)}/sentence-rects?page=${encodeURIComponent(String(pageNum))}`,
  );
}

export async function getPaperDigest(paperId: string): Promise<PaperDigestResponse> {
  return requestJson<PaperDigestResponse>(
    `/api/papers/${encodeURIComponent(paperId)}/digest`,
  );
}

export async function generatePaperDigest(
  paperId: string,
  body: PaperDigestRequest,
): Promise<PaperDigestResponse> {
  return requestJson<PaperDigestResponse>(
    `/api/papers/${encodeURIComponent(paperId)}/digest`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  );
}

export async function exportPaperArchive(
  paperId: string,
): Promise<PaperArchiveExportResponse> {
  return requestJson<PaperArchiveExportResponse>(
    `/api/papers/${encodeURIComponent(paperId)}/export-archive`,
  );
}
