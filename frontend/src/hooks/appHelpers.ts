import {
  bulkDeleteInkStrokes,
  createInkStrokes,
  deleteInkStroke,
  type InkStrokeCreateInput,
  type InkStrokeItem,
} from '../research/api';
import type { BlockItem, PageSize, SentenceItem } from '../types/paper';

export type NotesPanelTab = 'digest' | 'cards' | 'highlights' | 'edit' | 'preview';

export type InkHistoryEntry =
  | { kind: 'add'; strokes: InkStrokeItem[] }
  | { kind: 'remove'; strokes: InkStrokeItem[] }
  | { kind: 'update'; before: InkStrokeItem[]; after: InkStrokeItem[] };

export const MAX_INK_HISTORY = 60;

export function replaceInkStrokesById(
  existing: InkStrokeItem[],
  replacements: InkStrokeItem[],
): InkStrokeItem[] {
  if (replacements.length === 0) {
    return existing;
  }
  const byId = new Map(replacements.map((s) => [s.id, s]));
  return existing.map((s) => byId.get(s.id) ?? s);
}

export function toInkCreateInput(stroke: InkStrokeItem): InkStrokeCreateInput {
  return {
    id: stroke.id,
    page_num: stroke.page_num,
    layer: stroke.layer,
    tool: stroke.tool,
    color: stroke.color,
    width: stroke.width,
    opacity: stroke.opacity,
    points: stroke.points,
    bbox: stroke.bbox,
  };
}

export function mergeInkStrokesOrdered(
  existing: InkStrokeItem[],
  toRestore: InkStrokeItem[],
): InkStrokeItem[] {
  const existingIds = new Set(existing.map((s) => s.id));
  const additions = toRestore.filter((s) => !existingIds.has(s.id));
  if (additions.length === 0) {
    return existing;
  }
  return [...existing, ...additions].sort((a, b) => a.created_at.localeCompare(b.created_at));
}

export async function persistCreateInkStrokesChunked(
  paperId: string,
  items: InkStrokeCreateInput[],
): Promise<InkStrokeItem[]> {
  const created: InkStrokeItem[] = [];
  for (let i = 0; i < items.length; i += 100) {
    const chunk = items.slice(i, i + 100);
    const res = await createInkStrokes(paperId, chunk);
    created.push(...res);
  }
  return created;
}

export async function persistDeleteInkStrokesByIds(
  paperId: string,
  strokeIds: string[],
): Promise<void> {
  if (strokeIds.length === 0) {
    return;
  }
  if (strokeIds.length === 1 && strokeIds[0]) {
    await deleteInkStroke(paperId, strokeIds[0]);
    return;
  }
  for (let i = 0; i < strokeIds.length; i += 500) {
    await bulkDeleteInkStrokes(paperId, { stroke_ids: strokeIds.slice(i, i + 500) });
  }
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand below
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}

export function isTypingElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable;
}

export const SELECTED_PAPER_STORAGE_KEY = 'paperlens_selected_paper_id';

export function readInitialCandidatePaperId(): string | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const fromQuery = params.get('paper')?.trim();
    if (fromQuery) {
      return fromQuery;
    }
  } catch {
    // Ignore malformed query string
  }
  try {
    const fromSession = window.sessionStorage.getItem(SELECTED_PAPER_STORAGE_KEY)?.trim();
    if (fromSession) {
      return fromSession;
    }
  } catch {
    // Ignore restricted sessionStorage
  }
  return null;
}

export function syncPaperSelectionToBrowser(paperId: string | null): void {
  try {
    if (paperId) {
      window.sessionStorage.setItem(SELECTED_PAPER_STORAGE_KEY, paperId);
    } else {
      window.sessionStorage.removeItem(SELECTED_PAPER_STORAGE_KEY);
    }
  } catch {
    // Ignore storage failures
  }
  try {
    const url = new URL(window.location.href);
    if (paperId) {
      url.searchParams.set('paper', paperId);
    } else {
      url.searchParams.delete('paper');
    }
    window.history.replaceState(null, '', url.toString());
  } catch {
    // Ignore history API failures
  }
}

export function extractFallbackExcerptForBox(
  pageNum: number,
  bbox: [number, number, number, number],
  pageSizes: Record<string, PageSize>,
  blocks: BlockItem[],
  sentences: SentenceItem[],
): {
  sourceText: string;
  translatedText: string;
  blockId: string | null;
  seqId: string | undefined;
} {
  const size = pageSizes[String(pageNum)];
  if (!size || size.width <= 0 || size.height <= 0) {
    return { sourceText: '', translatedText: '', blockId: null, seqId: undefined };
  }
  const [x0, y0, x1, y1] = bbox;
  const matched = blocks
    .filter((b) => b.page_num === pageNum && b.block_type !== 'figure')
    .filter((b) => {
      const bx0 = b.bbox[0] / size.width;
      const by0 = b.bbox[1] / size.height;
      const bx1 = b.bbox[2] / size.width;
      const by1 = b.bbox[3] / size.height;
      return Math.min(x1, bx1) > Math.max(x0, bx0) && Math.min(y1, by1) > Math.max(y0, by0);
    })
    .sort((a, b) => a.block_index - b.block_index);
  const matchedBlockIds = new Set(matched.map((b) => b.id));
  const matchedSentences = sentences.filter((s) => matchedBlockIds.has(s.block_id));
  const rawSource =
    matchedSentences
      .map((s) => s.source_text.trim())
      .filter((t) => t.length > 0)
      .join(' ') ||
    matched
      .map((b) => b.source_text.trim())
      .filter((t) => t.length > 0)
      .join(' ');
  const cleanSource = rawSource.replace(/\s+/g, ' ').trim();
  const cleanTranslated = matchedSentences
    .map((s) => (s.translated_text ?? '').trim())
    .filter((t) => t.length > 0)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return {
    sourceText: cleanSource.length > 800 ? `${cleanSource.slice(0, 799).trimEnd()}…` : cleanSource,
    translatedText:
      cleanTranslated.length > 800
        ? `${cleanTranslated.slice(0, 799).trimEnd()}…`
        : cleanTranslated,
    blockId: matched[0]?.id ?? null,
    seqId: matchedSentences[0]?.seq_id,
  };
}
