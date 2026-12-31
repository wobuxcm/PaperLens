import type {
  ChatAttachmentDraft,
  ChatContextMode,
  ChatLocalFileDraft,
  ChatMessageItem,
  ChatTokenUsage,
} from './api';

const BASE_SYSTEM_AND_TOOLS_TOKENS = 1150;
const IMAGE_ESTIMATE_TOKENS = 1200;
const FULL_PAPER_CHAR_CAP = 78_000;
const FOCUSED_PAPER_CHAR_CAP = 46_000;
const REF_PAPERS_TOTAL_CHAR_CAP = 12_000;

export type ContextUsageLevel = 'normal' | 'warn' | 'danger';

export interface ContextUsageBreakdown {
  systemAndTools: number;
  readerProfile: number;
  paperBody: number;
  summary: number;
  activeHistory: number;
  pendingDraft: number;
}

export interface ContextUsageSummary {
  usedTokens: number;
  windowTokens: number;
  percent: number;
  level: ContextUsageLevel;
  isMeasured: boolean;
  measuredPromptTokens: number | null;
  measuredCompletionTokens: number | null;
  breakdown: ContextUsageBreakdown;
}

export function getModelContextWindow(modelName: string): number {
  const m = (modelName || '').trim().toLowerCase();
  if (!m) return 128_000;
  if (m.includes('qwen-long') || m.includes('gemini')) {
    return 1_000_000;
  }
  if (m.includes('claude')) {
    return 200_000;
  }
  if (m.includes('qwen3.5') || m.includes('qwen3.8') || m.includes('qwen3')) {
    return 128_000;
  }
  if (m.includes('deepseek')) {
    return 128_000;
  }
  if (m.includes('gpt-4o') || m.includes('gpt-4.1') || /^o[134]/.test(m)) {
    return 128_000;
  }
  return 128_000;
}

export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk += 1;
    } else {
      other += 1;
    }
  }
  return Math.ceil(cjk * 0.65 + other * 0.28);
}

export function formatTokenCount(tokens: number): string {
  const safe = Math.max(0, Math.round(tokens));
  if (safe >= 1_000_000) {
    const m = safe / 1_000_000;
    return `${m >= 10 ? m.toFixed(0) : m.toFixed(1)}M`;
  }
  if (safe >= 1000) {
    const k = safe / 1000;
    return `${k >= 100 ? k.toFixed(0) : k.toFixed(1)}k`;
  }
  return String(safe);
}

export function computeContextUsageSummary(params: {
  modelName: string;
  paperCharCount: number;
  pageCount: number;
  contextMode: ChatContextMode;
  readerProfile: string;
  messages: ChatMessageItem[];
  inputText: string;
  pendingAttachments: ChatAttachmentDraft[];
  selectedRefPaperCount: number;
  pendingLocalFiles: ChatLocalFileDraft[];
  measuredUsage: ChatTokenUsage | null;
}): ContextUsageSummary {
  const windowTokens = getModelContextWindow(params.modelName);

  const paperCap =
    params.contextMode === 'focused' ? FOCUSED_PAPER_CHAR_CAP : FULL_PAPER_CHAR_CAP;
  const paperBody =
    params.paperCharCount > 0
      ? Math.ceil(Math.min(params.paperCharCount, paperCap) * 0.3)
      : Math.max(600, Math.min(28_000, params.pageCount * 850));

  const readerProfileTokens = estimateTextTokens(params.readerProfile);

  let lastSummaryIdx = -1;
  for (let i = params.messages.length - 1; i >= 0; i -= 1) {
    if (params.messages[i]?.role === 'summary') {
      lastSummaryIdx = i;
      break;
    }
  }

  const summaryTokens =
    lastSummaryIdx >= 0 ? estimateTextTokens(params.messages[lastSummaryIdx]?.content ?? '') : 0;

  let activeHistory = 0;
  for (let i = lastSummaryIdx + 1; i < params.messages.length; i += 1) {
    const msg = params.messages[i];
    if (!msg) continue;
    if (msg.role === 'user' || msg.role === 'assistant') {
      activeHistory += estimateTextTokens(msg.content) + 12;
      for (const att of msg.attachments) {
        if (att.quote_text) {
          activeHistory += estimateTextTokens(att.quote_text);
        }
      }
    }
  }

  let pendingDraft = estimateTextTokens(params.inputText);
  for (const att of params.pendingAttachments) {
    if (att.quote_text) {
      pendingDraft += estimateTextTokens(att.quote_text);
    }
    if (att.image_data_url || att.bbox) {
      pendingDraft += IMAGE_ESTIMATE_TOKENS;
    }
  }
  if (params.selectedRefPaperCount > 0) {
    const refChars = Math.min(REF_PAPERS_TOTAL_CHAR_CAP, params.selectedRefPaperCount * 4500);
    pendingDraft += Math.ceil(refChars * 0.3);
  }
  for (const lf of params.pendingLocalFiles) {
    pendingDraft += estimateTextTokens(lf.content_text);
  }

  const estimatedBase =
    BASE_SYSTEM_AND_TOOLS_TOKENS +
    readerProfileTokens +
    paperBody +
    summaryTokens +
    activeHistory;

  const hasMeasured =
    params.measuredUsage !== null &&
    (params.measuredUsage.total_tokens > 0 || params.measuredUsage.prompt_tokens > 0);

  const measuredBase = hasMeasured && params.measuredUsage
    ? Math.max(
        params.measuredUsage.total_tokens,
        params.measuredUsage.prompt_tokens + params.measuredUsage.completion_tokens,
      )
    : 0;

  const usedTokens = hasMeasured ? measuredBase + pendingDraft : estimatedBase + pendingDraft;
  const rawPct = windowTokens > 0 ? (usedTokens / windowTokens) * 100 : 0;
  const percent = Math.min(100, Math.max(0, Math.round(rawPct)));
  const level: ContextUsageLevel =
    percent >= 75 ? 'danger' : percent >= 50 ? 'warn' : 'normal';

  return {
    usedTokens,
    windowTokens,
    percent,
    level,
    isMeasured: hasMeasured,
    measuredPromptTokens: hasMeasured ? params.measuredUsage?.prompt_tokens ?? null : null,
    measuredCompletionTokens: hasMeasured ? params.measuredUsage?.completion_tokens ?? null : null,
    breakdown: {
      systemAndTools: BASE_SYSTEM_AND_TOOLS_TOKENS,
      readerProfile: readerProfileTokens,
      paperBody,
      summary: summaryTokens,
      activeHistory,
      pendingDraft,
    },
  };
}
