import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  AskHistoryItem,
  Box,
  HighlightColor,
  HighlightCreateInput,
  HighlightItem,
  HighlightPatchInput,
  Hit,
  InkLayer,
  InkStrokeCreateInput,
  InkStrokeItem,
} from '../research/api';
import { AskAnchorsLayer } from '../research/AskAnchors';
import {
  HIGHLIGHT_COLORS,
  HIGHLIGHT_COLOR_ORDER,
  HighlightPopover,
  PdfHighlightOverlay,
} from '../research/Highlights';
import { termKey } from '../research/useVocabulary';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  AlertCircle,
  ArrowLeftRight,
  BookOpen,
  Crop,
  Highlighter,
  Languages,
  Layers,
  Loader2,
  Maximize2,
  Pin,
  RefreshCw,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { alignPaperPageWords, getPaperPageWords } from '../api/client';
import type {
  AlignPageWordsRequest,
  ApiSettings,
  BlockItem,
  EquationRefItem,
  PageAlignmentMode,
  PageJumpRequest,
  PageSize,
  PaperReferencesResponse,
  PaperSummary,
  PdfWordItem,
  PinnedReferenceItem,
  QuickNoteDraft,
  ReadingMode,
  SentenceItem,
  ServerLlmStatus,
  WordGlossToken,
} from '../types/paper';
import { PdfReferenceLayer, type ReferenceEvents } from './PdfReferenceLayer';
import { WordGlossBar } from './WordGlossBar';
import {
  InkPageOverlay,
  type InkActiveTool,
  type InkInputMode,
  type InkLassoActionPayload,
  type InkLassoActionType,
} from './InkPageOverlay';
import {
  InkFloatingToolbar,
  resolveInkStrokeStyle,
  type InkWidthPreset,
} from './InkFloatingToolbar';
import { PageScratchpadPanel } from './PageScratchpadPanel';
import { PenScrollAssistFab } from './PenScrollAssistFab';
import { scrollTarget } from '../utils/scrollTarget';
import { applyTouchSpotlightOffset } from '../utils/spotlightOffset';
import { computePdfHorizontalCrop, type PageCropBox } from '../utils/bilingualSync';
import { LongPressRing, useLongPress } from '../utils/useLongPress';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
const localPdfResources = {
  cMapUrl: '/pdfjs/cmaps/', cMapPacked: true,
  standardFontDataUrl: '/pdfjs/standard_fonts/',
  wasmUrl: '/pdfjs/wasm/', iccUrl: '/pdfjs/iccs/',
};

interface PdfOverlayViewProps {
  paper: PaperSummary;
  blocks: BlockItem[];
  sentences: SentenceItem[];
  pageSizes: Record<string, PageSize>;
  mode: ReadingMode;
  spotlightRadius: number;
  resetNonce: number;
  loadingGlossSeqIds: Set<string>;
  llmStatus: ServerLlmStatus | null;
  selectedServerModel: string;
  apiSettings: ApiSettings;
  jumpToPageRequest?: PageJumpRequest | null;
  initialScratchedWordIds?: string[];
  mastered: ReadonlySet<string>;
  recordWords: (id: string, hits: Hit[]) => void;
  referenceEvents: ReferenceEvents;
  initialPageNum?: number;
  references?: PaperReferencesResponse | null;
  pinnedIds?: Set<string>;
  onModeChange: (nextMode: ReadingMode) => void;
  onScratchedWordsCountChange: (count: number) => void;
  onScratchedWordIdsChange?: (ids: string[], paperId?: string) => void;
  onCurrentPageChange?: (pageNum: number) => void;
  onTogglePinReference?: (item: PinnedReferenceItem) => void;
  onRequestGloss: (seqIds: string[]) => Promise<void>;
  onSaveGlossTokens: (seqId: string, tokens: WordGlossToken[]) => Promise<void>;
  onRefreshGloss: (seqId: string) => Promise<void>;
  onAddToNotes: (sentence: SentenceItem, includeGloss: boolean) => void;
  onOpenQuickNote: (draft: QuickNoteDraft) => void;
  onAskEquation: (item: EquationRefItem) => void;
  askHistory?: AskHistoryItem[];
  onOpenAskHistoryItem?: (item: AskHistoryItem) => void;
  onDeleteAskHistoryItem?: (item: AskHistoryItem) => void;
  highlights?: HighlightItem[];
  focusedHighlight?: { id: string; pageNum: number; nonce: number } | null;
  onCreateHighlight?: (input: HighlightCreateInput) => Promise<HighlightItem | null>;
  onUpdateHighlight?: (id: string, patch: HighlightPatchInput) => Promise<HighlightItem | null>;
  onDeleteHighlight?: (id: string) => Promise<void>;
  onAppendHighlightToNote?: (highlight: HighlightItem) => void;
  cropMargins?: boolean;
  onToggleCropMargins?: () => void;
  inkStrokes?: InkStrokeItem[];
  inkTool?: InkActiveTool;
  inkPenColor?: string;
  inkHighlighterColor?: string;
  inkWidthPreset?: InkWidthPreset;
  inkInputMode?: InkInputMode;
  penScrollHold?: boolean;
  hasScrolledDuringHoldRef?: React.MutableRefObject<boolean>;
  inkStraightenHighlighter?: boolean;
  inkVisible?: boolean;
  inkToolbarCollapsed?: boolean;
  scratchpadOpen?: boolean;
  canUndoInk?: boolean;
  canRedoInk?: boolean;
  showInkTouchFallbackHint?: boolean;
  onInkToolChange?: (tool: InkActiveTool) => void;
  onInkPenColorChange?: (color: string) => void;
  onInkHighlighterColorChange?: (color: string) => void;
  onInkWidthPresetChange?: (preset: InkWidthPreset) => void;
  onInkInputModeChange?: (mode: InkInputMode) => void;
  onPenScrollHoldChange?: (holding: boolean) => void;
  onTogglePenScrollLock?: () => void;
  onPenScrollGesture?: () => void;
  onInkStraightenHighlighterChange?: (enabled: boolean) => void;
  onToggleInkVisible?: () => void;
  onInkToolbarCollapsedChange?: (collapsed: boolean) => void;
  onToggleScratchpad?: () => void;
  onSetScratchpadOpen?: (open: boolean) => void;
  onCommitInkStroke?: (stroke: InkStrokeCreateInput) => void;
  onDeleteInkStroke?: (strokeId: string) => void;
  onUpdateInkStrokes?: (nextStrokes: InkStrokeItem[], prevStrokes: InkStrokeItem[]) => void;
  onDeleteInkStrokes?: (strokeIds: string[]) => void;
  onClearInkPage?: (pageNum: number, layer: InkLayer) => void;
  onClearAllInk?: (layer?: InkLayer) => void;
  onUndoInk?: () => void;
  onRedoInk?: () => void;
  onLassoAction?: (
    action: InkLassoActionType,
    payload: InkLassoActionPayload,
    extractedText?: string,
    extractedMeta?: {
      translatedText?: string;
      blockId?: string | null;
      seqId?: string;
    },
  ) => void;
  onAskScratchpad?: (pageNum: number, dataUrl: string) => void;
  onSaveScratchpadToNote?: (pageNum: number, dataUrl: string) => void;
  onInkTouchFallbackHint?: () => void;
  onDismissInkTouchFallbackHint?: () => void;
}

interface OverlayBlockData {
  block: BlockItem;
  sentences: SentenceItem[];
  seqIds: string[];
  normLeft: number;
  normTop: number;
  normWidth: number;
  normHeight: number;
}

interface PdfPageLayerProps {
  paperId: string;
  referenceEvents: ReferenceEvents;
  references?: PaperReferencesResponse | null;
  pageNum: number;
  originalPdf: PDFDocumentProxy;
  translatedPdf: PDFDocumentProxy | null;
  useMountedPdf: boolean;
  scale: number;
  pageSize: PageSize;
  cropBox?: PageCropBox;
  overlayBlocks: OverlayBlockData[];
  dragSelectedBlockIds: Set<string>;
  highlightedBlockId: string | null;
  activeGlossBlockId: string | null;
  activeGlossSeqId: string | null;
  loadingGlossSeqIds: Set<string>;
  resetNonce: number;
  registerPageEl: (pageNum: number, el: HTMLDivElement | null) => void;
  registerWordCanvasEl: (pageNum: number, el: HTMLCanvasElement | null) => void;
  registerTopCanvasEl: (pageNum: number, el: HTMLCanvasElement | null) => void;
  registerBlockEl: (blockId: string, el: HTMLDivElement | null) => void;
  onPageVisible: (pageNum: number) => void;
  onPageHidden: (pageNum: number) => void;
  restoreMountedMarks: (pageNum: number, canvas: HTMLCanvasElement) => void;
  onWordCanvasResized: (pageNum: number) => void;
  onSelectGlossSeq: (seqId: string) => void;
  onCloseGlossCard: () => void;
  onSaveGlossTokens: (seqId: string, tokens: WordGlossToken[]) => Promise<void>;
  onRefreshGloss: (seqId: string) => Promise<void>;
  onAddToNotes: (sentence: SentenceItem, includeGloss: boolean) => void;
  pageHighlights: HighlightItem[];
  pulsingHighlightId: string | null;
  selectedHighlightId: string | null;
  highlightPreviewRect: Box | null;
  highlightPreviewColor: HighlightColor;
  highlightInteractive: boolean;
  onSelectHighlight: (highlight: HighlightItem, anchorRect: DOMRect) => void;
  pageAskHistory: AskHistoryItem[];
  askInkActive: boolean;
  onOpenAskHistoryItem?: (item: AskHistoryItem) => void;
  onDeleteAskHistoryItem?: (item: AskHistoryItem) => void;
  pageInkStrokes: InkStrokeItem[];
  inkTool: InkActiveTool;
  inkColor: string;
  inkWidth: number;
  inkOpacity: number;
  inkInputMode: InkInputMode;
  penScrollHold: boolean;
  inkStraightenHighlighter: boolean;
  inkVisible: boolean;
  onCommitInkStroke?: (stroke: InkStrokeCreateInput) => void;
  onDeleteInkStroke?: (strokeId: string) => void;
  onLassoAction?: (action: InkLassoActionType, payload: InkLassoActionPayload) => void;
  onInkTouchFallbackHint?: () => void;
  onPenScrollGesture?: () => void;
}

const PDF_SCRATCHED_WORDS_PREFIX = 'paperlens_pdf_scratched_words_v1_';
const PDF_AUTO_ALIGN_KEY = 'paperlens_pdf_auto_align_v1';

function loadAutoAlignPref(): boolean {
  try {
    const raw = window.localStorage.getItem(PDF_AUTO_ALIGN_KEY);
    if (raw === 'false') {
      return false;
    }
    if (raw === 'true') {
      return true;
    }
  } catch {
    // Ignore storage failures cleanly
  }
  return true;
}

function saveAutoAlignPref(enabled: boolean): void {
  try {
    window.localStorage.setItem(PDF_AUTO_ALIGN_KEY, String(enabled));
  } catch {
    // Ignore storage failures cleanly
  }
}

function loadScratchedWordIds(paperId: string): Set<string> {
  try {
    const raw = window.localStorage.getItem(`${PDF_SCRATCHED_WORDS_PREFIX}${paperId}`);
    if (!raw) {
      return new Set();
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return new Set();
    }
    return new Set(parsed.filter((item): item is string => typeof item === 'string'));
  } catch {
    return new Set();
  }
}

function persistScratchedWordIds(paperId: string, ids: Set<string>): void {
  try {
    const key = `${PDF_SCRATCHED_WORDS_PREFIX}${paperId}`;
    if (ids.size === 0) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(Array.from(ids)));
    }
  } catch {
    // Ignore storage failures cleanly
  }
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  return Boolean(
    target.closest(
      'button, input, textarea, select, a, label, [data-no-canvas-pointer="true"]',
    ),
  );
}

function findBlockIdFromTarget(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) {
    return null;
  }
  const hit = target.closest('[data-pdf-block-id]');
  return hit?.getAttribute('data-pdf-block-id') ?? null;
}

function circleIntersectsRect(
  cx: number,
  cy: number,
  radius: number,
  rect: DOMRect,
): boolean {
  const nearestX = Math.max(rect.left, Math.min(cx, rect.right));
  const nearestY = Math.max(rect.top, Math.min(cy, rect.bottom));
  const dx = cx - nearestX;
  const dy = cy - nearestY;
  return dx * dx + dy * dy <= radius * radius;
}

function getVisiblePageRect(stageEl: HTMLDivElement, stageRect: DOMRect): DOMRect {
  const cropParent = stageEl.parentElement;
  if (cropParent && cropParent.classList.contains('pdf-page-crop')) {
    return cropParent.getBoundingClientRect();
  }
  return stageRect;
}

function squaredDistToBox(
  px: number,
  py: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): number {
  const nx = Math.max(x0, Math.min(px, x1));
  const ny = Math.max(y0, Math.min(py, y1));
  const dx = px - nx;
  const dy = py - ny;
  return dx * dx + dy * dy;
}

interface PageSpotlightPointer {
  lx: number;
  ly: number;
  radius: number;
}

interface PageAlignedCache {
  wordsRef: PdfWordItem[];
  pixelWidth: number;
  pixelHeight: number;
  cssWidth: number;
  cssHeight: number;
  scale: number;
  blurPx: number;
  sharpCanvas: HTMLCanvasElement;
  blurredCanvas: HTMLCanvasElement;
}

const FONT_FAMILY_ZH = '"PingFang SC", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif';

function computeVeilBlurCssPx(radius: number): number {
  return Math.max(1.55, Math.min(2.25, 1.55 + (radius - 12) * 0.004));
}

function findHoveredWordAt(
  words: PdfWordItem[],
  px: number,
  py: number,
  pageW: number,
  pageH: number,
): PdfWordItem | null {
  for (const w of words) {
    if (!w.zh) {
      continue;
    }
    const x0 = w.x0 * pageW;
    const y0 = w.y0 * pageH;
    const x1 = w.x1 * pageW;
    const y1 = w.y1 * pageH;
    if (px >= x0 - 1.5 && px <= x1 + 1.5 && py >= y0 - 1.5 && py <= y1 + 1.5) {
      return w;
    }
  }
  return null;
}

function findHitWordIds(
  words: PdfWordItem[],
  px: number,
  py: number,
  pageW: number,
  pageH: number,
  radius: number,
  singleWordThreshold: number,
): Set<string> {
  const result = new Set<string>();
  if (words.length === 0 || pageW <= 0 || pageH <= 0) {
    return result;
  }

  // Precision single-word mode: avoid bleeding into adjacent lines (which are only ~2-3px apart)
  if (radius <= singleWordThreshold) {
    // 1. Exact containment check first (0px vertical bleed, 1px horizontal forgiveness)
    for (const w of words) {
      if (!w.zh) {
        continue;
      }
      const x0 = w.x0 * pageW;
      const y0 = w.y0 * pageH;
      const x1 = w.x1 * pageW;
      const y1 = w.y1 * pageH;
      if (px >= x0 - 1 && px <= x1 + 1 && py >= y0 && py <= y1) {
        result.add(w.id);
        return result;
      }
    }

    // 2. Otherwise pick the single closest word within radius
    const maxDistSq = radius * radius;
    let bestId: string | null = null;
    let bestDistSq = maxDistSq;
    for (const w of words) {
      if (!w.zh) {
        continue;
      }
      const dSq = squaredDistToBox(
        px,
        py,
        w.x0 * pageW,
        w.y0 * pageH,
        w.x1 * pageW,
        w.y1 * pageH,
      );
      if (dSq <= bestDistSq) {
        bestDistSq = dSq;
        bestId = w.id;
      }
    }
    if (bestId) {
      result.add(bestId);
    }
    return result;
  }

  // Multi-word area mode: test against each word's vertical core (shrunk 18% top/bottom)
  // so grazing an adjacent line by 1px does not flash unrelated words
  const radiusSq = radius * radius;
  for (const w of words) {
    if (!w.zh) {
      continue;
    }
    const x0 = w.x0 * pageW;
    const y0 = w.y0 * pageH;
    const x1 = w.x1 * pageW;
    const y1 = w.y1 * pageH;
    const padY = (y1 - y0) * 0.18;
    const dSq = squaredDistToBox(px, py, x0, y0 + padY, x1, y1 - padY);
    if (dSq <= radiusSq) {
      result.add(w.id);
    }
  }
  return result;
}

function renderSharpAlignedPageCanvas(
  canvas: HTMLCanvasElement,
  words: PdfWordItem[],
  pageW: number,
  pageH: number,
  dpr: number,
  scale: number,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, pageW, pageH);

  const activeWords = words.filter((w) => w.zh.length > 0);
  if (activeWords.length === 0) {
    return;
  }

  // Pass 1: Clean #ffffff paper cover rects over each word/phrase span without bleeding across lines
  ctx.fillStyle = '#ffffff';
  for (const word of activeWords) {
    const x = word.x0 * pageW;
    const y = word.y0 * pageH;
    const bw = Math.max(4, (word.x1 - word.x0) * pageW);
    const bh = Math.max(6, (word.y1 - word.y0) * pageH);
    ctx.fillRect(x - 0.8, y - 0.5, bw + 1.6, bh + 1.0);
  }

  // Pass 2: Crisp baseline-centered Chinese text with completely uniform ink color & weight (500)
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#115e59';

  for (const word of activeWords) {
    const x = word.x0 * pageW;
    const y = word.y0 * pageH;
    const bw = Math.max(4, (word.x1 - word.x0) * pageW);
    const bh = Math.max(6, (word.y1 - word.y0) * pageH);

    let fontSize = Math.max(8.5, Math.min(bh * 0.86, 15.5 * scale));
    ctx.font = `500 ${fontSize.toFixed(1)}px ${FONT_FAMILY_ZH}`;

    const measured = ctx.measureText(word.zh).width;
    const targetW = bw + 1.6;
    if (measured > targetW) {
      fontSize = Math.max(8.0, Math.min(fontSize, fontSize * (targetW / measured) * 1.12));
      ctx.font = `500 ${fontSize.toFixed(1)}px ${FONT_FAMILY_ZH}`;
    }

    const cx = x + bw / 2;
    const cy = y + bh * 0.53;
    const maxDrawW = Math.max(targetW, fontSize * 0.95);
    ctx.fillText(word.zh, cx, cy, maxDrawW);
  }
}

function renderBlurredAlignedPageCanvas(
  blurredCanvas: HTMLCanvasElement,
  sharpCanvas: HTMLCanvasElement,
  blurCssPx: number,
  dpr: number,
): void {
  const ctx = blurredCanvas.getContext('2d');
  if (!ctx) {
    return;
  }
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, blurredCanvas.width, blurredCanvas.height);
  ctx.filter = `blur(${(blurCssPx * dpr).toFixed(2)}px)`;
  ctx.drawImage(sharpCanvas, 0, 0);
  ctx.filter = 'none';
  ctx.restore();
}

function getOrUpdatePageAlignedCache(
  cacheMap: Map<number, PageAlignedCache>,
  pageNum: number,
  words: PdfWordItem[],
  pixelWidth: number,
  pixelHeight: number,
  pageW: number,
  pageH: number,
  dpr: number,
  scale: number,
  targetBlurCssPx: number,
): PageAlignedCache {
  const existing = cacheMap.get(pageNum);
  if (
    existing &&
    existing.wordsRef === words &&
    existing.pixelWidth === pixelWidth &&
    existing.pixelHeight === pixelHeight &&
    existing.scale === scale
  ) {
    if (Math.abs(existing.blurPx - targetBlurCssPx) >= 0.2) {
      renderBlurredAlignedPageCanvas(
        existing.blurredCanvas,
        existing.sharpCanvas,
        targetBlurCssPx,
        dpr,
      );
      existing.blurPx = targetBlurCssPx;
    }
    return existing;
  }

  const sharpCanvas = existing?.sharpCanvas ?? document.createElement('canvas');
  const blurredCanvas = existing?.blurredCanvas ?? document.createElement('canvas');
  sharpCanvas.width = pixelWidth;
  sharpCanvas.height = pixelHeight;
  blurredCanvas.width = pixelWidth;
  blurredCanvas.height = pixelHeight;

  renderSharpAlignedPageCanvas(sharpCanvas, words, pageW, pageH, dpr, scale);
  renderBlurredAlignedPageCanvas(blurredCanvas, sharpCanvas, targetBlurCssPx, dpr);

  const entry: PageAlignedCache = {
    wordsRef: words,
    pixelWidth,
    pixelHeight,
    cssWidth: pageW,
    cssHeight: pageH,
    scale,
    blurPx: targetBlurCssPx,
    sharpCanvas,
    blurredCanvas,
  };
  cacheMap.set(pageNum, entry);
  return entry;
}

function drawScratchedWordsLayer(
  ctx: CanvasRenderingContext2D,
  words: PdfWordItem[],
  scratchedIds: Set<string>,
  pageW: number,
  pageH: number,
  dpr: number,
  scale: number,
): void {
  if (words.length === 0 || scratchedIds.size === 0) {
    return;
  }
  const scratchedWords: PdfWordItem[] = [];
  for (const w of words) {
    if (w.zh && scratchedIds.has(w.id)) {
      scratchedWords.push(w);
    }
  }
  if (scratchedWords.length === 0) {
    return;
  }

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // Pass 1: Soft ivory paper cover + consistent subtle amber bottom underline
  for (const word of scratchedWords) {
    const x = word.x0 * pageW;
    const y = word.y0 * pageH;
    const bw = Math.max(4, (word.x1 - word.x0) * pageW);
    const bh = Math.max(6, (word.y1 - word.y0) * pageH);

    ctx.fillStyle = '#fffdf6';
    ctx.fillRect(x - 0.8, y - 0.5, bw + 1.6, bh + 1.0);
    ctx.fillStyle = 'rgba(217, 119, 6, 0.35)';
    ctx.fillRect(x, y + bh + 0.1, bw, 1.1);
  }

  // Pass 2: Uniform warm deep ink (#5c3d1e) & weight (500) across ALL scratched words
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#5c3d1e';

  for (const word of scratchedWords) {
    const x = word.x0 * pageW;
    const y = word.y0 * pageH;
    const bw = Math.max(4, (word.x1 - word.x0) * pageW);
    const bh = Math.max(6, (word.y1 - word.y0) * pageH);

    let fontSize = Math.max(8.5, Math.min(bh * 0.86, 15.5 * scale));
    ctx.font = `500 ${fontSize.toFixed(1)}px ${FONT_FAMILY_ZH}`;

    const measured = ctx.measureText(word.zh).width;
    const targetW = bw + 1.6;
    if (measured > targetW) {
      fontSize = Math.max(8.0, Math.min(fontSize, fontSize * (targetW / measured) * 1.12));
      ctx.font = `500 ${fontSize.toFixed(1)}px ${FONT_FAMILY_ZH}`;
    }

    const cx = x + bw / 2;
    const cy = y + bh * 0.53;
    const maxDrawW = Math.max(targetW, fontSize * 0.95);
    ctx.fillText(word.zh, cx, cy, maxDrawW);
  }

  ctx.restore();
}

function compositeMistyVeilSpotlight(
  destCtx: CanvasRenderingContext2D,
  cache: PageAlignedCache,
  scratchCanvas: HTMLCanvasElement,
  words: PdfWordItem[],
  pointer: PageSpotlightPointer,
  pageW: number,
  pageH: number,
  dpr: number,
): void {
  const { lx, ly, radius } = pointer;
  let rx = radius;
  let ry = radius;
  let veilCx = lx;
  const veilCy = ly;

  // Tiny single-word radius adaptation (<= 20px): widen horizontal semi-axis so full 2-4 char phrases stay crystal-clear
  const isSmallRadius = radius <= 20;
  if (isSmallRadius) {
    const hovered = findHoveredWordAt(words, lx, ly, pageW, pageH);
    if (hovered) {
      const x0 = hovered.x0 * pageW;
      const wordW = Math.max(4, (hovered.x1 - hovered.x0) * pageW);
      const wordH = Math.max(6, (hovered.y1 - hovered.y0) * pageH);
      ry = Math.max(radius, wordH * 1.05);
      if (wordW > radius * 1.4) {
        rx = Math.max(radius * 1.6, Math.min(wordW * 0.68, Math.max(radius * 3.4, 54)));
        // Smooth edge-zero pull toward phrase center so wide phrases stay centered without jumping
        const t = Math.max(0, Math.min(1, (lx - x0) / wordW));
        const wordCx = x0 + wordW / 2;
        veilCx = lx + (wordCx - lx) * (0.35 * Math.sin(Math.PI * t));
      } else {
        rx = Math.max(radius * 1.45, wordW * 0.68);
      }
    }
  }

  const pad = 6;
  const px0 = Math.max(0, Math.floor(veilCx - rx - pad));
  const py0 = Math.max(0, Math.floor(veilCy - ry - pad));
  const px1 = Math.min(pageW, Math.ceil(veilCx + rx + pad));
  const py1 = Math.min(pageH, Math.ceil(veilCy + ry + pad));
  const pw = px1 - px0;
  const ph = py1 - py0;
  if (pw <= 0 || ph <= 0) {
    return;
  }

  const pixelW = cache.pixelWidth;
  const pixelH = cache.pixelHeight;
  const sx = Math.max(0, Math.floor(px0 * dpr));
  const sy = Math.max(0, Math.floor(py0 * dpr));
  const sw = Math.min(pixelW - sx, Math.ceil(pw * dpr));
  const sh = Math.min(pixelH - sy, Math.ceil(ph * dpr));
  if (sw <= 0 || sh <= 0) {
    return;
  }

  if (scratchCanvas.width < sw || scratchCanvas.height < sh) {
    scratchCanvas.width = Math.max(scratchCanvas.width, sw, 256);
    scratchCanvas.height = Math.max(scratchCanvas.height, sh, 256);
  }
  const sCtx = scratchCanvas.getContext('2d');
  if (!sCtx) {
    return;
  }

  const localCx = veilCx - sx / dpr;
  const localCy = veilCy - sy / dpr;
  const invRx = 1 / rx;
  const invRy = 1 / ry;
  const maskLeft = -localCx * invRx - 1;
  const maskTop = -localCy * invRy - 1;
  const maskW = (sw / dpr) * invRx + 2;
  const maskH = (sh / dpr) * invRy + 2;

  // Layer 0: Soft frosted-white silk mist veil BEFORE blurred outer Chinese so outer English fades cleanly without double-exposure clash
  destCtx.save();
  destCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  destCtx.translate(veilCx, veilCy);
  destCtx.scale(rx, ry);
  const preMistGrad = destCtx.createRadialGradient(0, 0, 0, 0, 0, 1);
  preMistGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
  preMistGrad.addColorStop(0.36, 'rgba(255, 255, 255, 0.14)');
  preMistGrad.addColorStop(0.48, 'rgba(255, 255, 255, 0.42)');
  preMistGrad.addColorStop(0.7, 'rgba(255, 255, 255, 0.42)');
  preMistGrad.addColorStop(0.86, 'rgba(255, 255, 255, 0.16)');
  preMistGrad.addColorStop(0.95, 'rgba(255, 255, 255, 0.04)');
  preMistGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  destCtx.fillStyle = preMistGrad;
  destCtx.fillRect(-1.05, -1.05, 2.1, 2.1);

  // Layer 1: Outer misty veil ring (0% -> 100%) — softly blurred Chinese floating over the frosted mist
  sCtx.setTransform(1, 0, 0, 1, 0, 0);
  sCtx.globalCompositeOperation = 'source-over';
  sCtx.clearRect(0, 0, sw, sh);
  sCtx.drawImage(cache.blurredCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

  sCtx.save();
  sCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  sCtx.translate(localCx, localCy);
  sCtx.scale(rx, ry);

  const outerMask = sCtx.createRadialGradient(0, 0, 0, 0, 0, 1);
  outerMask.addColorStop(0, 'rgba(0, 0, 0, 0.88)');
  outerMask.addColorStop(0.52, 'rgba(0, 0, 0, 0.62)');
  outerMask.addColorStop(0.76, 'rgba(0, 0, 0, 0.24)');
  outerMask.addColorStop(0.9, 'rgba(0, 0, 0, 0.06)');
  outerMask.addColorStop(1, 'rgba(0, 0, 0, 0)');
  sCtx.globalCompositeOperation = 'destination-in';
  sCtx.fillStyle = outerMask;
  sCtx.fillRect(maskLeft, maskTop, maskW, maskH);
  sCtx.restore();

  destCtx.setTransform(1, 0, 0, 1, 0, 0);
  destCtx.drawImage(scratchCanvas, 0, 0, sw, sh, sx, sy, sw, sh);

  // Layer 2: Crystal-clear center core — 0%..48% sharp for normal/large radii (zero gray ghosting), 0%..46% for small radii
  sCtx.setTransform(1, 0, 0, 1, 0, 0);
  sCtx.globalCompositeOperation = 'source-over';
  sCtx.clearRect(0, 0, sw, sh);
  sCtx.drawImage(cache.sharpCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

  sCtx.save();
  sCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  sCtx.translate(localCx, localCy);
  sCtx.scale(rx, ry);
  const innerMask = sCtx.createRadialGradient(0, 0, 0, 0, 0, 1);
  if (isSmallRadius) {
    innerMask.addColorStop(0, '#000000');
    innerMask.addColorStop(0.46, '#000000');
    innerMask.addColorStop(0.64, 'rgba(0, 0, 0, 0.55)');
    innerMask.addColorStop(0.82, 'rgba(0, 0, 0, 0)');
    innerMask.addColorStop(1, 'rgba(0, 0, 0, 0)');
  } else {
    innerMask.addColorStop(0, '#000000');
    innerMask.addColorStop(0.48, '#000000');
    innerMask.addColorStop(0.65, 'rgba(0, 0, 0, 0.62)');
    innerMask.addColorStop(0.82, 'rgba(0, 0, 0, 0)');
    innerMask.addColorStop(1, 'rgba(0, 0, 0, 0)');
  }
  sCtx.globalCompositeOperation = 'destination-in';
  sCtx.fillStyle = innerMask;
  sCtx.fillRect(maskLeft, maskTop, maskW, maskH);
  sCtx.restore();

  destCtx.drawImage(scratchCanvas, 0, 0, sw, sh, sx, sy, sw, sh);
  destCtx.restore();
}

function drawWordOverlayCanvas(
  canvas: HTMLCanvasElement,
  pageNum: number,
  words: PdfWordItem[],
  spotlightPointer: PageSpotlightPointer | null,
  scratchedIds: Set<string>,
  scale: number,
  cacheMap: Map<number, PageAlignedCache>,
  scratchCanvas: HTMLCanvasElement,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return;
  }
  const pageW = canvas.clientWidth;
  const pageH = canvas.clientHeight;
  if (pageW <= 0 || pageH <= 0 || canvas.width <= 0 || canvas.height <= 0) {
    return;
  }

  const dpr = canvas.width / pageW;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  if (words.length === 0 || (!spotlightPointer && scratchedIds.size === 0)) {
    return;
  }

  // Mode 1: Two-layer misty veil compositing from pre-rendered page offscreen canvases
  if (spotlightPointer) {
    const targetBlur = computeVeilBlurCssPx(spotlightPointer.radius);
    const cache = getOrUpdatePageAlignedCache(
      cacheMap,
      pageNum,
      words,
      canvas.width,
      canvas.height,
      pageW,
      pageH,
      dpr,
      scale,
      targetBlur,
    );
    compositeMistyVeilSpotlight(
      ctx,
      cache,
      scratchCanvas,
      words,
      spotlightPointer,
      pageW,
      pageH,
      dpr,
    );
  }

  // Mode 2: Keep scratched words razor-sharp with warm ivory + subtle 1px amber underline
  if (scratchedIds.size > 0) {
    drawScratchedWordsLayer(ctx, words, scratchedIds, pageW, pageH, dpr, scale);
  }
}

function isRenderCancelledError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const name = 'name' in err ? String(err.name) : '';
  return name === 'RenderingCancelledException';
}

const PdfPageLayer: React.FC<PdfPageLayerProps> = ({
  paperId,
  pageNum,
  references,
  referenceEvents,
  originalPdf,
  translatedPdf,
  useMountedPdf,
  scale,
  pageSize,
  cropBox,
  overlayBlocks,
  dragSelectedBlockIds,
  highlightedBlockId,
  activeGlossBlockId,
  activeGlossSeqId,
  loadingGlossSeqIds,
  resetNonce,
  registerPageEl,
  registerWordCanvasEl,
  registerTopCanvasEl,
  registerBlockEl,
  onPageVisible,
  onPageHidden,
  restoreMountedMarks,
  onWordCanvasResized,
  onSelectGlossSeq,
  onCloseGlossCard,
  onSaveGlossTokens,
  onRefreshGloss,
  onAddToNotes,
  pageHighlights,
  pulsingHighlightId,
  selectedHighlightId,
  highlightPreviewRect,
  highlightPreviewColor,
  highlightInteractive,
  onSelectHighlight,
  pageAskHistory,
  askInkActive,
  onOpenAskHistoryItem,
  onDeleteAskHistoryItem,
  pageInkStrokes,
  inkTool,
  inkColor,
  inkWidth,
  inkOpacity,
  inkInputMode,
  penScrollHold,
  inkStraightenHighlighter,
  inkVisible,
  onCommitInkStroke,
  onDeleteInkStroke,
  onLassoAction,
  onInkTouchFallbackHint,
  onPenScrollGesture,
}) => {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const origCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const transCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const wordCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [nearby, setNearby] = useState(false);
  const fullWidth = Math.max(120, Math.floor(pageSize.width * scale));
  const fullHeight = Math.max(160, Math.floor(pageSize.height * scale));
  const isCropped = Boolean(cropBox?.isCropped);
  const cropWidth =
    isCropped && cropBox
      ? Math.max(120, Math.round(fullWidth * cropBox.widthRatio))
      : fullWidth;
  const cropOffsetX = isCropped && cropBox ? Math.round(fullWidth * cropBox.minX) : 0;

  // Keep page geometry and hit targets for jump-to-block, but allocate backing
  // canvases only in a small band around the viewport (especially on Retina).
  useEffect(() => {
    const el = shellRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setNearby(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      setNearby(Boolean(entry?.isIntersecting));
    }, { root: el.parentElement?.parentElement ?? null, rootMargin: '700px 0px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (nearby) {
      if (!useMountedPdf) onPageVisible(pageNum);
      return;
    }
    for (const canvas of [origCanvasRef.current, transCanvasRef.current, wordCanvasRef.current]) {
      if (canvas) canvas.width = canvas.height = 0;
    }
    onPageHidden(pageNum);
  }, [nearby, pageNum, onPageVisible, onPageHidden, useMountedPdf]);

  // Render original English PDF page onto canvas
  useEffect(() => {
    if (!nearby) return;
    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;

    const renderOriginal = async (): Promise<void> => {
      const canvas = origCanvasRef.current;
      if (!canvas) {
        return;
      }
      try {
        const page = await originalPdf.getPage(pageNum);
        if (cancelled) {
          return;
        }
        const viewport = page.getViewport({ scale });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const cssW = Math.floor(viewport.width);
        const cssH = Math.floor(viewport.height);
        canvas.width = Math.floor(cssW * dpr);
        canvas.height = Math.floor(cssH * dpr);
        canvas.style.width = `${cssW}px`;
        canvas.style.height = `${cssH}px`;


        const task = page.render({
          canvas,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });
        renderTask = task;
        await task.promise;
        if (!cancelled && useMountedPdf) restoreMountedMarks(pageNum, canvas);
      } catch (err: unknown) {
        if (!cancelled && !isRenderCancelledError(err)) {
          console.error(`Failed rendering original PDF page ${pageNum}:`, err);
        }
      }
    };

    void renderOriginal();

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [nearby, originalPdf, pageNum, scale, useMountedPdf, resetNonce, restoreMountedMarks]);

  // Keep word-level overlay canvas strictly matched to rendered PDF page size & DPR
  useEffect(() => {
    if (!nearby || useMountedPdf) return;
    const canvas = wordCanvasRef.current;
    if (!canvas || fullWidth <= 0 || fullHeight <= 0) {
      return;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(fullWidth * dpr);
    canvas.height = Math.floor(fullHeight * dpr);
    canvas.style.width = `${fullWidth}px`;
    canvas.style.height = `${fullHeight}px`;
    onWordCanvasResized(pageNum);
  }, [nearby, useMountedPdf, fullWidth, fullHeight, pageNum, onWordCanvasResized]);

  // Render mounted external translated PDF page underneath when enabled
  useEffect(() => {
    if (!nearby || !useMountedPdf || !translatedPdf || pageNum > translatedPdf.numPages) {
      return;
    }
    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;

    const renderTranslated = async (): Promise<void> => {
      const canvas = transCanvasRef.current;
      if (!canvas) {
        return;
      }
      try {
        const page = await translatedPdf.getPage(pageNum);
        if (cancelled) {
          return;
        }
        const baseViewport = page.getViewport({ scale: 1 });
        const targetScale =
          fullWidth > 0 && baseViewport.width > 0 ? fullWidth / baseViewport.width : scale;
        const viewport = page.getViewport({ scale: targetScale });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        const task = page.render({
          canvas,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });
        renderTask = task;
        await task.promise;
      } catch (err: unknown) {
        if (!cancelled && !isRenderCancelledError(err)) {
          console.error(`Failed rendering translated PDF page ${pageNum}:`, err);
        }
      }
    };

    void renderTranslated();

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [nearby, useMountedPdf, translatedPdf, pageNum, scale, fullWidth]);

  const activeGlossBlock = useMemo(() => {
    if (!activeGlossBlockId) {
      return null;
    }
    return overlayBlocks.find((item) => item.block.id === activeGlossBlockId) ?? null;
  }, [activeGlossBlockId, overlayBlocks]);

  const activeGlossSentence = useMemo(() => {
    if (!activeGlossBlock) {
      return null;
    }
    if (activeGlossSeqId) {
      const matched = activeGlossBlock.sentences.find((s) => s.seq_id === activeGlossSeqId);
      if (matched) {
        return matched;
      }
    }
    return activeGlossBlock.sentences[0] ?? null;
  }, [activeGlossBlock, activeGlossSeqId]);

  return (
    <div ref={shellRef} className="pdf-page-shell" data-pdf-page-num={pageNum}>
      <div className="pdf-page-label">PAGE {pageNum}</div>
      <div
        className="pdf-page-frame"
        style={{ position: 'relative', width: cropWidth, height: fullHeight }}
      >
        <div
          className={`pdf-page-crop ${isCropped ? 'is-cropped' : ''}`}
          data-cropped={isCropped ? 'true' : 'false'}
          style={{
            width: cropWidth,
            height: fullHeight,
            overflow: 'hidden',
            position: 'relative',
          }}
        >
          <div
            ref={(el) => registerPageEl(pageNum, el)}
            className={`pdf-page-stage ${useMountedPdf ? 'mounted-pdf-mode' : 'coord-overlay-mode'} ${isCropped ? 'is-cropped' : ''}`}
            style={{
              width: fullWidth,
              height: fullHeight,
              position: 'relative',
              transform: cropOffsetX > 0 ? `translateX(-${cropOffsetX}px)` : undefined,
              border: isCropped ? 'none' : undefined,
              borderRadius: isCropped ? 0 : undefined,
              boxShadow: isCropped ? 'none' : undefined,
            }}
          >
            {/* Mounted External Translated PDF Base Layer (optional when mounted) */}
            {useMountedPdf && translatedPdf && (
              <canvas
                ref={transCanvasRef}
                className="pdf-canvas pdf-canvas-translated"
                aria-label={`中文译文 PDF 第 ${pageNum} 页`}
              />
            )}

            {/* Original English PDF Canvas */}
            <canvas
              ref={(el) => {
                origCanvasRef.current = el;
                registerTopCanvasEl(pageNum, el);
              }}
              className={`pdf-canvas ${useMountedPdf ? 'pdf-canvas-original-top' : 'pdf-canvas-original-base'}`}
              aria-label={`原版英文 PDF 第 ${pageNum} 页`}
            />

            {/* Default View A Overlay: High-DPI 1-to-1 Word-Aligned Chinese Canvas */}
            {!useMountedPdf && (
              <canvas
                ref={(el) => {
                  wordCanvasRef.current = el;
                  registerWordCanvasEl(pageNum, el);
                }}
                className="pdf-word-overlay-canvas"
                aria-hidden="true"
              />
            )}

            {/* Layer 4: Mode 3 Interactive Block Hit-Targets (Long-press drag / click for sentence gloss) */}
            <div className="pdf-hit-layer">
              {overlayBlocks.map((item) => {
                const isSelected = dragSelectedBlockIds.has(item.block.id);
                const isGlossTarget = activeGlossBlockId === item.block.id;
                const isLocatePulse = highlightedBlockId === item.block.id;
                return (
                  <div
                    key={`hit-${item.block.id}`}
                    ref={(el) => registerBlockEl(item.block.id, el)}
                    className={[
                      'pdf-block-hitbox',
                      isSelected ? 'is-drag-selected' : '',
                      isGlossTarget ? 'is-gloss-target' : '',
                      isLocatePulse ? 'pdf-block-locate-pulse' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    data-pdf-block-id={item.block.id}
                    data-pdf-seq-ids={item.seqIds.join(',')}
                    style={{
                      left: `${(item.normLeft * 100).toFixed(3)}%`,
                      top: `${(item.normTop * 100).toFixed(3)}%`,
                      width: `${(item.normWidth * 100).toFixed(3)}%`,
                      height: `${(item.normHeight * 100).toFixed(3)}%`,
                    }}
                  />
                );
              })}
            </div>

            {nearby && references && !(inkVisible && inkTool !== 'off' && inkInputMode !== 'scroll_only') && (
              <PdfReferenceLayer index={references} page={pageNum} events={referenceEvents} />
            )}

            {/* Highlight Annotation Overlay Layer */}
            <PdfHighlightOverlay
              highlights={pageHighlights}
              pulsingHighlightId={pulsingHighlightId}
              selectedHighlightId={selectedHighlightId}
              previewRect={highlightPreviewRect}
              previewColor={highlightPreviewColor}
              interactive={highlightInteractive}
              onSelectHighlight={onSelectHighlight}
            />

            {/* Freehand Ink Layer (shared layer="pdf" strokes with View C) */}
            {onCommitInkStroke && onDeleteInkStroke && (
              <InkPageOverlay
                paperId={paperId}
                pageNum={pageNum}
                layer="pdf"
                strokes={pageInkStrokes}
                tool={inkTool}
                color={inkColor}
                width={inkWidth}
                opacity={inkOpacity}
                inputMode={inkInputMode}
                penScrollHold={penScrollHold}
                straightenHighlighter={inkStraightenHighlighter}
                visible={inkVisible}
                sourceCanvasRef={origCanvasRef}
                onCommitStroke={onCommitInkStroke}
                onDeleteStroke={onDeleteInkStroke}
                onLassoAction={onLassoAction}
                onTouchFallbackHint={onInkTouchFallbackHint}
                onPenScrollGesture={onPenScrollGesture}
              />
            )}
          </div>
        </div>

        {/* Page-Edge Q&A Anchors (sibling of overflow-hidden crop wrapper so bubbles never clip) */}
        {onOpenAskHistoryItem && pageAskHistory.length > 0 && (
          <AskAnchorsLayer
            items={pageAskHistory}
            paperId={paperId}
            pageNum={pageNum}
            inkActive={askInkActive}
            cropBox={cropBox}
            onOpenItem={onOpenAskHistoryItem}
            onDeleteItem={onDeleteAskHistoryItem}
          />
        )}

        {/* Anchored Floating Mode 3 Interlinear Word Gloss Card */}
        {activeGlossBlock && activeGlossSentence && (
          <div
            className="pdf-anchored-gloss-wrap"
            data-no-canvas-pointer="true"
            style={{
              top: `${Math.min(92, (activeGlossBlock.normTop + activeGlossBlock.normHeight) * 100 + 0.8).toFixed(2)}%`,
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            {activeGlossBlock.sentences.length > 1 && (
              <div className="pdf-gloss-seq-tabs">
                <span className="pdf-gloss-tabs-label">本段句子：</span>
                {activeGlossBlock.sentences.map((s) => (
                  <button
                    key={s.seq_id}
                    type="button"
                    className={`pdf-gloss-seq-pill ${s.seq_id === activeGlossSentence.seq_id ? 'active' : ''}`}
                    onClick={() => onSelectGlossSeq(s.seq_id)}
                  >
                    {s.seq_id}
                  </button>
                ))}
              </div>
            )}
            <WordGlossBar
              sentence={activeGlossSentence}
              isLoading={loadingGlossSeqIds.has(activeGlossSentence.seq_id)}
              onSaveTokens={onSaveGlossTokens}
              onRefreshGloss={onRefreshGloss}
              onAddToNotes={onAddToNotes}
              onClose={() => onCloseGlossCard()}
            />
          </div>
        )}
      </div>
    </div>
  );
};

type RefDrawerTab = 'figures' | 'equations' | 'citations';

const RefThumbnail: React.FC<{
  cropUrl: string | null;
  imageUrl?: string | null;
  alt: string;
}> = ({ cropUrl, imageUrl = null, alt }) => {
  const candidates = useMemo(
    () => [cropUrl, imageUrl].filter((u): u is string => Boolean(u)),
    [cropUrl, imageUrl],
  );
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setAttempt(0);
  }, [cropUrl, imageUrl]);

  const src = candidates[attempt];
  if (!src) {
    return null;
  }
  return (
    <img
      className="pdf-refs-drawer-thumb"
      src={src}
      alt={alt}
      loading="lazy"
      onError={() => setAttempt((prev) => prev + 1)}
    />
  );
};

export const PdfOverlayView: React.FC<PdfOverlayViewProps> = ({
  paper,
  blocks,
  sentences,
  pageSizes,
  mode,
  spotlightRadius,
  resetNonce,
  loadingGlossSeqIds,
  llmStatus,
  selectedServerModel,
  apiSettings,
  jumpToPageRequest,
  initialScratchedWordIds,
  mastered,
  recordWords,
  referenceEvents,
  initialPageNum,
  references,
  pinnedIds,
  onModeChange,
  onScratchedWordsCountChange,
  onScratchedWordIdsChange,
  onCurrentPageChange,
  onTogglePinReference,
  onRequestGloss,
  onSaveGlossTokens,
  onRefreshGloss,
  onAddToNotes,
  onOpenQuickNote,
  onAskEquation,
  askHistory,
  onOpenAskHistoryItem,
  onDeleteAskHistoryItem,
  highlights,
  focusedHighlight,
  onCreateHighlight,
  onUpdateHighlight,
  onDeleteHighlight,
  onAppendHighlightToNote,
  cropMargins,
  onToggleCropMargins,
  inkStrokes = [],
  inkTool = 'off',
  inkPenColor = '#1e293b',
  inkHighlighterColor = '#facc15',
  inkWidthPreset = 'medium',
  inkInputMode = 'pen_only',
  penScrollHold = false,
  hasScrolledDuringHoldRef,
  inkStraightenHighlighter = true,
  inkVisible = true,
  inkToolbarCollapsed = false,
  scratchpadOpen = false,
  canUndoInk = false,
  canRedoInk = false,
  showInkTouchFallbackHint = false,
  onInkToolChange,
  onInkPenColorChange,
  onInkHighlighterColorChange,
  onInkWidthPresetChange,
  onInkInputModeChange,
  onPenScrollHoldChange,
  onTogglePenScrollLock,
  onPenScrollGesture,
  onInkStraightenHighlighterChange,
  onToggleInkVisible,
  onInkToolbarCollapsedChange,
  onToggleScratchpad,
  onSetScratchpadOpen,
  onCommitInkStroke,
  onDeleteInkStroke,
  onUpdateInkStrokes,
  onDeleteInkStrokes,
  onClearInkPage,
  onClearAllInk,
  onUndoInk,
  onRedoInk,
  onLassoAction,
  onAskScratchpad,
  onSaveScratchpadToNote,
  onInkTouchFallbackHint,
  onDismissInkTouchFallbackHint,
}) => {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const mountedVeilRingRef = useRef<HTMLDivElement | null>(null);
  const veilScratchCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const pageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const wordCanvasElsRef = useRef<Map<number, HTMLCanvasElement>>(new Map());
  const topCanvasElsRef = useRef<Map<number, HTMLCanvasElement>>(new Map());
  const blockElsRef = useRef<Map<string, HTMLDivElement>>(new Map());

  const [originalPdf, setOriginalPdf] = useState<PDFDocumentProxy | null>(null);
  const [translatedPdf, setTranslatedPdf] = useState<PDFDocumentProxy | null>(null);
  const [pdfLoadError, setPdfLoadError] = useState<string | null>(null);
  const [isLoadingPdf, setIsLoadingPdf] = useState(true);
  const [preferMountedPdf, setPreferMountedPdf] = useState(false);

  const [fitWidth, setFitWidth] = useState(true);
  const [manualZoom, setManualZoom] = useState(1.15);
  const [containerWidth, setContainerWidth] = useState(900);
  const [localCropMargins, setLocalCropMargins] = useState(false);

  const isCropEnabled = cropMargins !== undefined ? cropMargins : localCropMargins;
  const handleToggleCropMargins = useCallback((): void => {
    if (onToggleCropMargins) {
      onToggleCropMargins();
      return;
    }
    setLocalCropMargins((prev) => !prev);
  }, [onToggleCropMargins]);

  const [dragSelectedBlockIds, setDragSelectedBlockIds] = useState<Set<string>>(new Set());
  const [isDraggingGloss, setIsDraggingGloss] = useState(false);
  const [activeGlossBlockId, setActiveGlossBlockId] = useState<string | null>(null);
  const [activeGlossSeqId, setActiveGlossSeqId] = useState<string | null>(null);
  const [highlightedBlockId, setHighlightedBlockId] = useState<string | null>(null);
  const [refsDrawerOpen, setRefsDrawerOpen] = useState(false);
  const [refsDrawerTab, setRefsDrawerTab] = useState<RefDrawerTab>('figures');
  const [highlightBrushActive, setHighlightBrushActive] = useState(false);
  const [highlightColor, setHighlightColor] = useState<HighlightColor>('yellow');
  const [highlightDrag, setHighlightDrag] = useState<{
    pageNum: number;
    startX: number;
    startY: number;
    curX: number;
    curY: number;
  } | null>(null);
  const [activeHighlightId, setActiveHighlightId] = useState<string | null>(null);
  const [activeHighlightAnchor, setActiveHighlightAnchor] = useState<DOMRect | null>(null);
  const [pulsingHighlightId, setPulsingHighlightId] = useState<string | null>(null);
  const hlPulseTimerRef = useRef<number | null>(null);
  const highlightBrushActiveRef = useRef(highlightBrushActive);
  highlightBrushActiveRef.current = highlightBrushActive;
  const highlightDragRef = useRef(highlightDrag);
  highlightDragRef.current = highlightDrag;
  const fallbackHoldScrolledRef = useRef<boolean>(false);
  const effectiveHoldScrolledRef = hasScrolledDuringHoldRef ?? fallbackHoldScrolledRef;
  const isInkActive = inkTool !== 'off' && inkInputMode !== 'scroll_only';
  const isInkActiveRef = useRef<boolean>(isInkActive);
  isInkActiveRef.current = isInkActive;
  const prevInkActiveRef = useRef<boolean>(isInkActive);
  const showPenScrollFab =
    Boolean(
      onCommitInkStroke &&
        onDeleteInkStroke &&
        onInkInputModeChange &&
        onPenScrollHoldChange &&
        onTogglePenScrollLock,
    ) &&
    (inkInputMode === 'scroll_only' ||
      (inkInputMode === 'pen_only' && ((inkTool !== 'off' && inkVisible) || scratchpadOpen)));
  const prevModeRef = useRef<ReadingMode>(mode);
  const longPressTriggeredRef = useRef(false);
  const refsDrawerWrapRef = useRef<HTMLDivElement | null>(null);
  const refsDrawerPanelRef = useRef<HTMLDivElement | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const restoredInitialPagePaperRef = useRef<string | null>(null);
  const lastReportedPageRef = useRef<number | null>(null);
  const onScratchedWordIdsChangeRef = useRef(onScratchedWordIdsChange);
  onScratchedWordIdsChangeRef.current = onScratchedWordIdsChange;
  const onCurrentPageChangeRef = useRef(onCurrentPageChange);
  onCurrentPageChangeRef.current = onCurrentPageChange;
  const initialPageNumRef = useRef(initialPageNum);
  initialPageNumRef.current = initialPageNum;

  // Per-page word/phrase alignment & offscreen canvas cache
  const loadedPaperIdRef = useRef<string>(paper.id);
  const [autoAlign, setAutoAlign] = useState<boolean>(loadAutoAlignPref);
  const masteredRef = useRef(mastered);
  masteredRef.current = mastered;
  const rawWords = useRef(new Map<number, PdfWordItem[]>());
  const pageWordsRef = useRef<Map<number, PdfWordItem[]>>(new Map());
  const pageAlignmentModeRef = useRef<Map<number, PageAlignmentMode>>(new Map());
  const pageAlignedCacheRef = useRef<Map<number, PageAlignedCache>>(new Map());
  const loadingPagesRef = useRef<Set<number>>(new Set());
  const aligningPagesRef = useRef<Set<number>>(new Set());
  const attemptedAutoAlignPagesRef = useRef<Set<number>>(new Set());
  const [aligningPages, setAligningPages] = useState<Record<number, boolean>>({});
  const [pageAlignModes, setPageAlignModes] = useState<Record<number, PageAlignmentMode>>({});
  const [pageAlignErrors, setPageAlignErrors] = useState<
    Record<number, { message: string; forceRefresh: boolean }>
  >({});
  const [loadedPagesCount, setLoadedPagesCount] = useState(0);
  const [currentVisiblePage, setCurrentVisiblePage] = useState(1);
  const [realigningPageNum, setRealigningPageNum] = useState<number | null>(null);

  // Active continuous misty veil pointer & persistent scratched word IDs
  const activeSpotlightPointerByPageRef = useRef<Map<number, PageSpotlightPointer>>(new Map());
  const scratchedWordIdsRef = useRef<Set<string>>(new Set());
  const [scratchedWordCount, setScratchedWordCount] = useState(0);
  const prevResetNonceRef = useRef(resetNonce);

  const hasMountedPdf = Boolean(paper.translated_pdf_url && translatedPdf);
  const useMountedPdf = hasMountedPdf && preferMountedPdf;

  const hasApiAvailable = useMemo(() => {
    if (llmStatus?.configured) {
      return true;
    }
    return Boolean(
      apiSettings.apiKey.trim() && apiSettings.baseUrl.trim() && apiSettings.model.trim(),
    );
  }, [llmStatus, apiSettings]);

  const pdfUrl = paper.pdf_url ?? '';
  const translatedPdfUrl = paper.translated_pdf_url ?? null;

  const resetPerPaperCachesIfNeeded = useCallback((targetPaperId: string): void => {
    if (loadedPaperIdRef.current === targetPaperId) {
      return;
    }
    loadedPaperIdRef.current = targetPaperId;
    pageWordsRef.current.clear();
    rawWords.current.clear();
    pageAlignmentModeRef.current.clear();
    pageAlignedCacheRef.current.clear();
    loadingPagesRef.current.clear();
    aligningPagesRef.current.clear();
    attemptedAutoAlignPagesRef.current.clear();
    activeSpotlightPointerByPageRef.current.clear();
    lastScratchPosRef.current = null;
    setAligningPages({});
    setPageAlignModes({});
    setPageAlignErrors({});
  }, []);

  // Load original PDF via local bundled pdfjs worker
  useEffect(() => {
    if (!pdfUrl) {
      setOriginalPdf(null);
      setIsLoadingPdf(false);
      setPdfLoadError('该论文缺少原版 PDF 路径，请重新导入或使用视图 B。');
      return;
    }

    let cancelled = false;
    setIsLoadingPdf(true);
    setPdfLoadError(null);
    setActiveGlossBlockId(null);
    setActiveGlossSeqId(null);

    const loadingTask = pdfjsLib.getDocument({ url: pdfUrl, ...localPdfResources });

    loadingTask.promise
      .then((doc) => {
        if (cancelled) {
          void doc.cleanup();
          return;
        }
        setOriginalPdf(doc);
        setIsLoadingPdf(false);
      })
      .catch((err: unknown) => {
        if (cancelled) {
          return;
        }
        const msg = err instanceof Error ? err.message : 'PDF 加载失败';
        setPdfLoadError(`原版 PDF 渲染失败：${msg}`);
        setIsLoadingPdf(false);
      });

    return () => {
      cancelled = true;
      void loadingTask.destroy();
    };
  }, [pdfUrl]);

  // Load mounted external translated PDF if available
  useEffect(() => {
    if (!translatedPdfUrl) {
      setTranslatedPdf(null);
      setPreferMountedPdf(false);
      return;
    }
    let cancelled = false;
    const loadingTask = pdfjsLib.getDocument({ url: translatedPdfUrl, ...localPdfResources });

    loadingTask.promise
      .then((doc) => {
        if (cancelled) {
          void doc.cleanup();
          return;
        }
        setTranslatedPdf(doc);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          console.error('Failed to load mounted translated PDF:', err);
          setTranslatedPdf(null);
        }
      });

    return () => {
      cancelled = true;
      void loadingTask.destroy();
    };
  }, [translatedPdfUrl]);

  // Measure viewport width for Fit-Width scaling (responds to sidebar collapse, notes drawer & Zen Mode)
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) {
      return;
    }
    const updateWidth = (): void => {
      if (el.clientWidth > 0) {
        setContainerWidth(Math.max(320, el.clientWidth));
      }
    };
    updateWidth();
    const rafId = window.requestAnimationFrame(updateWidth);
    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => {
      window.cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, []);

  // Build normalized block hit-targets for Mode 3 (text & heading blocks)
  const { pageNumbers, overlayBlocksByPage, overlayBlockMap } = useMemo(() => {
    const sentencesByBlock = new Map<string, SentenceItem[]>();
    for (const s of sentences) {
      const existing = sentencesByBlock.get(s.block_id);
      if (existing) {
        existing.push(s);
      } else {
        sentencesByBlock.set(s.block_id, [s]);
      }
    }

    const numPages = originalPdf?.numPages ?? paper.page_count;
    const pagesArr = Array.from({ length: Math.max(1, numPages) }, (_, idx) => idx + 1);
    const byPage = new Map<number, OverlayBlockData[]>();
    const mapById = new Map<string, OverlayBlockData>();

    for (const p of pagesArr) {
      byPage.set(p, []);
    }

    for (const block of blocks) {
      if (block.block_type === 'figure') {
        continue;
      }
      const blockSentences = sentencesByBlock.get(block.id) ?? [];
      if (blockSentences.length === 0 && !block.source_text.trim()) {
        continue;
      }
      const size = pageSizes[String(block.page_num)] ?? { width: 612, height: 792 };
      const [x0, y0, x1, y1] = block.bbox;
      if (x1 <= x0 || y1 <= y0 || size.width <= 0 || size.height <= 0) {
        continue;
      }

      const normLeft = Math.max(0, x0 / size.width);
      const normTop = Math.max(0, y0 / size.height);
      const normWidth = Math.min(1 - normLeft, (x1 - x0) / size.width);
      const normHeight = Math.min(1 - normTop, (y1 - y0) / size.height);

      const entry: OverlayBlockData = {
        block,
        sentences: blockSentences,
        seqIds: blockSentences.map((s) => s.seq_id),
        normLeft,
        normTop,
        normWidth,
        normHeight,
      };

      const list = byPage.get(block.page_num);
      if (list) {
        list.push(entry);
      } else {
        byPage.set(block.page_num, [entry]);
      }
      mapById.set(block.id, entry);
    }

    return {
      pageNumbers: pagesArr,
      overlayBlocksByPage: byPage,
      overlayBlockMap: mapById,
    };
  }, [blocks, sentences, pageSizes, originalPdf, paper.page_count]);

  const { docCrop, pageCrops } = useMemo(
    () => computePdfHorizontalCrop(blocks, pageSizes),
    [blocks, pageSizes],
  );
  const isCropActive = isCropEnabled && docCrop.isCropped;

  // Adjust manual zoom proportionally when toggling crop margins (supports both button & 'C' shortcut)
  const prevCropStateRef = useRef<{ paperId: string; enabled: boolean }>({
    paperId: paper.id,
    enabled: isCropEnabled,
  });
  useEffect(() => {
    const prev = prevCropStateRef.current;
    prevCropStateRef.current = { paperId: paper.id, enabled: isCropEnabled };
    if (prev.paperId !== paper.id || prev.enabled === isCropEnabled) {
      return;
    }
    if (!fitWidth && docCrop.isCropped) {
      setManualZoom((prevZoom) => {
        const adjusted = isCropEnabled
          ? prevZoom / docCrop.widthRatio
          : prevZoom * docCrop.widthRatio;
        return Math.max(0.5, Math.min(2.8, Number(adjusted.toFixed(2))));
      });
    }
  }, [paper.id, isCropEnabled, fitWidth, docCrop.isCropped, docCrop.widthRatio]);

  const maxBasePageWidth = useMemo(() => {
    const widths = Object.values(pageSizes)
      .map((s) => s.width)
      .filter((w) => Number.isFinite(w) && w > 0);
    if (widths.length === 0) {
      return 612;
    }
    return Math.max(...widths);
  }, [pageSizes]);

  const availablePdfWidth = Math.min(1120, Math.max(240, containerWidth - 52));

  const computedScale = useMemo(() => {
    if (fitWidth) {
      const baseVisibleWidth = maxBasePageWidth * (isCropActive ? docCrop.widthRatio : 1);
      const fitScale = availablePdfWidth / baseVisibleWidth;
      return Math.max(0.5, Math.min(2.8, Number(fitScale.toFixed(3))));
    }
    return manualZoom;
  }, [fitWidth, availablePdfWidth, maxBasePageWidth, isCropActive, docCrop.widthRatio, manualZoom]);

  const resolvePageScale = useCallback(
    (pageSize: PageSize, cropBox?: PageCropBox): number => {
      if (!fitWidth) {
        return computedScale;
      }
      const effectiveWidthRatio = cropBox?.isCropped ? cropBox.widthRatio : 1;
      const basePageWidth =
        Number.isFinite(pageSize.width) && pageSize.width > 0 ? pageSize.width : maxBasePageWidth;
      const pageMaxScale = availablePdfWidth / (basePageWidth * effectiveWidthRatio);
      return Math.max(0.5, Math.min(computedScale, Number(pageMaxScale.toFixed(3))));
    },
    [fitWidth, computedScale, maxBasePageWidth, availablePdfWidth],
  );

  const pageScaleByNum = useMemo(() => {
    const map = new Map<number, number>();
    for (const pageNum of pageNumbers) {
      const pageSize = pageSizes[String(pageNum)] ?? { width: 612, height: 792 };
      const rawPageCrop = isCropActive ? pageCrops[pageNum] : undefined;
      const pageCropBox = rawPageCrop?.isCropped ? rawPageCrop : undefined;
      map.set(pageNum, resolvePageScale(pageSize, pageCropBox));
    }
    return map;
  }, [pageNumbers, pageSizes, isCropActive, pageCrops, resolvePageScale]);

  // Refs for 60fps pointer tracking
  const modeRef = useRef(mode);
  modeRef.current = mode;

  const spotlightRadiusRef = useRef(spotlightRadius);
  spotlightRadiusRef.current = spotlightRadius;

  const scaleRef = useRef(computedScale);
  scaleRef.current = computedScale;

  const pageScalesRef = useRef<Map<number, number>>(pageScaleByNum);
  pageScalesRef.current = pageScaleByNum;

  const useMountedPdfRef = useRef(useMountedPdf);
  useMountedPdfRef.current = useMountedPdf;

  const paperIdRef = useRef(paper.id);
  paperIdRef.current = paper.id;

  const overlayBlockMapRef = useRef(overlayBlockMap);
  overlayBlockMapRef.current = overlayBlockMap;

  const llmStatusRef = useRef(llmStatus);
  llmStatusRef.current = llmStatus;

  const selectedServerModelRef = useRef(selectedServerModel);
  selectedServerModelRef.current = selectedServerModel;

  const apiSettingsRef = useRef(apiSettings);
  apiSettingsRef.current = apiSettings;

  const pointerDownRef = useRef<{
    active: boolean;
    x: number;
    y: number;
    startBlockId: string | null;
    pointerType: string;
  }>({ active: false, x: 0, y: 0, startBlockId: null, pointerType: 'mouse' });
  const isDraggingRef = useRef(false);
  const draggedBlocksRef = useRef<Set<string>>(new Set());
  const clickTimerRef = useRef<number | null>(null);
  const lastClickPosRef = useRef<{ x: number; y: number } | null>(null);
  const lastPointerRef = useRef<{
    x: number;
    y: number;
    inside: boolean;
    pointerType: string;
  }>({
    x: -9999,
    y: -9999,
    inside: false,
    pointerType: 'mouse',
  });
  const lastScratchPosRef = useRef<{ x: number; y: number } | null>(null);
  const rafRef = useRef<number | null>(null);

  const getScratchCanvas = useCallback((): HTMLCanvasElement => {
    if (!veilScratchCanvasRef.current) {
      veilScratchCanvasRef.current = document.createElement('canvas');
    }
    return veilScratchCanvasRef.current;
  }, []);

  const redrawPageWordCanvas = useCallback(
    (pageNum: number): void => {
      const canvas = wordCanvasElsRef.current.get(pageNum);
      if (!canvas) {
        return;
      }
      const words = pageWordsRef.current.get(pageNum) ?? [];
      const spotlightPointer = activeSpotlightPointerByPageRef.current.get(pageNum) ?? null;
      const pageScale = pageScalesRef.current.get(pageNum) ?? scaleRef.current;
      drawWordOverlayCanvas(
        canvas,
        pageNum,
        words,
        spotlightPointer,
        scratchedWordIdsRef.current,
        pageScale,
        pageAlignedCacheRef.current,
        getScratchCanvas(),
      );
    },
    [getScratchCanvas],
  );

  const redrawAllWordCanvases = useCallback((): void => {
    for (const pageNum of wordCanvasElsRef.current.keys()) {
      redrawPageWordCanvas(pageNum);
    }
  }, [redrawPageWordCanvas]);

  const setWords = useCallback((page: number, words: PdfWordItem[]) => {
    rawWords.current.set(page, words);
    const known = masteredRef.current;
    pageWordsRef.current.set(page, known.size ? words.filter((w) =>
      !known.has(termKey(w.lookup_key || w.text)) && !known.has(termKey(w.text))) : words);
    pageAlignedCacheRef.current.delete(page);
  }, []);

  useEffect(() => {
    for (const [page, words] of rawWords.current) setWords(page, words);
    redrawAllWordCanvases();
  }, [mastered, setWords, redrawAllWordCanvases]);

  // Reset per-paper word cache & load authoritative scratched words when switching papers
  useEffect(() => {
    resetPerPaperCachesIfNeeded(paper.id);
    setAligningPages({});
    setPageAlignModes({});
    setPageAlignErrors({});
    setLoadedPagesCount(pageWordsRef.current.size);
    const initPage = initialPageNumRef.current;
    setCurrentVisiblePage(initPage && initPage >= 1 ? initPage : 1);
    lastReportedPageRef.current = initPage && initPage >= 1 ? initPage : 1;
    setRealigningPageNum(null);
    setHighlightedBlockId(null);
    setRefsDrawerOpen(false);
    setHighlightBrushActive(false);
    setHighlightDrag(null);
    setActiveHighlightId(null);
    setActiveHighlightAnchor(null);
    setPulsingHighlightId(null);
    let nextSet: Set<string>;
    if (initialScratchedWordIds !== undefined) {
      nextSet = new Set(initialScratchedWordIds);
      persistScratchedWordIds(paper.id, nextSet);
    } else {
      nextSet = loadScratchedWordIds(paper.id);
    }
    scratchedWordIdsRef.current = nextSet;
    setScratchedWordCount(nextSet.size);
    onScratchedWordsCountChange(nextSet.size);
    redrawAllWordCanvases();

  }, [paper.id, initialScratchedWordIds, onScratchedWordsCountChange, resetPerPaperCachesIfNeeded, redrawAllWordCanvases]);

  // Clear all View A scratched words when user clicks Reset / presses R
  useEffect(() => {
    if (resetNonce === prevResetNonceRef.current) {
      return;
    }
    prevResetNonceRef.current = resetNonce;
    scratchedWordIdsRef.current = new Set();
    persistScratchedWordIds(paper.id, scratchedWordIdsRef.current);
    onScratchedWordIdsChangeRef.current?.([], paper.id);
    setScratchedWordCount(0);
    onScratchedWordsCountChange(0);
    redrawAllWordCanvases();
  }, [resetNonce, paper.id, onScratchedWordsCountChange, redrawAllWordCanvases]);

  const buildAlignPayload = useCallback(
    (pageNum: number, forceRefresh: boolean): AlignPageWordsRequest | null => {
      if (llmStatusRef.current?.configured) {
        return {
          page_num: pageNum,
          force_refresh: forceRefresh,
          use_server_default: true,
          model: selectedServerModelRef.current || undefined,
        };
      }
      const custom = apiSettingsRef.current;
      if (custom.apiKey.trim() && custom.baseUrl.trim() && custom.model.trim()) {
        return {
          page_num: pageNum,
          force_refresh: forceRefresh,
          use_server_default: false,
          base_url: custom.baseUrl.trim(),
          api_key: custom.apiKey.trim(),
          model: custom.model.trim(),
        };
      }
      return null;
    },
    [],
  );

  const getSpotlightMinTop = useCallback((): number => {
    const containerTop = scrollContainerRef.current?.getBoundingClientRect().top ?? 0;
    return Math.max(8, Math.round(containerTop + 4));
  }, []);

  const syncPointerOnPageIfSpotlight = useCallback(
    (pageNum: number): void => {
      if (modeRef.current !== 'spotlight' || !lastPointerRef.current.inside || useMountedPdfRef.current) {
        return;
      }
      const pageEl = pageElsRef.current.get(pageNum);
      if (!pageEl) {
        return;
      }
      const stageRect = pageEl.getBoundingClientRect();
      const visibleRect = getVisiblePageRect(pageEl, stageRect);
      const radius = spotlightRadiusRef.current;
      const { x: effectiveX, y: effectiveY } = applyTouchSpotlightOffset(
        lastPointerRef.current.x,
        lastPointerRef.current.y,
        lastPointerRef.current.pointerType,
        radius,
        getSpotlightMinTop(),
      );
      const reach = radius <= 20 ? Math.max(radius * 3.6, 72) : radius + 12;
      if (circleIntersectsRect(effectiveX, effectiveY, reach, visibleRect)) {
        const wordCanvas = wordCanvasElsRef.current.get(pageNum);
        const coordRect =
          wordCanvas && wordCanvas.clientWidth > 0 ? wordCanvas.getBoundingClientRect() : stageRect;
        const cssScaleX =
          wordCanvas && wordCanvas.clientWidth > 0 && coordRect.width > 0
            ? wordCanvas.clientWidth / coordRect.width
            : 1;
        const cssScaleY =
          wordCanvas && wordCanvas.clientHeight > 0 && coordRect.height > 0
            ? wordCanvas.clientHeight / coordRect.height
            : 1;
        activeSpotlightPointerByPageRef.current.set(pageNum, {
          lx: (effectiveX - coordRect.left) * cssScaleX,
          ly: (effectiveY - coordRect.top) * cssScaleY,
          radius,
        });
      } else {
        activeSpotlightPointerByPageRef.current.delete(pageNum);
      }
    },
    [getSpotlightMinTop],
  );

  const handleWordCanvasResized = useCallback(
    (pageNum: number): void => {
      syncPointerOnPageIfSpotlight(pageNum);
      redrawPageWordCanvas(pageNum);
    },
    [syncPointerOnPageIfSpotlight, redrawPageWordCanvas],
  );

  const requestPageAiAlignment = useCallback(
    async (pageNum: number, forceRefresh: boolean): Promise<void> => {
      if (aligningPagesRef.current.has(pageNum)) {
        return;
      }
      const payload = buildAlignPayload(pageNum, forceRefresh);
      if (!payload) {
        return;
      }

      const currentPaperId = paperIdRef.current;
      aligningPagesRef.current.add(pageNum);
      setAligningPages((prev) => ({ ...prev, [pageNum]: true }));
      setPageAlignErrors((prev) => {
        if (!(pageNum in prev)) {
          return prev;
        }
        const next = { ...prev };
        delete next[pageNum];
        return next;
      });
      if (forceRefresh) {
        setRealigningPageNum(pageNum);
      }

      try {
        const res = await alignPaperPageWords(currentPaperId, payload);
        if (paperIdRef.current !== currentPaperId) {
          return;
        }
        const alignmentMode: PageAlignmentMode = res.alignment_mode ?? 'ai_cached';
        setWords(pageNum, res.words);
        pageAlignmentModeRef.current.set(pageNum, alignmentMode);
        setPageAlignModes((prev) => ({ ...prev, [pageNum]: alignmentMode }));
        setPageAlignErrors((prev) => {
          if (!(pageNum in prev)) {
            return prev;
          }
          const next = { ...prev };
          delete next[pageNum];
          return next;
        });
        setLoadedPagesCount(pageWordsRef.current.size);
        syncPointerOnPageIfSpotlight(pageNum);
        redrawPageWordCanvas(pageNum);
      } catch (err: unknown) {
        if (paperIdRef.current === currentPaperId) {
          attemptedAutoAlignPagesRef.current.delete(pageNum);
          const detail = err instanceof Error ? err.message : 'AI 语境对齐请求失败';
          setPageAlignErrors((prev) => ({
            ...prev,
            [pageNum]: { message: detail, forceRefresh },
          }));
        }
      } finally {
        if (paperIdRef.current === currentPaperId) {
          aligningPagesRef.current.delete(pageNum);
          setAligningPages((prev) => {
            if (!prev[pageNum]) {
              return prev;
            }
            const next = { ...prev };
            delete next[pageNum];
            return next;
          });
          if (forceRefresh) {
            setRealigningPageNum((prev) => (prev === pageNum ? null : prev));
          }
        }
      }
    },
    [buildAlignPayload, redrawPageWordCanvas, syncPointerOnPageIfSpotlight, setWords],
  );

  // Lazy load page words + auto-trigger Scheme A contextual AI phrase alignment when offline & API ready
  const ensurePageWords = useCallback(
    (pageNum: number): void => {
      const currentPaperId = paperIdRef.current;
      resetPerPaperCachesIfNeeded(currentPaperId);
      if (pageWordsRef.current.has(pageNum) || loadingPagesRef.current.has(pageNum)) {
        return;
      }
      loadingPagesRef.current.add(pageNum);

      void getPaperPageWords(currentPaperId, pageNum)
        .then((res) => {
          if (paperIdRef.current !== currentPaperId) {
            return;
          }
          setWords(pageNum, res.words);
          const alignmentMode: PageAlignmentMode = res.alignment_mode ?? 'offline';
          pageAlignmentModeRef.current.set(pageNum, alignmentMode);
          setPageAlignModes((prev) => ({ ...prev, [pageNum]: alignmentMode }));
          setLoadedPagesCount(pageWordsRef.current.size);
          syncPointerOnPageIfSpotlight(pageNum);
          redrawPageWordCanvas(pageNum);

          if (
            autoAlign && alignmentMode === 'offline' &&
            !attemptedAutoAlignPagesRef.current.has(pageNum) &&
            buildAlignPayload(pageNum, false) !== null
          ) {
            attemptedAutoAlignPagesRef.current.add(pageNum);
            void requestPageAiAlignment(pageNum, false);
          }
        })
        .catch(() => {
          // Allow retry on next scroll/interaction
          loadingPagesRef.current.delete(pageNum);
        });
    },
    [
      buildAlignPayload, autoAlign, setWords,
      redrawPageWordCanvas,
      requestPageAiAlignment,
      resetPerPaperCachesIfNeeded,
      syncPointerOnPageIfSpotlight,
    ],
  );

  // If server LLM status finishes loading after initial page words arrived in offline mode, auto-align them
  useEffect(() => {
    if (!hasApiAvailable || !autoAlign) {
      return;
    }
    for (const [pageNum, alignMode] of pageAlignmentModeRef.current.entries()) {
      if (
        alignMode === 'offline' &&
        !attemptedAutoAlignPagesRef.current.has(pageNum) &&
        !aligningPagesRef.current.has(pageNum)
      ) {
        attemptedAutoAlignPagesRef.current.add(pageNum);
        void requestPageAiAlignment(pageNum, false);
      }
    }
  }, [autoAlign, hasApiAvailable, paper.id, requestPageAiAlignment]);

  useEffect(() => {
    return () => {
      if (clickTimerRef.current !== null) {
        window.clearTimeout(clickTimerRef.current);
      }
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
      if (hlPulseTimerRef.current !== null) {
        window.clearTimeout(hlPulseTimerRef.current);
      }
    };
  }, []);

  const releasePage = useCallback((pageNum: number) => {
    pageAlignedCacheRef.current.delete(pageNum);
    activeSpotlightPointerByPageRef.current.delete(pageNum);
  }, []);

  const saveScratches = useCallback(() => {
    const words = scratchedWordIdsRef.current;
    setScratchedWordCount(words.size);
    onScratchedWordsCountChange(words.size);
    persistScratchedWordIds(paperIdRef.current, words);
    onScratchedWordIdsChangeRef.current?.([...words], paperIdRef.current);
  }, [onScratchedWordsCountChange]);

  const restoreMountedMarks = useCallback((pageNum: number, canvas: HTMLCanvasElement) => {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const prefix = `m${pageNum}_`;
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    for (const mark of scratchedWordIdsRef.current) {
      if (!mark.startsWith(prefix)) continue;
      const [x, y, r] = mark.slice(prefix.length).split('_').map(Number);
      if (x === undefined || y === undefined || !r || r < 0 || ![x, y, r].every(Number.isFinite)) continue;
      ctx.beginPath();
      ctx.arc(x * canvas.width / 4096, y * canvas.height / 4096, r * canvas.width / 4096, 0, 2 * Math.PI);
      ctx.fill();
    }
    ctx.restore();
  }, []);

  const registerPageEl = useCallback((pageNum: number, el: HTMLDivElement | null): void => {
    if (el) {
      pageElsRef.current.set(pageNum, el);
    } else {
      pageElsRef.current.delete(pageNum);
    }
  }, []);

  const registerWordCanvasEl = useCallback(
    (pageNum: number, el: HTMLCanvasElement | null): void => {
      if (el) {
        wordCanvasElsRef.current.set(pageNum, el);
      } else {
        wordCanvasElsRef.current.delete(pageNum);
      }
    },
    [],
  );

  const registerTopCanvasEl = useCallback(
    (pageNum: number, el: HTMLCanvasElement | null): void => {
      if (el) {
        topCanvasElsRef.current.set(pageNum, el);
      } else {
        topCanvasElsRef.current.delete(pageNum);
      }
    },
    [],
  );

  const registerBlockEl = useCallback((blockId: string, el: HTMLDivElement | null): void => {
    if (el) {
      blockElsRef.current.set(blockId, el);
    } else {
      blockElsRef.current.delete(blockId);
    }
  }, []);

  const clearSpotlightMasks = useCallback((): void => {
    const activePages = Array.from(activeSpotlightPointerByPageRef.current.keys());
    activeSpotlightPointerByPageRef.current.clear();
    for (const pageNum of activePages) {
      redrawPageWordCanvas(pageNum);
    }
    for (const canvas of topCanvasElsRef.current.values()) {
      canvas.classList.remove('mounted-spotlight-masked');
      canvas.removeAttribute('data-spotlight-active');
      canvas.style.removeProperty('--lx');
      canvas.style.removeProperty('--ly');
      canvas.style.removeProperty('--lens-r');
    }
    const mountedRing = mountedVeilRingRef.current;
    if (mountedRing) {
      mountedRing.classList.remove('is-visible');
    }
  }, [redrawPageWordCanvas]);

  const applySpotlightAt = useCallback(
    (clientX: number, clientY: number, pointerType = 'mouse'): void => {
      const radius = spotlightRadiusRef.current;
      const mounted = useMountedPdfRef.current;
      const { x: effectiveX, y: effectiveY } = applyTouchSpotlightOffset(
        clientX,
        clientY,
        pointerType,
        radius,
        getSpotlightMinTop(),
      );
      const reach = radius <= 20 ? Math.max(radius * 3.6, 72) : radius + 12;
      let anyMountedMasked = false;

      for (const [pageNum, pageEl] of pageElsRef.current.entries()) {
        const stageRect = pageEl.getBoundingClientRect();
        const visibleRect = getVisiblePageRect(pageEl, stageRect);
        const intersects = circleIntersectsRect(effectiveX, effectiveY, reach, visibleRect);

        if (mounted) {
          const topCanvas = topCanvasElsRef.current.get(pageNum);
          if (!topCanvas) {
            continue;
          }
          if (intersects) {
            const topRect = topCanvas.getBoundingClientRect();
            const coordRect =
              topRect.width > 0 && topRect.height > 0 ? topRect : stageRect;
            const rawLx = effectiveX - coordRect.left;
            const rawLy = effectiveY - coordRect.top;
            topCanvas.style.setProperty('--lx', `${rawLx.toFixed(1)}px`);
            topCanvas.style.setProperty('--ly', `${rawLy.toFixed(1)}px`);
            topCanvas.style.setProperty('--lens-r', `${radius}px`);
            topCanvas.classList.add('mounted-spotlight-masked');
            topCanvas.setAttribute('data-spotlight-active', 'true');
            anyMountedMasked = true;
          } else if (topCanvas.classList.contains('mounted-spotlight-masked')) {
            topCanvas.classList.remove('mounted-spotlight-masked');
            topCanvas.removeAttribute('data-spotlight-active');
          }
          continue;
        }

        if (!intersects) {
          if (activeSpotlightPointerByPageRef.current.has(pageNum)) {
            activeSpotlightPointerByPageRef.current.delete(pageNum);
            redrawPageWordCanvas(pageNum);
          }
          continue;
        }

        const words = pageWordsRef.current.get(pageNum);
        if (!words) {
          ensurePageWords(pageNum);
          continue;
        }

        const wordCanvas = wordCanvasElsRef.current.get(pageNum);
        const coordRect =
          wordCanvas && wordCanvas.clientWidth > 0 ? wordCanvas.getBoundingClientRect() : stageRect;
        const cssScaleX =
          wordCanvas && wordCanvas.clientWidth > 0 && coordRect.width > 0
            ? wordCanvas.clientWidth / coordRect.width
            : 1;
        const cssScaleY =
          wordCanvas && wordCanvas.clientHeight > 0 && coordRect.height > 0
            ? wordCanvas.clientHeight / coordRect.height
            : 1;
        activeSpotlightPointerByPageRef.current.set(pageNum, {
          lx: (effectiveX - coordRect.left) * cssScaleX,
          ly: (effectiveY - coordRect.top) * cssScaleY,
          radius,
        });
        redrawPageWordCanvas(pageNum);
      }

      const mountedRing = mountedVeilRingRef.current;
      if (mountedRing) {
        if (mounted && anyMountedMasked) {
          const half = (radius * 2.12) / 2;
          const blurPx = Math.max(1.5, Math.min(2.4, 1.5 + (radius - 12) * 0.006));
          mountedRing.style.setProperty('--veil-r', `${radius}px`);
          mountedRing.style.setProperty('--veil-blur', `${blurPx.toFixed(2)}px`);
          mountedRing.style.transform = `translate3d(${(effectiveX - half).toFixed(1)}px, ${(effectiveY - half).toFixed(1)}px, 0)`;
          mountedRing.classList.add('is-visible');
        } else {
          mountedRing.classList.remove('is-visible');
        }
      }
    },
    [ensurePageWords, getSpotlightMinTop, redrawPageWordCanvas],
  );

  const applyScratchAt = useCallback(
    (clientX: number, clientY: number): void => {
      const brushRadius = Math.max(6, Math.min(36, Math.round(spotlightRadiusRef.current * 0.45)));

      // Linearly interpolate intermediate sample points (~8px step) so fast swipes never skip words
      const samples: Array<{ x: number; y: number }> = [];
      const prev = lastScratchPosRef.current;
      if (prev) {
        const dx = clientX - prev.x;
        const dy = clientY - prev.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 8 && dist <= 480) {
          const steps = Math.max(1, Math.ceil(dist / 8));
          for (let step = 1; step <= steps; step += 1) {
            const t = step / steps;
            samples.push({ x: prev.x + dx * t, y: prev.y + dy * t });
          }
        } else {
          samples.push({ x: clientX, y: clientY });
        }
      } else {
        samples.push({ x: clientX, y: clientY });
      }
      lastScratchPosRef.current = { x: clientX, y: clientY };

      let minX = clientX;
      let maxX = clientX;
      let minY = clientY;
      let maxY = clientY;
      for (const pt of samples) {
        if (pt.x < minX) minX = pt.x;
        if (pt.x > maxX) maxX = pt.x;
        if (pt.y < minY) minY = pt.y;
        if (pt.y > maxY) maxY = pt.y;
      }

      // Mounted External PDF Mode: erase top English PDF canvas smoothly along interpolated path
      if (useMountedPdfRef.current) {
        const before = scratchedWordIdsRef.current.size;
        for (const [pageNum, pageEl] of pageElsRef.current.entries()) {
          const stageRect = pageEl.getBoundingClientRect();
          const visibleRect = getVisiblePageRect(pageEl, stageRect);
          if (
            visibleRect.right < minX - brushRadius ||
            visibleRect.left > maxX + brushRadius ||
            visibleRect.bottom < minY - brushRadius ||
            visibleRect.top > maxY + brushRadius
          ) {
            continue;
          }
          const topCanvas = topCanvasElsRef.current.get(pageNum);
          const ctx = topCanvas?.getContext('2d');
          const topRect = topCanvas?.getBoundingClientRect() ?? stageRect;
          const coordRect =
            topRect.width > 0 && topRect.height > 0 ? topRect : stageRect;
          if (!topCanvas || !topCanvas.width || !ctx || coordRect.width <= 0 || coordRect.height <= 0) {
            continue;
          }
          const scaleX = topCanvas.width / coordRect.width;
          const scaleY = topCanvas.height / coordRect.height;
          const r = brushRadius * scaleX;

          ctx.save();
          ctx.globalCompositeOperation = 'destination-out';
          for (const pt of samples) {
            if (!circleIntersectsRect(pt.x, pt.y, brushRadius, visibleRect)) {
              continue;
            }
            const cx = (pt.x - coordRect.left) * scaleX;
            const cy = (pt.y - coordRect.top) * scaleY;
            ctx.beginPath();
            const mark = [cx / topCanvas.width, cy / topCanvas.height, r / topCanvas.width]
              .map((v) => Math.round(4096 * v)).join('_');
            scratchedWordIdsRef.current.add(`m${pageNum}_${mark}`);
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }
        if (before !== scratchedWordIdsRef.current.size) saveScratches();
        return;
      }

      // Word-Level Persistent Scratch-Off: interpolate along pointer path to prevent skipping words
      const hits: Hit[] = [];
      let addedAny = false;
      const pad = brushRadius + 6;
      for (const [pageNum, pageEl] of pageElsRef.current.entries()) {
        const stageRect = pageEl.getBoundingClientRect();
        const visibleRect = getVisiblePageRect(pageEl, stageRect);
        if (
          visibleRect.right < minX - pad ||
          visibleRect.left > maxX + pad ||
          visibleRect.bottom < minY - pad ||
          visibleRect.top > maxY + pad
        ) {
          continue;
        }
        const words = pageWordsRef.current.get(pageNum);
        if (!words) {
          ensurePageWords(pageNum);
          continue;
        }

        const wordCanvas = wordCanvasElsRef.current.get(pageNum);
        const coordRect =
          wordCanvas && wordCanvas.clientWidth > 0 ? wordCanvas.getBoundingClientRect() : stageRect;
        let pageChanged = false;
        for (const pt of samples) {
          if (!circleIntersectsRect(pt.x, pt.y, pad, visibleRect)) {
            continue;
          }
          const hitIds = findHitWordIds(
            words,
            pt.x - coordRect.left,
            pt.y - coordRect.top,
            coordRect.width,
            coordRect.height,
            brushRadius,
            12,
          );
          for (const wid of hitIds) {
            if (!scratchedWordIdsRef.current.has(wid)) {
              scratchedWordIdsRef.current.add(wid);
              const word = words.find((w) => w.id === wid);
              if (word) {
                const x = (word.x0 + word.x1) / 2, y = (word.y0 + word.y1) / 2;
                const block = overlayBlocksByPage.get(pageNum)?.find((b) =>
                  x >= b.normLeft && x <= b.normLeft + b.normWidth && y >= b.normTop && y <= b.normTop + b.normHeight);
                const sentence = block?.sentences.find((s) => s.source_text.toLowerCase().includes(word.text.toLowerCase()));
                hits.push({ mode: 'scratch', term: word.lookup_key || word.text, zh: word.zh,
                  page_num: pageNum, context: sentence?.source_text ?? block?.block.source_text ?? word.text });
              }
              pageChanged = true;
              addedAny = true;
            }
          }
        }
        if (pageChanged) {
          redrawPageWordCanvas(pageNum);
        }
      }

      if (addedAny) {
        saveScratches();
        recordWords(paperIdRef.current, hits);
      }
    },
    [ensurePageWords, redrawPageWordCanvas, saveScratches, recordWords, overlayBlocksByPage],
  );

  // Sync spotlight on mode / radius / under-layer / zoom / crop change
  useEffect(() => {
    if (mode !== 'spotlight') {
      clearSpotlightMasks();
    }
    if (mode !== 'scratch') {
      lastScratchPosRef.current = null;
    }
    if (mode === 'spotlight' && lastPointerRef.current.inside) {
      applySpotlightAt(
        lastPointerRef.current.x,
        lastPointerRef.current.y,
        lastPointerRef.current.pointerType,
      );
    }
  }, [
    mode,
    spotlightRadius,
    useMountedPdf,
    computedScale,
    isCropActive,
    pageScaleByNum,
    clearSpotlightMasks,
    applySpotlightAt,
  ]);

  // Restore last reading page ONCE per paper once PDF pages are mounted
  useEffect(() => {
    if (isLoadingPdf || pdfLoadError || !originalPdf) {
      return;
    }
    if (restoredInitialPagePaperRef.current === paper.id || jumpToPageRequest) {
      return;
    }
    restoredInitialPagePaperRef.current = paper.id;
    const targetPage =
      initialPageNum && initialPageNum > 1
        ? Math.min(originalPdf.numPages, initialPageNum)
        : 1;
    lastReportedPageRef.current = targetPage;
    if (targetPage <= 1) {
      return;
    }
    const rafId = window.requestAnimationFrame(() => {
      const container = scrollContainerRef.current;
      if (!container) {
        return;
      }
      const targetEl = container.querySelector<HTMLElement>(
        `[data-pdf-page-num="${targetPage}"]`,
      );
      if (targetEl) {
        targetEl.scrollIntoView({ behavior: 'instant', block: 'start' });
        ensurePageWords(targetPage);
        setCurrentVisiblePage(targetPage);
      }
    });
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [isLoadingPdf, pdfLoadError, originalPdf, paper.id, initialPageNum, ensurePageWords]);

  // Smooth jump to requested page / block from Notes, Search, Outline, or References
  useEffect(() => {
    if (!jumpToPageRequest || !originalPdf || isLoadingPdf) {
      return;
    }
    const container = scrollContainerRef.current;
    if (!container) {
      return;
    }
    ensurePageWords(jumpToPageRequest.pageNum);
    setCurrentVisiblePage(jumpToPageRequest.pageNum);
    lastReportedPageRef.current = jumpToPageRequest.pageNum;
    onCurrentPageChangeRef.current?.(jumpToPageRequest.pageNum);

    if (jumpToPageRequest.blockId) {
      const escapedBlockId =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(jumpToPageRequest.blockId)
          : jumpToPageRequest.blockId.replace(/["\\]/g, '\\$&');
      const blockEl =
        blockElsRef.current.get(jumpToPageRequest.blockId) ??
        container.querySelector<HTMLElement>(
          `[data-pdf-block-id="${escapedBlockId}"]`,
        );
      if (blockEl) {
        scrollTarget(blockEl, 'center');
        if (highlightTimerRef.current !== null) {
          window.clearTimeout(highlightTimerRef.current);
        }
        setHighlightedBlockId(jumpToPageRequest.blockId);
        highlightTimerRef.current = window.setTimeout(() => {
          setHighlightedBlockId(null);
          highlightTimerRef.current = null;
        }, 2000);
        return;
      }
    }
    const targetEl = container.querySelector<HTMLElement>(
      `[data-pdf-page-num="${jumpToPageRequest.pageNum}"]`,
    );
    if (targetEl) {
      scrollTarget(targetEl, 'start');
    }
  }, [jumpToPageRequest, ensurePageWords, originalPdf, isLoadingPdf]);

  // Close Quick References drawer on click outside or Escape
  useEffect(() => {
    if (!refsDrawerOpen) {
      return;
    }
    const onPointerDownOutside = (e: PointerEvent): void => {
      const target = e.target;
      if (!(target instanceof Node)) {
        return;
      }
      if (refsDrawerWrapRef.current?.contains(target)) {
        return;
      }
      if (refsDrawerPanelRef.current?.contains(target)) {
        return;
      }
      setRefsDrawerOpen(false);
    };
    const onEsc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setRefsDrawerOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDownOutside);
    window.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('pointerdown', onPointerDownOutside);
      window.removeEventListener('keydown', onEsc);
    };
  }, [refsDrawerOpen]);

  // Keep spotlight aligned & track currently visible page during scroll
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) {
      return;
    }
    const updateVisiblePage = (): void => {
      if (pageElsRef.current.size === 0) {
        return;
      }
      const cRect = container.getBoundingClientRect();
      const viewportMidY = cRect.top + cRect.height * 0.45;
      let bestPage = 1;
      let bestDist = Number.POSITIVE_INFINITY;
      for (const [pageNum, el] of pageElsRef.current.entries()) {
        const r = el.getBoundingClientRect();
        const dist = Math.max(r.top - viewportMidY, viewportMidY - r.bottom, 0);
        if (dist < bestDist) {
          bestDist = dist;
          bestPage = pageNum;
        }
      }
      setCurrentVisiblePage((prev) => (prev === bestPage ? prev : bestPage));
      if (lastReportedPageRef.current !== bestPage) {
        lastReportedPageRef.current = bestPage;
        onCurrentPageChangeRef.current?.(bestPage);
      }
    };

    const handleScroll = (): void => {
      lastScratchPosRef.current = null;
      updateVisiblePage();
      if (modeRef.current === 'spotlight' && lastPointerRef.current.inside) {
        applySpotlightAt(
          lastPointerRef.current.x,
          lastPointerRef.current.y,
          lastPointerRef.current.pointerType,
        );
      }
    };
    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => container.removeEventListener('scroll', handleScroll);
  }, [applySpotlightAt]);

  const computeDragSelection = useCallback(
    (x1: number, y1: number, x2: number, y2: number, startBlockId: string | null): void => {
      const minX = Math.min(x1, x2) - 4;
      const maxX = Math.max(x1, x2) + 4;
      const minY = Math.min(y1, y2) - 4;
      const maxY = Math.max(y1, y2) + 4;

      const selected = new Set<string>();
      if (startBlockId) {
        selected.add(startBlockId);
      }
      for (const [blockId, el] of blockElsRef.current.entries()) {
        const rect = el.getBoundingClientRect();
        if (
          rect.right >= minX &&
          rect.left <= maxX &&
          rect.bottom >= minY &&
          rect.top <= maxY
        ) {
          selected.add(blockId);
        }
      }

      const prev = draggedBlocksRef.current;
      let changed = prev.size !== selected.size;
      if (!changed) {
        for (const id of selected) {
          if (!prev.has(id)) {
            changed = true;
            break;
          }
        }
      }
      if (changed) {
        draggedBlocksRef.current = selected;
        setDragSelectedBlockIds(new Set(selected));
      }
    },
    [],
  );

  const openGlossForBlock = useCallback(
    async (blockId: string): Promise<void> => {
      const blockData = overlayBlockMapRef.current.get(blockId);
      if (!blockData || blockData.sentences.length === 0) {
        return;
      }
      const firstSeq = blockData.sentences[0]?.seq_id ?? null;
      setActiveGlossBlockId(blockId);
      setActiveGlossSeqId(firstSeq);
      if (firstSeq) {
        await onRequestGloss([firstSeq]);
      }
    },
    [onRequestGloss],
  );

  const handleSelectGlossSeq = useCallback(
    (seqId: string): void => {
      setActiveGlossSeqId(seqId);
      void onRequestGloss([seqId]);
    },
    [onRequestGloss],
  );

  // Exit highlight brush automatically when user switches away from browse mode,
  // and enforce strict mutual exclusion between active ink writing, highlightBrushActive, and spotlight/scratch/gloss modes.
  useEffect(() => {
    const prevInkActive = prevInkActiveRef.current;
    const prevMode = prevModeRef.current;
    prevInkActiveRef.current = isInkActive;
    prevModeRef.current = mode;

    if (isInkActive && (!prevInkActive || (prevMode === mode && mode !== 'browse'))) {
      if (highlightBrushActiveRef.current) {
        setHighlightBrushActive(false);
        setHighlightDrag(null);
      }
      setActiveHighlightId(null);
      setActiveHighlightAnchor(null);
      if (mode !== 'browse') {
        onModeChange('browse');
        clearSpotlightMasks();
      }
      return;
    }

    if (mode !== 'browse') {
      if (highlightBrushActiveRef.current) {
        setHighlightBrushActive(false);
        setHighlightDrag(null);
      }
      if (prevMode === 'browse' && isInkActive) {
        onInkToolChange?.('off');
      }
    }
  }, [mode, isInkActive, onModeChange, onInkToolChange, clearSpotlightMasks]);

  // Escape exits active ink tool or highlight brush mode
  useEffect(() => {
    if (!highlightBrushActive && !isInkActive) {
      return;
    }
    const onEsc = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented) {
        return;
      }
      if (
        document.querySelector(
          '.modal-backdrop, .search-popover, .research-drawer, .pl-dialog, .quick-note-popover, .pl-ink-lasso-popover',
        )
      ) {
        return;
      }
      if (isInkActive) {
        onInkToolChange?.('off');
        return;
      }
      if (highlightBrushActive) {
        setHighlightBrushActive(false);
        setHighlightDrag(null);
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [highlightBrushActive, isInkActive, onInkToolChange]);

  const activeInkStyle = useMemo(
    () =>
      resolveInkStrokeStyle(
        inkTool === 'highlighter' ? 'highlighter' : 'pen',
        inkPenColor,
        inkHighlighterColor,
        inkWidthPreset,
      ),
    [inkTool, inkPenColor, inkHighlighterColor, inkWidthPreset],
  );

  const pdfInkByPage = useMemo(() => {
    const map = new Map<number, InkStrokeItem[]>();
    for (const stroke of inkStrokes) {
      if (stroke.layer !== 'pdf') {
        continue;
      }
      const list = map.get(stroke.page_num);
      if (list) {
        list.push(stroke);
      } else {
        map.set(stroke.page_num, [stroke]);
      }
    }
    return map;
  }, [inkStrokes]);

  const currentPagePdfStrokeCount = (pdfInkByPage.get(currentVisiblePage) ?? []).length;
  const currentPageScratchpadStrokeCount = useMemo(
    () =>
      inkStrokes.filter((s) => s.layer === 'scratchpad' && s.page_num === currentVisiblePage)
        .length,
    [inkStrokes, currentVisiblePage],
  );
  const { totalPdfStrokeCount, totalScratchpadStrokeCount } = useMemo(() => {
    let pdfCount = 0;
    let scratchpadCount = 0;
    for (const s of inkStrokes) {
      if (s.layer === 'scratchpad') {
        scratchpadCount += 1;
      } else {
        pdfCount += 1;
      }
    }
    return { totalPdfStrokeCount: pdfCount, totalScratchpadStrokeCount: scratchpadCount };
  }, [inkStrokes]);

  // Group highlights by page for O(1) lookup per page layer
  const safeHighlights = highlights ?? [];
  const highlightsByPage = useMemo(() => {
    const map = new Map<number, HighlightItem[]>();
    for (const hl of safeHighlights) {
      const list = map.get(hl.page_num);
      if (list) {
        list.push(hl);
      } else {
        map.set(hl.page_num, [hl]);
      }
    }
    return map;
  }, [safeHighlights]);

  // Group Q&A history items by page for O(1) lookup per page layer
  const askHistoryByPage = useMemo(() => {
    const map = new Map<number, AskHistoryItem[]>();
    if (!askHistory || askHistory.length === 0) {
      return map;
    }
    for (const item of askHistory) {
      const list = map.get(item.page_num);
      if (list) {
        list.push(item);
      } else {
        map.set(item.page_num, [item]);
      }
    }
    return map;
  }, [askHistory]);

  const activeHighlight = useMemo(() => {
    if (!activeHighlightId) {
      return null;
    }
    return safeHighlights.find((hl) => hl.id === activeHighlightId) ?? null;
  }, [activeHighlightId, safeHighlights]);

  // Jump & pulse when Notes panel requests focusing a highlight
  useEffect(() => {
    if (!focusedHighlight || !originalPdf || isLoadingPdf) {
      return;
    }
    const container = scrollContainerRef.current;
    if (!container) {
      return;
    }
    ensurePageWords(focusedHighlight.pageNum);
    setCurrentVisiblePage(focusedHighlight.pageNum);
    lastReportedPageRef.current = focusedHighlight.pageNum;
    onCurrentPageChangeRef.current?.(focusedHighlight.pageNum);

    const escapedHlId =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(focusedHighlight.id)
        : focusedHighlight.id.replace(/["\\]/g, '\\$&');
    const hlEl = container.querySelector<HTMLElement>(`[data-pl-hl-id="${escapedHlId}"]`);
    if (hlEl) {
      scrollTarget(hlEl, 'center');
    } else {
      const pageEl = container.querySelector<HTMLElement>(
        `[data-pdf-page-num="${focusedHighlight.pageNum}"]`,
      );
      if (pageEl) {
        scrollTarget(pageEl, 'center');
      }
    }

    if (hlPulseTimerRef.current !== null) {
      window.clearTimeout(hlPulseTimerRef.current);
    }
    setPulsingHighlightId(focusedHighlight.id);
    hlPulseTimerRef.current = window.setTimeout(() => {
      setPulsingHighlightId(null);
      hlPulseTimerRef.current = null;
    }, 2400);
  }, [focusedHighlight, ensurePageWords, originalPdf, isLoadingPdf]);

  const extractHighlightQuoteAndBlock = useCallback(
    (pageNum: number, box: Box): { quoteText: string; blockId: string | null } => {
      const [bx0, by0, bx1, by1] = box;
      const pageWords = pageWordsRef.current.get(pageNum) ?? [];
      const insideWords = pageWords.filter((w) => {
        const cx = (w.x0 + w.x1) / 2;
        const cy = (w.y0 + w.y1) / 2;
        return cx >= bx0 && cx <= bx1 && cy >= by0 && cy <= by1;
      });

      insideWords.sort((a, b) => {
        const lineDiff = a.y0 - b.y0;
        if (Math.abs(lineDiff) > 0.009) {
          return lineDiff;
        }
        return a.x0 - b.x0;
      });

      let quoteText = insideWords
        .map((w) => w.text.trim())
        .filter((t) => t.length > 0)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();

      let bestBlockId: string | null = null;
      let bestBlockText = '';
      let bestArea = 0;
      const pageBlocks = overlayBlocksByPage.get(pageNum) ?? [];
      for (const item of pageBlocks) {
        const ix0 = Math.max(bx0, item.normLeft);
        const iy0 = Math.max(by0, item.normTop);
        const ix1 = Math.min(bx1, item.normLeft + item.normWidth);
        const iy1 = Math.min(by1, item.normTop + item.normHeight);
        if (ix1 > ix0 && iy1 > iy0) {
          const area = (ix1 - ix0) * (iy1 - iy0);
          if (area > bestArea) {
            bestArea = area;
            bestBlockId = item.block.id;
            bestBlockText = (
              item.sentences.map((s) => s.source_text).join(' ').trim() ||
              item.block.source_text.trim()
            );
          }
        }
      }

      if (!quoteText && bestBlockText) {
        quoteText = bestBlockText.length > 260
          ? `${bestBlockText.slice(0, 259).trimEnd()}…`
          : bestBlockText;
      }

      return { quoteText, blockId: bestBlockId };
    },
    [overlayBlocksByPage],
  );

  const handleToggleHighlightBrush = useCallback((): void => {
    setHighlightBrushActive((prev) => {
      const next = !prev;
      if (next) {
        onInkToolChange?.('off');
        if (modeRef.current !== 'browse') {
          onModeChange('browse');
          clearSpotlightMasks();
        }
      } else {
        setHighlightDrag(null);
      }
      return next;
    });
  }, [onInkToolChange, onModeChange, clearSpotlightMasks]);

  const handlePdfLassoAction = useCallback(
    (action: InkLassoActionType, payload: InkLassoActionPayload): void => {
      if (!onLassoAction) {
        return;
      }
      const { quoteText, blockId } = extractHighlightQuoteAndBlock(payload.pageNum, payload.bbox);
      const matchedBlock = blockId ? overlayBlockMapRef.current.get(blockId) ?? null : null;
      const translatedText = matchedBlock
        ? matchedBlock.sentences
            .map((s) => (s.translated_text ?? '').trim())
            .filter((t) => t.length > 0)
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim()
        : '';
      onLassoAction(action, payload, quoteText, {
        translatedText: translatedText || undefined,
        blockId,
        seqId: matchedBlock?.sentences[0]?.seq_id,
      });
    },
    [extractHighlightQuoteAndBlock, onLassoAction],
  );

  const resolveQuickNoteAt = useCallback(
    (target: EventTarget | null, clientX: number, clientY: number): QuickNoteDraft | null => {
      const stage = target instanceof Element ? target.closest('.pdf-page-stage') : null;
      if (stage && references) {
        const page = Number(stage.closest('[data-pdf-page-num]')?.getAttribute('data-pdf-page-num'));
        const bounds = stage.getBoundingClientRect();
        if (bounds.width > 0 && bounds.height > 0) {
          const x = (clientX - bounds.left) / bounds.width;
          const y = (clientY - bounds.top) / bounds.height;
          const eq = references.equations.find(
            (q) =>
              q.page_num === page &&
              q.bbox &&
              q.bbox[0] <= x &&
              x <= q.bbox[2] &&
              q.bbox[1] <= y &&
              y <= q.bbox[3],
          );
          if (eq && !isInteractiveTarget(target)) {
            return { x: clientX, y: clientY, pageNum: page, equation: eq, sourceText: eq.text };
          }
        }
      }
      if (isInteractiveTarget(target)) {
        return null;
      }
      const blockId = findBlockIdFromTarget(target);
      let matchedBlock: OverlayBlockData | null = blockId
        ? overlayBlockMapRef.current.get(blockId) ?? null
        : null;

      let fallbackPageNum: number | null = null;
      if (!matchedBlock && target instanceof Element) {
        const pageShell = target.closest('[data-pdf-page-num]');
        const rawPage = pageShell?.getAttribute('data-pdf-page-num');
        if (rawPage) {
          const parsedPage = Number(rawPage);
          if (Number.isFinite(parsedPage) && parsedPage >= 1) {
            fallbackPageNum = parsedPage;
            const pageBlocks = overlayBlocksByPage.get(parsedPage) ?? [];
            let bestDistSq = 48 * 48;
            for (const candidate of pageBlocks) {
              const el = blockElsRef.current.get(candidate.block.id);
              if (!el) {
                continue;
              }
              const r = el.getBoundingClientRect();
              const dSq = squaredDistToBox(clientX, clientY, r.left, r.top, r.right, r.bottom);
              if (dSq <= bestDistSq) {
                bestDistSq = dSq;
                matchedBlock = candidate;
              }
            }
          }
        }
      }

      if (matchedBlock) {
        const sourceText =
          matchedBlock.sentences.map((s) => s.source_text).join(' ').trim() ||
          matchedBlock.block.source_text.trim();
        const translatedText = matchedBlock.sentences
          .map((s) => s.translated_text ?? '')
          .map((t) => t.trim())
          .filter((t) => t.length > 0)
          .join(' ');
        return {
          x: clientX,
          y: clientY,
          pageNum: matchedBlock.block.page_num,
          blockId: matchedBlock.block.id,
          sourceText,
          translatedText: translatedText || undefined,
          seqId: matchedBlock.sentences[0]?.seq_id,
        };
      }

      if (fallbackPageNum !== null) {
        return {
          x: clientX,
          y: clientY,
          pageNum: fallbackPageNum,
          sourceText: '',
        };
      }
      return null;
    },
    [references, overlayBlocksByPage],
  );

  const longPress = useLongPress({
    disabled:
      isInkActive ||
      highlightBrushActive ||
      isDraggingGloss ||
      mode === 'spotlight' ||
      mode === 'scratch',
    onTrigger: ({ clientX, clientY, target }) => {
      const draft = resolveQuickNoteAt(target, clientX, clientY);
      if (!draft) {
        return;
      }
      longPressTriggeredRef.current = true;
      pointerDownRef.current.active = false;
      if (clickTimerRef.current !== null) {
        window.clearTimeout(clickTimerRef.current);
        clickTimerRef.current = null;
        lastClickPosRef.current = null;
      }
      onOpenQuickNote(draft);
    },
  });

  const handleSelectHighlight = useCallback(
    (highlight: HighlightItem, anchorRect: DOMRect): void => {
      setActiveHighlightId(highlight.id);
      setActiveHighlightAnchor(anchorRect);
    },
    [],
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (isInkActiveRef.current) {
      return;
    }
    if (e.button !== 0 || isInteractiveTarget(e.target)) {
      return;
    }
    longPressTriggeredRef.current = false;
    if (highlightBrushActiveRef.current) {
      const stage = e.target instanceof Element ? e.target.closest('.pdf-page-stage') : null;
      const pageShell = stage?.closest('[data-pdf-page-num]');
      const pageNum = Number(pageShell?.getAttribute('data-pdf-page-num'));
      if (stage && Number.isFinite(pageNum) && pageNum >= 1) {
        e.stopPropagation();
        e.preventDefault();
        const rect = stage.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
          const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
          setActiveHighlightId(null);
          setActiveHighlightAnchor(null);
          setHighlightDrag({ pageNum, startX: nx, startY: ny, curX: nx, curY: ny });
        }
      }
      return;
    }
    if (modeRef.current !== 'spotlight' && modeRef.current !== 'scratch') {
      longPress.start(e);
    }
    const startBlockId = findBlockIdFromTarget(e.target);
    pointerDownRef.current = {
      active: true,
      x: e.clientX,
      y: e.clientY,
      startBlockId,
      pointerType: e.pointerType,
    };
    isDraggingRef.current = false;
    draggedBlocksRef.current = new Set();

    // On iPad touch / Apple Pencil in active Mode 1 or Mode 2, pressing starts sweeping immediately
    if (
      (e.pointerType === 'touch' || e.pointerType === 'pen') &&
      (modeRef.current === 'spotlight' || modeRef.current === 'scratch')
    ) {
      lastPointerRef.current = {
        x: e.clientX,
        y: e.clientY,
        inside: true,
        pointerType: e.pointerType,
      };
      if (modeRef.current === 'spotlight') {
        applySpotlightAt(e.clientX, e.clientY, e.pointerType);
      } else {
        applyScratchAt(e.clientX, e.clientY);
      }
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (isInkActiveRef.current) {
      return;
    }
    if (highlightBrushActiveRef.current) {
      const drag = highlightDragRef.current;
      if (!drag) {
        return;
      }
      const pageEl = pageElsRef.current.get(drag.pageNum);
      if (!pageEl) {
        return;
      }
      e.stopPropagation();
      const rect = pageEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const visibleRect = getVisiblePageRect(pageEl, rect);
        const clampedX = Math.max(visibleRect.left, Math.min(visibleRect.right, e.clientX));
        const clampedY = Math.max(visibleRect.top, Math.min(visibleRect.bottom, e.clientY));
        const nx = Math.max(0, Math.min(1, (clampedX - rect.left) / rect.width));
        const ny = Math.max(0, Math.min(1, (clampedY - rect.top) / rect.height));
        setHighlightDrag({ ...drag, curX: nx, curY: ny });
      }
      return;
    }
    const cx = e.clientX;
    const cy = e.clientY;
    const pointerType = e.pointerType;
    lastPointerRef.current = { x: cx, y: cy, inside: true, pointerType };

    const isTouchOrPen = pointerType === 'touch' || pointerType === 'pen';
    const touchSweepingMode12 =
      isTouchOrPen &&
      pointerDownRef.current.active &&
      (modeRef.current === 'spotlight' || modeRef.current === 'scratch');

    if (pointerDownRef.current.active && !touchSweepingMode12) {
      const distance = Math.hypot(cx - pointerDownRef.current.x, cy - pointerDownRef.current.y);
      if (!isDraggingRef.current && distance > 6) {
        isDraggingRef.current = true;
        setIsDraggingGloss(true);
        if (clickTimerRef.current !== null) {
          window.clearTimeout(clickTimerRef.current);
          clickTimerRef.current = null;
          lastClickPosRef.current = null;
        }
        const selection = window.getSelection();
        if (selection && selection.rangeCount > 0) {
          selection.removeAllRanges();
        }
      }

      if (isDraggingRef.current) {
        computeDragSelection(
          pointerDownRef.current.x,
          pointerDownRef.current.y,
          cx,
          cy,
          pointerDownRef.current.startBlockId,
        );
        return;
      }
    }

    const currentMode = modeRef.current;
    if (currentMode === 'spotlight' || currentMode === 'scratch') {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        if (modeRef.current === 'spotlight') {
          applySpotlightAt(cx, cy, pointerType);
        } else if (modeRef.current === 'scratch') {
          applyScratchAt(cx, cy);
        }
      });
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (isInkActiveRef.current) {
      return;
    }
    if (longPressTriggeredRef.current) {
      longPressTriggeredRef.current = false;
      pointerDownRef.current.active = false;
      return;
    }
    if (highlightBrushActiveRef.current && highlightDragRef.current) {
      e.stopPropagation();
      const drag = highlightDragRef.current;
      setHighlightDrag(null);
      const x0 = Math.min(drag.startX, drag.curX);
      const y0 = Math.min(drag.startY, drag.curY);
      const x1 = Math.max(drag.startX, drag.curX);
      const y1 = Math.max(drag.startY, drag.curY);
      if (x1 - x0 >= 0.008 && y1 - y0 >= 0.008 && onCreateHighlight) {
        const box: Box = [x0, y0, x1, y1];
        const pageEl = pageElsRef.current.get(drag.pageNum);
        const stageRect = pageEl?.getBoundingClientRect() ?? null;
        const anchorRect = stageRect
          ? new DOMRect(
              stageRect.left + x0 * stageRect.width,
              stageRect.top + y0 * stageRect.height,
              (x1 - x0) * stageRect.width,
              (y1 - y0) * stageRect.height,
            )
          : new DOMRect(e.clientX, e.clientY, 1, 1);
        const { quoteText, blockId } = extractHighlightQuoteAndBlock(drag.pageNum, box);
        void onCreateHighlight({
          page_num: drag.pageNum,
          color: highlightColor,
          rects: [box],
          quote_text: quoteText,
          block_id: blockId,
        }).then((created) => {
          if (created) {
            setActiveHighlightId(created.id);
            setActiveHighlightAnchor(anchorRect);
          }
        });
      }
      return;
    }
    const isTouchUp =
      e.pointerType === 'touch' ||
      (pointerDownRef.current.active && pointerDownRef.current.pointerType === 'touch');

    if (!pointerDownRef.current.active) {
      if (isTouchUp) {
        lastScratchPosRef.current = null;
        if (rafRef.current !== null) {
          window.cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
        lastPointerRef.current.inside = false;
        if (modeRef.current === 'spotlight') {
          clearSpotlightMasks();
        }
      }
      return;
    }
    const downState = { ...pointerDownRef.current };
    pointerDownRef.current.active = false;

    const upPointerType = e.pointerType || downState.pointerType;
    const isTouch = upPointerType === 'touch' || downState.pointerType === 'touch';
    const isTouchOrPen = isTouch || downState.pointerType === 'pen';
    const movedDist = Math.hypot(e.clientX - downState.x, e.clientY - downState.y);

    // Touch finger lifted: immediately cancel pending rAF & clear active spotlight to prevent ghosts
    if (isTouch) {
      lastScratchPosRef.current = null;
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      lastPointerRef.current.inside = false;
      if (modeRef.current === 'spotlight') {
        clearSpotlightMasks();
      }
    }

    if (
      isTouchOrPen &&
      movedDist > 6 &&
      (modeRef.current === 'spotlight' || modeRef.current === 'scratch')
    ) {
      lastScratchPosRef.current = null;
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (modeRef.current === 'spotlight') {
        clearSpotlightMasks();
      }
      return;
    }

    if (isDraggingRef.current) {
      isDraggingRef.current = false;
      setIsDraggingGloss(false);
      const selectedList = Array.from(draggedBlocksRef.current);
      draggedBlocksRef.current = new Set();
      setDragSelectedBlockIds(new Set());
      const firstBlockId = selectedList[0];
      if (firstBlockId) {
        void openGlossForBlock(firstBlockId);
      }
      return;
    }

    if (isInteractiveTarget(e.target)) {
      return;
    }

    const upX = e.clientX;
    const upY = e.clientY;
    lastPointerRef.current = {
      x: upX,
      y: upY,
      inside: upPointerType !== 'touch',
      pointerType: upPointerType,
    };

    if (modeRef.current === 'gloss' && downState.startBlockId) {
      void openGlossForBlock(downState.startBlockId);
      return;
    }

    // Unified single-click vs double-click detection (230ms debounce)
    const prevClick = lastClickPosRef.current;
    if (
      clickTimerRef.current !== null &&
      prevClick &&
      Math.hypot(upX - prevClick.x, upY - prevClick.y) <= 18
    ) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
      lastClickPosRef.current = null;

      const nextMode: ReadingMode = modeRef.current === 'scratch' ? 'browse' : 'scratch';
      onModeChange(nextMode);
      if (nextMode === 'scratch') {
        clearSpotlightMasks();
      }
      return;
    }

    lastClickPosRef.current = { x: upX, y: upY };
    if (clickTimerRef.current !== null) {
      window.clearTimeout(clickTimerRef.current);
    }
    clickTimerRef.current = window.setTimeout(() => {
      clickTimerRef.current = null;
      lastClickPosRef.current = null;
      const nextMode: ReadingMode = modeRef.current === 'spotlight' ? 'browse' : 'spotlight';
      onModeChange(nextMode);
      if (nextMode === 'spotlight') {
        // Apply spotlight immediately for hover-capable pointers; touch finger has already lifted
        if (upPointerType !== 'touch') {
          window.requestAnimationFrame(() => {
            applySpotlightAt(upX, upY, upPointerType);
          });
        }
      } else {
        clearSpotlightMasks();
      }
    }, 230);
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLDivElement>): void => {
    pointerDownRef.current.active = false;
    lastScratchPosRef.current = null;
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (e.pointerType === 'touch') {
      lastPointerRef.current.inside = false;
    }
    if (isDraggingRef.current) {
      isDraggingRef.current = false;
      setIsDraggingGloss(false);
      draggedBlocksRef.current = new Set();
      setDragSelectedBlockIds(new Set());
    }
    if (modeRef.current === 'spotlight') {
      clearSpotlightMasks();
    }
  };

  const handlePointerLeave = (): void => {
    lastPointerRef.current.inside = false;
    lastScratchPosRef.current = null;
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (isDraggingRef.current) {
      isDraggingRef.current = false;
      pointerDownRef.current.active = false;
      setIsDraggingGloss(false);
      const selectedList = Array.from(draggedBlocksRef.current);
      draggedBlocksRef.current = new Set();
      setDragSelectedBlockIds(new Set());
      const firstBlockId = selectedList[0];
      if (firstBlockId) {
        void openGlossForBlock(firstBlockId);
      }
    }
    if (modeRef.current === 'spotlight') {
      clearSpotlightMasks();
    }
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>): void => {
    if (isInkActiveRef.current) {
      return;
    }
    const draft = resolveQuickNoteAt(e.target, e.clientX, e.clientY);
    if (!draft) {
      return;
    }
    e.preventDefault();
    onOpenQuickNote(draft);
  };

  const adjustZoom = (delta: number): void => {
    const base = fitWidth ? computedScale : manualZoom;
    const next = Math.max(0.5, Math.min(2.8, Number((base + delta).toFixed(2))));
    setFitWidth(false);
    setManualZoom(next);
  };

  const zoomPercent = Math.round(computedScale * 100);
  const cropBoostPercent = docCrop.isCropped ? Math.round((1 / docCrop.widthRatio - 1) * 100) : 0;
  const cropButtonTitle = isCropEnabled
    ? docCrop.isCropped
      ? `智能裁切 PDF 左右白边放大正文（已开启，正文约放大 +${cropBoostPercent}%，快捷键 C）`
      : '智能裁切 PDF 左右白边放大正文（当前论文左右边距已较窄，保持原幅，快捷键 C）'
    : '智能裁切 PDF 左右白边放大正文（快捷键 C）';
  const figRefs = references?.figures ?? [];
  const eqRefs = references?.equations ?? [];
  const citRefs = references?.citations ?? [];
  const totalRefsCount = figRefs.length + eqRefs.length + citRefs.length;
  const isCurrentAligning = Boolean(aligningPages[currentVisiblePage]);
  const currentAlignError = pageAlignErrors[currentVisiblePage];
  const currentPageMode = pageAlignModes[currentVisiblePage];

  const jumpFromDrawer = useCallback(
    (pageNum: number): void => {
      const container = scrollContainerRef.current;
      const targetEl = container?.querySelector<HTMLElement>(
        `[data-pdf-page-num="${pageNum}"]`,
      );
      if (targetEl) {
        scrollTarget(targetEl, 'start');
      }
      ensurePageWords(pageNum);
      setCurrentVisiblePage(pageNum);
      lastReportedPageRef.current = pageNum;
      onCurrentPageChangeRef.current?.(pageNum);
      setRefsDrawerOpen(false);
    },
    [ensurePageWords],
  );

  return (
    <div className="pdf-view-root">
      {/* Compact View A Zoom & Word-Alignment Status Toolbar */}
      <div className="pdf-subbar" data-no-canvas-pointer="true">
        <div className="pdf-subbar-left">
          <span className="pdf-layer-pill">
            <Layers size={12} />
            {useMountedPdf
              ? '底图：已挂载成品中文 PDF'
              : '逐词透视'}
          </span>

          {!useMountedPdf &&
            (isCurrentAligning ? (
              <span className="pdf-word-status-chip">
                <Loader2 size={11} className="spin" />
                AI 语境对齐中...
              </span>
            ) : currentAlignError ? (
              <button
                type="button"
                className="pdf-word-status-chip is-error"
                title={currentAlignError.message}
                onClick={() =>
                  void requestPageAiAlignment(currentVisiblePage, currentAlignError.forceRefresh)
                }
              >
                对齐失败（可点击重试）
              </button>
            ) : currentPageMode === 'ai_cached' ? (
              <span className="pdf-word-status-chip is-ai-ready">
                <Sparkles size={11} />
                AI 语境已对齐
              </span>
            ) : currentPageMode === 'offline' ? (
              <span className="pdf-word-status-chip is-offline">离线词典模式</span>
            ) : null)}

          {!useMountedPdf && loadedPagesCount > 0 && scratchedWordCount > 0 && (
            <span className="pdf-word-status-chip">
              已刮开 {scratchedWordCount} 词
            </span>
          )}

          {!useMountedPdf && hasApiAvailable && (
            <label className="pl-auto-align" title="已接通模型时默认开启，为未缓存页面自动语境对齐并永久存库；可随时取消勾选切回离线词典">
              <input
                type="checkbox"
                checked={autoAlign}
                onChange={(e) => {
                  const next = e.target.checked;
                  setAutoAlign(next);
                  saveAutoAlignPref(next);
                }}
              />
              自动 AI 对齐
            </label>
          )}
          {!useMountedPdf && hasApiAvailable && (
            <button
              type="button"
              className="mini-action-btn"
              disabled={isCurrentAligning}
              onClick={() => void requestPageAiAlignment(currentVisiblePage, true)}
              title={`使用 AI 重新语境对齐第 ${currentVisiblePage} 页（修改术语表后可一键刷新）`}
            >
              <RefreshCw
                size={12}
                className={realigningPageNum === currentVisiblePage ? 'spin' : ''}
              />
              AI 语境重译本页{pageNumbers.length > 1 ? ` (P.${currentVisiblePage})` : ''}
            </button>
          )}

          {hasMountedPdf && (
            <button
              type="button"
              className="mini-action-btn"
              onClick={() => setPreferMountedPdf((prev) => !prev)}
            >
              <ArrowLeftRight size={12} />
              {useMountedPdf ? '切回逐词原位透视' : '切回成品中文 PDF'}
            </button>
          )}

          {onCreateHighlight && (
            <div className="pl-hl-toolbar" data-no-canvas-pointer="true">
              <button
                type="button"
                className={`mini-action-btn pl-hl-toggle-btn ${highlightBrushActive ? 'is-active' : ''}`}
                onClick={handleToggleHighlightBrush}
                title={
                  highlightBrushActive
                    ? '在页面上拖动框选区域以画荧光高亮，Esc 退出'
                    : '开启荧光高亮笔（拖框标注原文）'
                }
              >
                <Highlighter size={12} />
                荧光高亮
              </button>
              <div className="pl-hl-dots" role="radiogroup" aria-label="荧光高亮颜色">
                {HIGHLIGHT_COLOR_ORDER.map((c) => {
                  const meta = HIGHLIGHT_COLORS[c];
                  const active = highlightColor === c;
                  return (
                    <button
                      key={c}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={`pl-hl-dot pl-hl-dot-${c} ${active ? 'is-active' : ''}`}
                      style={{ backgroundColor: meta.hex }}
                      onClick={() => {
                        setHighlightColor(c);
                        if (!highlightBrushActive) {
                          handleToggleHighlightBrush();
                        }
                      }}
                      title={`${meta.label}高亮`}
                      aria-label={`选择${meta.label}荧光笔`}
                    />
                  );
                })}
              </div>
              {highlightBrushActive && (
                <span className="pl-hl-hint">拖动框选高亮，Esc 退出</span>
              )}
            </div>
          )}

          <div ref={refsDrawerWrapRef}>
            <button
              type="button"
              className={`pdf-refs-trigger-btn ${refsDrawerOpen ? 'is-active' : ''}`}
              onClick={() => setRefsDrawerOpen((prev) => !prev)}
              title="快速预览本论文的图表、公式与参考文献，并一键跳页或钉住对照"
            >
              <BookOpen size={12} />
              图表 / 公式 / 引文 ({totalRefsCount})
            </button>

            {refsDrawerOpen &&
              createPortal(
                <div
                  ref={refsDrawerPanelRef}
                  className="pdf-refs-drawer"
                  role="dialog"
                  aria-label="图表、公式与引文速览"
                  data-no-canvas-pointer="true"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => e.stopPropagation()}
                >
                <div className="pdf-refs-drawer-header">
                  <strong className="pinned-dock-title">图表 / 公式 / 引文</strong>
                  <button
                    type="button"
                    className="ref-icon-close-btn"
                    onClick={() => setRefsDrawerOpen(false)}
                    aria-label="关闭图表公式引文抽屉"
                  >
                    <X size={14} />
                  </button>
                </div>

                <div className="pdf-refs-drawer-tabs" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={refsDrawerTab === 'figures'}
                    className={`pdf-refs-drawer-tab ${refsDrawerTab === 'figures' ? 'is-active' : ''}`}
                    onClick={() => setRefsDrawerTab('figures')}
                  >
                    图表 ({figRefs.length})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={refsDrawerTab === 'equations'}
                    className={`pdf-refs-drawer-tab ${refsDrawerTab === 'equations' ? 'is-active' : ''}`}
                    onClick={() => setRefsDrawerTab('equations')}
                  >
                    公式 ({eqRefs.length})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={refsDrawerTab === 'citations'}
                    className={`pdf-refs-drawer-tab ${refsDrawerTab === 'citations' ? 'is-active' : ''}`}
                    onClick={() => setRefsDrawerTab('citations')}
                  >
                    文献 ({citRefs.length})
                  </button>
                </div>

                <div className="pdf-refs-drawer-list">
                  {refsDrawerTab === 'figures' &&
                    (figRefs.length === 0 ? (
                      <div className="pinned-dock-empty">
                        <p>暂无图表索引</p>
                        <span>本论文未提取到 Fig. / Table 引用条目</span>
                      </div>
                    ) : (
                      figRefs.map((item) => {
                        const isPinned = Boolean(pinnedIds?.has(item.id));
                        return (
                          <div key={item.id} className="pdf-refs-drawer-card">
                            <div className="pdf-refs-drawer-card-head">
                              <strong className="ref-preview-label">{item.display_label}</strong>
                              <span className="ref-page-chip">P.{item.page_num}</span>
                            </div>
                            <RefThumbnail
                              cropUrl={item.crop_url}
                              imageUrl={item.image_url}
                              alt={item.display_label}
                            />
                            {item.caption && (
                              <p className="pdf-refs-drawer-text">{item.caption}</p>
                            )}
                            <div className="pdf-refs-drawer-actions">
                              <button
                                type="button"
                                className="ref-action-btn ref-jump-btn"
                                onClick={() => jumpFromDrawer(item.page_num)}
                              >
                                跳至 P.{item.page_num}
                              </button>
                              {onTogglePinReference && (
                                <button
                                  type="button"
                                  className={`ref-action-btn ref-pin-btn ${isPinned ? 'is-pinned' : ''}`}
                                  onClick={() =>
                                    onTogglePinReference({
                                      id: item.id,
                                      kind: item.kind,
                                      displayLabel: item.display_label,
                                      pageNum: item.page_num,
                                      captionOrText: item.caption,
                                      imageUrl: item.image_url,
                                      cropUrl: item.crop_url,
                                    })
                                  }
                                >
                                  <Pin size={11} />
                                  {isPinned ? '已钉住' : '钉住对照'}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })
                    ))}

                  {refsDrawerTab === 'equations' &&
                    (eqRefs.length === 0 ? (
                      <div className="pinned-dock-empty">
                        <p>暂无公式索引</p>
                        <span>本论文未提取到编号公式条目</span>
                      </div>
                    ) : (
                      eqRefs.map((item) => {
                        const isPinned = Boolean(pinnedIds?.has(item.id));
                        return (
                          <div key={item.id} className="pdf-refs-drawer-card">
                            <div className="pdf-refs-drawer-card-head">
                              <strong className="ref-preview-label">{item.display_label}</strong>
                              <span className="ref-page-chip">P.{item.page_num}</span>
                              <button type="button" className="pl-link" onClick={() => {
                                setRefsDrawerOpen(false);
                                onAskEquation(item);
                              }}>问公式</button>
                            </div>
                            <RefThumbnail
                              cropUrl={item.crop_url}
                              alt={item.display_label}
                            />
                            {item.text && (
                              <p className="pdf-refs-drawer-text">{item.text}</p>
                            )}
                            <div className="pdf-refs-drawer-actions">
                              <button
                                type="button"
                                className="ref-action-btn ref-jump-btn"
                                onClick={() => jumpFromDrawer(item.page_num)}
                              >
                                跳至 P.{item.page_num}
                              </button>
                              {onTogglePinReference && (
                                <button
                                  type="button"
                                  className={`ref-action-btn ref-pin-btn ${isPinned ? 'is-pinned' : ''}`}
                                  onClick={() =>
                                    onTogglePinReference({
                                      id: item.id,
                                      kind: 'equation',
                                      displayLabel: item.display_label,
                                      pageNum: item.page_num,
                                      captionOrText: item.text,
                                      imageUrl: null,
                                      cropUrl: item.crop_url,
                                    })
                                  }
                                >
                                  <Pin size={11} />
                                  {isPinned ? '已钉住' : '钉住对照'}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })
                    ))}

                  {refsDrawerTab === 'citations' &&
                    (citRefs.length === 0 ? (
                      <div className="pinned-dock-empty">
                        <p>暂无文献索引</p>
                        <span>本论文未提取到参考文献条目</span>
                      </div>
                    ) : (
                      citRefs.map((item) => {
                        const isPinned = Boolean(pinnedIds?.has(item.id));
                        return (
                          <div key={item.id} className="pdf-refs-drawer-card">
                            <div className="pdf-refs-drawer-card-head">
                              <strong className="ref-preview-label">{item.display_label}</strong>
                              <span className="ref-page-chip">P.{item.page_num}</span>
                            </div>
                            <p className="pdf-refs-drawer-text">{item.text}</p>
                            <div className="pdf-refs-drawer-actions">
                              <button
                                type="button"
                                className="ref-action-btn ref-jump-btn"
                                onClick={() => jumpFromDrawer(item.page_num)}
                              >
                                跳至 P.{item.page_num}
                              </button>
                              {onTogglePinReference && (
                                <button
                                  type="button"
                                  className={`ref-action-btn ref-pin-btn ${isPinned ? 'is-pinned' : ''}`}
                                  onClick={() =>
                                    onTogglePinReference({
                                      id: item.id,
                                      kind: 'citation',
                                      displayLabel: item.display_label,
                                      pageNum: item.page_num,
                                      captionOrText: item.text,
                                      imageUrl: null,
                                      cropUrl: null,
                                    })
                                  }
                                >
                                  <Pin size={11} />
                                  {isPinned ? '已钉住' : '钉住对照'}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })
                    ))}
                </div>
              </div>,
              document.body,
            )}
          </div>
        </div>

        <div className="pdf-subbar-right">
          <span className="pdf-subbar-hint" title="右键段落可提问、追溯符号或速记">
            右键提问 / 速记
          </span>
          <span className="pdf-page-counter">共 {pageNumbers.length} 页</span>
          <div className="pdf-zoom-group">
            <button
              type="button"
              className="mini-action-btn"
              onClick={() => adjustZoom(-0.15)}
              disabled={zoomPercent <= 50}
              title="缩小"
              aria-label="缩小 PDF"
            >
              <ZoomOut size={13} />
            </button>
            <span className="pdf-zoom-value">{zoomPercent}%</span>
            <button
              type="button"
              className="mini-action-btn"
              onClick={() => adjustZoom(0.15)}
              disabled={zoomPercent >= 280}
              title="放大"
              aria-label="放大 PDF"
            >
              <ZoomIn size={13} />
            </button>
            <button
              type="button"
              className={`mini-action-btn ${fitWidth ? 'accent' : ''}`}
              onClick={() => setFitWidth(true)}
              title="自适应阅读画布宽度"
            >
              <Maximize2 size={12} />
              适应宽度
            </button>
            <button
              type="button"
              className={`mini-action-btn pdf-crop-btn ${isCropEnabled ? 'accent active' : ''}`}
              aria-pressed={isCropEnabled}
              data-crop-active={isCropActive ? 'true' : 'false'}
              onClick={handleToggleCropMargins}
              title={cropButtonTitle}
            >
              <Crop size={12} />
              去白边
            </button>
          </div>
        </div>
      </div>

      {/* Scrollable PDF Stage */}
      <div
        ref={scrollContainerRef}
        className={[
          'reflow-scroll',
          'pdf-overlay-scroll',
          `reading-mode-${mode}`,
          isDraggingGloss ? 'is-dragging-gloss' : '',
          highlightBrushActive ? 'is-hl-brush' : '',
          !isInkActive && !highlightBrushActive && mode !== 'spotlight' && mode !== 'scratch'
            ? 'pl-longpress-surface'
            : '',
        ]
          .filter(Boolean)
          .join(' ')}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onPointerLeave={handlePointerLeave}
        onContextMenu={handleContextMenu}
      >
        {useMountedPdf && (
          <div ref={mountedVeilRingRef} className="spotlight-veil-ring" aria-hidden="true" />
        )}

        {isDraggingGloss && dragSelectedBlockIds.size > 0 && (
          <div className="drag-selection-toast" role="status">
            <Languages size={14} />
            松开即为选中段落展开逐词直注
          </div>
        )}

        {isLoadingPdf && (
          <div className="pdf-state-card">
            <Loader2 size={22} className="spin" />
            <span>正在通过本地 PDF.js 引擎渲染原版学术论文页面...</span>
          </div>
        )}

        {pdfLoadError && (
          <div className="pdf-state-card error">
            <AlertCircle size={20} />
            <span>{pdfLoadError}</span>
          </div>
        )}

        {!isLoadingPdf && !pdfLoadError && originalPdf && (
          <div className="pdf-pages-stack">
            {pageNumbers.map((pageNum) => {
              const pageSize = pageSizes[String(pageNum)] ?? { width: 612, height: 792 };
              const rawPageCrop = isCropActive ? pageCrops[pageNum] : undefined;
              const pageCropBox = rawPageCrop?.isCropped ? rawPageCrop : undefined;
              const pageScale = pageScaleByNum.get(pageNum) ?? computedScale;
              return (
                <PdfPageLayer
                  key={`${paper.id}-p-${pageNum}`}
                  paperId={paper.id}
                  pageNum={pageNum}
                  originalPdf={originalPdf}
                  referenceEvents={referenceEvents}
                  references={references}
                  translatedPdf={translatedPdf}
                  useMountedPdf={useMountedPdf}
                  scale={pageScale}
                  pageSize={pageSize}
                  cropBox={pageCropBox}
                  overlayBlocks={overlayBlocksByPage.get(pageNum) ?? []}
                  dragSelectedBlockIds={dragSelectedBlockIds}
                  highlightedBlockId={highlightedBlockId}
                  activeGlossBlockId={activeGlossBlockId}
                  activeGlossSeqId={activeGlossSeqId}
                  loadingGlossSeqIds={loadingGlossSeqIds}
                  resetNonce={resetNonce}
                  registerPageEl={registerPageEl}
                  registerWordCanvasEl={registerWordCanvasEl}
                  registerTopCanvasEl={registerTopCanvasEl}
                  registerBlockEl={registerBlockEl}
                  onPageVisible={ensurePageWords}
                  onPageHidden={releasePage}
                  restoreMountedMarks={restoreMountedMarks}
                  onWordCanvasResized={handleWordCanvasResized}
                  onSelectGlossSeq={handleSelectGlossSeq}
                  onCloseGlossCard={() => {
                    setActiveGlossBlockId(null);
                    setActiveGlossSeqId(null);
                  }}
                  onSaveGlossTokens={onSaveGlossTokens}
                  onRefreshGloss={onRefreshGloss}
                  onAddToNotes={onAddToNotes}
                  pageHighlights={highlightsByPage.get(pageNum) ?? []}
                  pulsingHighlightId={pulsingHighlightId}
                  selectedHighlightId={activeHighlightId}
                  highlightPreviewRect={
                    highlightDrag && highlightDrag.pageNum === pageNum
                      ? [
                          Math.min(highlightDrag.startX, highlightDrag.curX),
                          Math.min(highlightDrag.startY, highlightDrag.curY),
                          Math.max(highlightDrag.startX, highlightDrag.curX),
                          Math.max(highlightDrag.startY, highlightDrag.curY),
                        ]
                      : null
                  }
                  highlightPreviewColor={highlightColor}
                  highlightInteractive={!highlightBrushActive && mode === 'browse' && !isInkActive}
                  onSelectHighlight={handleSelectHighlight}
                  pageAskHistory={askHistoryByPage.get(pageNum) ?? []}
                  askInkActive={isInkActive && inkVisible}
                  onOpenAskHistoryItem={onOpenAskHistoryItem}
                  onDeleteAskHistoryItem={onDeleteAskHistoryItem}
                  pageInkStrokes={pdfInkByPage.get(pageNum) ?? []}
                  inkTool={inkTool}
                  inkColor={activeInkStyle.color}
                  inkWidth={activeInkStyle.width}
                  inkOpacity={activeInkStyle.opacity}
                  inkInputMode={inkInputMode}
                  penScrollHold={penScrollHold}
                  inkStraightenHighlighter={inkStraightenHighlighter}
                  inkVisible={inkVisible}
                  onCommitInkStroke={onCommitInkStroke}
                  onDeleteInkStroke={onDeleteInkStroke}
                  onLassoAction={handlePdfLassoAction}
                  onInkTouchFallbackHint={onInkTouchFallbackHint}
                  onPenScrollGesture={onPenScrollGesture}
                />
              );
            })}
          </div>
        )}
      </div>

      {activeHighlight && activeHighlightAnchor && (
        <HighlightPopover
          highlight={activeHighlight}
          anchorRect={activeHighlightAnchor}
          onUpdate={onUpdateHighlight}
          onDelete={onDeleteHighlight}
          onAppendToNote={onAppendHighlightToNote}
          onClose={() => {
            setActiveHighlightId(null);
            setActiveHighlightAnchor(null);
          }}
        />
      )}

      {/* Slide-over Per-Page Scratchpad Drawer in View A */}
      {scratchpadOpen && onCommitInkStroke && onDeleteInkStroke && (
        <PageScratchpadPanel
          variant="drawer"
          paperId={paper.id}
          pageNum={currentVisiblePage}
          strokes={inkStrokes}
          inputMode={inkInputMode}
          penScrollHold={penScrollHold}
          penColor={inkPenColor}
          highlighterColor={inkHighlighterColor}
          widthPreset={inkWidthPreset}
          straightenHighlighter={inkStraightenHighlighter}
          canUndo={canUndoInk}
          canRedo={canRedoInk}
          onCommitStroke={onCommitInkStroke}
          onDeleteStroke={onDeleteInkStroke}
          onUpdateStrokes={onUpdateInkStrokes}
          onDeleteStrokes={onDeleteInkStrokes}
          onClearPage={(p) => onClearInkPage?.(p, 'scratchpad')}
          onUndo={onUndoInk}
          onRedo={onRedoInk}
          onInputModeChange={onInkInputModeChange}
          onPenScrollGesture={onPenScrollGesture}
          onAskScratchpad={(p, dataUrl) => onAskScratchpad?.(p, dataUrl)}
          onSaveScratchpadToNote={(p, dataUrl) => onSaveScratchpadToNote?.(p, dataUrl)}
          onClose={() => onSetScratchpadOpen?.(false)}
        />
      )}

      {/* Shared Floating Freehand Ink Toolbar */}
      {onCommitInkStroke && onDeleteInkStroke && onInkToolChange && (
        <InkFloatingToolbar
          currentPageNum={currentVisiblePage}
          pageStrokeCount={currentPagePdfStrokeCount}
          scratchpadStrokeCount={currentPageScratchpadStrokeCount}
          totalPdfStrokeCount={totalPdfStrokeCount}
          totalScratchpadStrokeCount={totalScratchpadStrokeCount}
          tool={inkTool}
          penColor={inkPenColor}
          highlighterColor={inkHighlighterColor}
          widthPreset={inkWidthPreset}
          inputMode={inkInputMode}
          straightenHighlighter={inkStraightenHighlighter}
          inkVisible={inkVisible}
          scratchpadOpen={scratchpadOpen}
          canUndo={canUndoInk}
          canRedo={canRedoInk}
          collapsed={inkToolbarCollapsed}
          showTouchFallbackHint={showInkTouchFallbackHint}
          onToolChange={onInkToolChange}
          onPenColorChange={(c) => onInkPenColorChange?.(c)}
          onHighlighterColorChange={(c) => onInkHighlighterColorChange?.(c)}
          onWidthPresetChange={(w) => onInkWidthPresetChange?.(w)}
          onInputModeChange={(m) => onInkInputModeChange?.(m)}
          onStraightenHighlighterChange={(v) => onInkStraightenHighlighterChange?.(v)}
          onToggleInkVisible={() => onToggleInkVisible?.()}
          onToggleScratchpad={() => onToggleScratchpad?.()}
          onUndo={() => onUndoInk?.()}
          onRedo={() => onRedoInk?.()}
          onClearPage={() => onClearInkPage?.(currentVisiblePage, 'pdf')}
          onClearAllPdf={onClearAllInk ? () => onClearAllInk('pdf') : undefined}
          onClearAllPaper={onClearAllInk ? () => onClearAllInk() : undefined}
          onCollapsedChange={onInkToolbarCollapsedChange}
          onDismissTouchFallbackHint={onDismissInkTouchFallbackHint}
        />
      )}

      {/* Side Pen-Scroll Assist FAB (Hold for temporary pen scroll, Tap to lock scroll_only) */}
      {showPenScrollFab && onPenScrollHoldChange && onTogglePenScrollLock && (
        <PenScrollAssistFab
          inputMode={inkInputMode}
          isHolding={penScrollHold}
          visible={showPenScrollFab}
          hasScrolledDuringHoldRef={effectiveHoldScrolledRef}
          onHoldChange={onPenScrollHoldChange}
          onToggleScrollLock={onTogglePenScrollLock}
        />
      )}

      <LongPressRing state={longPress.ring} />
    </div>
  );
};
