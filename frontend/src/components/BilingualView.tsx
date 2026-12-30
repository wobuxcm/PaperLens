import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeftRight,
  BookmarkPlus,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Columns2,
  Crop,
  FileText,
  Filter,
  Highlighter,
  Languages,
  Link2,
  Link2Off,
  Loader2,
  MessageCircleQuestion,
  NotebookPen,
  Pencil,
  Pin,
  Rows3,
  Scan,
  Square,
  Wand2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { getPaperSentenceRects } from '../api/client';
import type {
  AskHistoryItem,
  Box,
  HighlightColor,
  HighlightCreateInput,
  HighlightItem,
  HighlightPatchInput,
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
import type {
  BilingualGranularity,
  BilingualLayoutMode,
  BilingualPrefs,
  BlockItem,
  EquationRefItem,
  PageJumpRequest,
  PageSize,
  PaperReferencesResponse,
  PaperSummary,
  PinnedReferenceItem,
  QuickNoteDraft,
  ReferenceHoverPayload,
  SentenceItem,
  SentenceRectItem,
  StreamingTranslateState,
  WordGlossToken,
} from '../types/paper';
import {
  buildDirectionalAnchors,
  buildMonotonicAnchors,
  computePdfHorizontalCrop,
  getElementScrollTopOffset,
  mapScrollByAnchors,
  type PageCropBox,
  type RawBlockAnchor,
  type ScrollAnchor,
} from '../utils/bilingualSync';
import { hasAnyReferences, tokenizeReferenceSegments, toPinnedReferenceItem } from '../utils/referenceLinks';
import { flowEntries, type FlowEntry } from '../utils/reflowLayout';
import { scrollTarget } from '../utils/scrollTarget';
import {
  clampSplitRatio,
  clampZhFontSize,
  loadBilingualPrefs,
  MAX_ZH_FONT_SIZE,
  MIN_ZH_FONT_SIZE,
  persistBilingualPrefs,
} from '../utils/storage';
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
import { LongPressRing, useLongPress } from '../utils/useLongPress';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const localPdfResources = {
  cMapUrl: '/pdfjs/cmaps/',
  cMapPacked: true,
  standardFontDataUrl: '/pdfjs/standard_fonts/',
  wasmUrl: '/pdfjs/wasm/',
  iccUrl: '/pdfjs/iccs/',
};

function isRenderCancelledError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const name = 'name' in err ? String(err.name) : '';
  return name === 'RenderingCancelledException';
}

function formatConfidencePercent(confidence: number | null | undefined): number | null {
  if (typeof confidence !== 'number' || !Number.isFinite(confidence)) {
    return null;
  }
  const normalized = confidence <= 1 ? confidence * 100 : confidence;
  return Math.max(0, Math.min(100, Math.round(normalized)));
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  return target.isContentEditable || Boolean(target.closest('[contenteditable="true"]'));
}

function computeBoxOverlapArea(
  a: [number, number, number, number],
  b: [number, number, number, number],
): number {
  const ix0 = Math.max(a[0], b[0]);
  const iy0 = Math.max(a[1], b[1]);
  const ix1 = Math.min(a[2], b[2]);
  const iy1 = Math.min(a[3], b[3]);
  if (ix1 <= ix0 || iy1 <= iy0) {
    return 0;
  }
  return (ix1 - ix0) * (iy1 - iy0);
}

interface PdfBlockOverlay {
  block: BlockItem;
  sentences: SentenceItem[];
  normLeft: number;
  normTop: number;
  normWidth: number;
  normHeight: number;
}

interface PdfSentenceOverlay {
  sentence: SentenceItem;
  blockId: string;
  rects: Array<[number, number, number, number]>;
}

type NoiseKind = 'header_footer' | 'reference';

type ProseParagraphKind =
  | 'heading'
  | 'subheading'
  | 'abstract'
  | 'caption'
  | 'continuation'
  | 'body';

const GENUINE_SECTION_HEADING_RE =
  /^(?:(?:\d+(?:\.\d+)*\.?\s+\S.{1,110})|(?:[IVXLCDM]+\.\s+[A-Za-z].{1,110})|(?:abstract|introduction|background|methods?|methodology|materials?\s+and\s+methods?|theory|experimental(?:\s+(?:setup|system|results?))?|results?(?:\s+and\s+discussions?)?|discussions?|conclusions?|summary|acknowledg(?:e)?ments?|appendix(?:\s+[A-Z0-9]+)?)|(?:(?:Table|Tab\.|Fig\.|Figure)\s+\d+[\s.:].{0,120}))$/i;

function isDisplayableStandaloneHeading(text: string, isRefsFolded: boolean): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 140) {
    return false;
  }
  if (/^references$/i.test(trimmed)) {
    return !isRefsFolded;
  }
  return GENUINE_SECTION_HEADING_RE.test(trimmed);
}

function classifyProseParagraphKind(
  entry: FlowEntry,
  chunkSentences: SentenceItem[],
): ProseParagraphKind {
  if (entry.block.block_type === 'heading') {
    return 'heading';
  }
  const blockSrc = entry.block.source_text.trim();
  const first = chunkSentences[0];
  const firstSrc = first?.source_text.trim() ?? '';
  const firstZh = first?.translated_text?.trim() ?? '';

  if (
    blockSrc.length <= 120 &&
    /^(?:\d+(?:\.\d+)+\.?|\d+\.)\s+[A-Za-z\u4e00-\u9fff]/.test(blockSrc) &&
    !/[.!?。！？]$/.test(blockSrc.replace(/^\d+(?:\.\d+)*\.\s*/, ''))
  ) {
    return 'subheading';
  }

  if (/^(?:摘要|Abstract)\s*[:：]/i.test(firstZh) || /^Abstract\s*[:：]/i.test(firstSrc)) {
    return 'abstract';
  }

  if (
    /^(?:图|表|Fig(?:ure|\.)?|Table|Tab\.)\s*\d+/i.test(firstZh) ||
    /^(?:Fig(?:ure|\.)?|Table|Tab\.)\s*\d+/i.test(firstSrc) ||
    /^(?:关键词|Keywords?|Key\s*words?)\s*[:：]/i.test(firstZh) ||
    /^(?:Keywords?|Key\s*words?)\s*[:：]/i.test(firstSrc) ||
    (chunkSentences.length === 1 && /@|https?:\/\/|doi\.org|©|Copyright|Received\s+\d/i.test(blockSrc))
  ) {
    return 'caption';
  }

  if (/^[a-z]/.test(firstSrc)) {
    return 'continuation';
  }

  const joinedZh = chunkSentences
    .map((s) => s.translated_text?.trim() || s.source_text.trim())
    .join('');
  if (
    chunkSentences.length === 1 &&
    joinedZh.length < 48 &&
    !/[。！？.!?]["'”’)\]]*$/.test(joinedZh)
  ) {
    return 'continuation';
  }

  return 'body';
}

function getSentenceDisplayText(sentence: SentenceItem): string {
  return sentence.translated_text?.trim() || sentence.source_text.trim();
}

function needsSpaceBetweenInlineSentences(prevText: string, nextText: string): boolean {
  const prev = prevText.trimEnd();
  const next = nextText.trimStart();
  if (!prev || !next) {
    return false;
  }
  const lastChar = prev[prev.length - 1] ?? '';
  if (/[。！？；：，、）】》」』”’—…]/.test(lastChar)) {
    return false;
  }
  if (/[\u4e00-\u9fff]/.test(lastChar) && /^[\u4e00-\u9fff]/.test(next)) {
    return false;
  }
  return true;
}

type PageRenderChunk =
  | { kind: 'media'; entry: FlowEntry }
  | { kind: 'heading_plain'; entry: FlowEntry }
  | {
      kind: 'entry';
      entry: FlowEntry;
      sentences: SentenceItem[];
      noiseKind: NoiseKind | null;
      chunkIndex: number;
      isFirstChunkForBlock: boolean;
    }
  | { kind: 'folded_hf'; key: string; count: number; pageNum: number }
  | { kind: 'folded_refs'; key: string; count: number; pageNum: number };

interface PageDisplayPlan {
  chunks: PageRenderChunk[];
  hfCount: number;
  refCount: number;
}

function classifySentenceNoise(
  seqId: string,
  headerFooterSeqIds?: ReadonlySet<string>,
  referenceSeqIds?: ReadonlySet<string>,
): NoiseKind | null {
  if (headerFooterSeqIds?.has(seqId)) {
    return 'header_footer';
  }
  if (referenceSeqIds?.has(seqId)) {
    return 'reference';
  }
  return null;
}

function buildPageDisplayPlan(
  entries: FlowEntry[],
  pageNum: number,
  foldNoise: boolean,
  isHeaderFolded: boolean,
  isRefsFolded: boolean,
  headerFooterSeqIds?: ReadonlySet<string>,
  referenceSeqIds?: ReadonlySet<string>,
): PageDisplayPlan {
  const chunks: PageRenderChunk[] = [];
  let hfCount = 0;
  let refCount = 0;

  const pushFolded = (kind: 'folded_hf' | 'folded_refs', count: number, blockId: string): void => {
    const prev = chunks[chunks.length - 1];
    if (prev && prev.kind === kind) {
      prev.count += count;
      return;
    }
    chunks.push({
      kind,
      key: `${kind}-${pageNum}-${blockId}-${chunks.length}`,
      count,
      pageNum,
    });
  };

  for (const entry of entries) {
    if (
      entry.figure ||
      entry.equation ||
      (entry.block.block_type === 'figure' && entry.blockSentences.length === 0)
    ) {
      chunks.push({ kind: 'media', entry });
      continue;
    }
    if (entry.blockSentences.length === 0) {
      if (
        entry.block.block_type === 'heading' &&
        isDisplayableStandaloneHeading(entry.block.source_text, foldNoise && isRefsFolded)
      ) {
        chunks.push({ kind: 'heading_plain', entry });
      }
      continue;
    }

    if (!foldNoise) {
      for (const s of entry.blockSentences) {
        const nk = classifySentenceNoise(s.seq_id, headerFooterSeqIds, referenceSeqIds);
        if (nk === 'header_footer') hfCount += 1;
        else if (nk === 'reference') refCount += 1;
      }
      chunks.push({
        kind: 'entry',
        entry,
        sentences: entry.blockSentences,
        noiseKind: null,
        chunkIndex: 0,
        isFirstChunkForBlock: true,
      });
      continue;
    }

    const runs: Array<{ noiseKind: NoiseKind | null; sentences: SentenceItem[] }> = [];
    for (const sentence of entry.blockSentences) {
      const noiseKind = classifySentenceNoise(
        sentence.seq_id,
        headerFooterSeqIds,
        referenceSeqIds,
      );
      if (noiseKind === 'header_footer') hfCount += 1;
      else if (noiseKind === 'reference') refCount += 1;

      const lastRun = runs[runs.length - 1];
      if (lastRun && lastRun.noiseKind === noiseKind) {
        lastRun.sentences.push(sentence);
      } else {
        runs.push({ noiseKind, sentences: [sentence] });
      }
    }

    let boundBlockRef = false;
    runs.forEach((run, runIdx) => {
      if (run.noiseKind === 'header_footer' && isHeaderFolded) {
        pushFolded('folded_hf', run.sentences.length, entry.block.id);
        return;
      }
      if (run.noiseKind === 'reference' && isRefsFolded) {
        pushFolded('folded_refs', run.sentences.length, entry.block.id);
        return;
      }
      chunks.push({
        kind: 'entry',
        entry,
        sentences: run.sentences,
        noiseKind: run.noiseKind,
        chunkIndex: runIdx,
        isFirstChunkForBlock: !boundBlockRef,
      });
      boundBlockRef = true;
    });
  }

  return { chunks, hfCount, refCount };
}

interface BilingualPdfPageProps {
  paperId: string;
  pdfDoc: PDFDocumentProxy;
  pageNum: number;
  scale: number;
  pageSize: PageSize;
  paneKind: 'original' | 'translated';
  cropBox?: PageCropBox;
  overlayBlocks?: PdfBlockOverlay[];
  sentenceOverlays?: PdfSentenceOverlay[];
  hoveredBlockId?: string | null;
  activeBlockId?: string | null;
  pulsingBlockId?: string | null;
  hoveredSeqId?: string | null;
  activeSeqId?: string | null;
  pulsingSeqId?: string | null;
  references?: PaperReferencesResponse | null;
  referenceEvents?: ReferenceEvents;
  pageHighlights?: HighlightItem[];
  highlightDrawMode?: boolean;
  highlightColor?: HighlightColor;
  pulsingHighlightId?: string | null;
  selectedHighlightId?: string | null;
  onSelectHighlight?: (highlight: HighlightItem, anchorRect: DOMRect) => void;
  onFinishHighlightDrag?: (pageNum: number, rect: Box) => void;
  pageAskHistory?: AskHistoryItem[];
  askInkActive?: boolean;
  onOpenAskHistoryItem?: (item: AskHistoryItem) => void;
  onDeleteAskHistoryItem?: (item: AskHistoryItem) => void;
  pageInkStrokes?: InkStrokeItem[];
  inkTool?: InkActiveTool;
  inkColor?: string;
  inkWidth?: number;
  inkOpacity?: number;
  inkInputMode?: InkInputMode;
  penScrollHold?: boolean;
  inkStraightenHighlighter?: boolean;
  inkVisible?: boolean;
  onCommitInkStroke?: (stroke: InkStrokeCreateInput) => void;
  onDeleteInkStroke?: (strokeId: string) => void;
  onLassoAction?: (action: InkLassoActionType, payload: InkLassoActionPayload) => void;
  onInkTouchFallbackHint?: () => void;
  onPenScrollGesture?: () => void;
  registerPageEl: (pageNum: number, el: HTMLDivElement | null) => void;
  registerBlockEl?: (blockId: string, el: HTMLDivElement | null) => void;
  registerSentenceEl?: (seqId: string, el: HTMLDivElement | null) => void;
  onPageNearby?: (pageNum: number) => void;
  onHoverBlock?: (blockId: string | null) => void;
  onClickBlock?: (blockId: string, pageNum: number) => void;
  onContextMenuBlock?: (e: React.MouseEvent<HTMLDivElement>, item: PdfBlockOverlay) => void;
  onLongPressBlock?: (e: React.PointerEvent<HTMLDivElement>, item: PdfBlockOverlay) => void;
  onHoverSentence?: (seqId: string | null) => void;
  onClickSentence?: (seqId: string, blockId: string, pageNum: number) => void;
  onContextMenuSentence?: (e: React.MouseEvent<HTMLDivElement>, item: PdfSentenceOverlay) => void;
  onLongPressSentence?: (e: React.PointerEvent<HTMLDivElement>, item: PdfSentenceOverlay) => void;
  onLongPressStage?: (
    e: React.PointerEvent<HTMLDivElement>,
    pageNum: number,
    stageEl: HTMLDivElement,
  ) => void;
  onContextMenuStage?: (
    e: React.MouseEvent<HTMLDivElement>,
    pageNum: number,
    stageEl: HTMLDivElement,
  ) => void;
}

const BilingualPdfPage: React.FC<BilingualPdfPageProps> = ({
  paperId,
  pdfDoc,
  pageNum,
  scale,
  pageSize,
  paneKind,
  cropBox,
  overlayBlocks = [],
  sentenceOverlays = [],
  hoveredBlockId = null,
  activeBlockId = null,
  pulsingBlockId = null,
  hoveredSeqId = null,
  activeSeqId = null,
  pulsingSeqId = null,
  references = null,
  referenceEvents,
  pageHighlights = [],
  highlightDrawMode = false,
  highlightColor = 'yellow',
  pulsingHighlightId = null,
  selectedHighlightId = null,
  onSelectHighlight,
  onFinishHighlightDrag,
  pageAskHistory = [],
  askInkActive = false,
  onOpenAskHistoryItem,
  onDeleteAskHistoryItem,
  pageInkStrokes = [],
  inkTool = 'off',
  inkColor = '#1e293b',
  inkWidth = 0.0036,
  inkOpacity = 1,
  inkInputMode = 'pen_only',
  penScrollHold = false,
  inkStraightenHighlighter = true,
  inkVisible = true,
  onCommitInkStroke,
  onDeleteInkStroke,
  onLassoAction,
  onInkTouchFallbackHint,
  onPenScrollGesture,
  registerPageEl,
  registerBlockEl,
  registerSentenceEl,
  onPageNearby,
  onHoverBlock,
  onClickBlock,
  onContextMenuBlock,
  onLongPressBlock,
  onHoverSentence,
  onClickSentence,
  onContextMenuSentence,
  onLongPressSentence,
  onLongPressStage,
  onContextMenuStage,
}) => {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [nearby, setNearby] = useState(false);
  const [dragState, setDragState] = useState<{
    pointerId: number;
    startX: number;
    startY: number;
    curX: number;
    curY: number;
  } | null>(null);
  const dragStateRef = useRef(dragState);
  dragStateRef.current = dragState;

  useEffect(() => {
    if (!highlightDrawMode) {
      setDragState(null);
    }
  }, [highlightDrawMode]);

  const getNormalizedStagePoint = (
    clientX: number,
    clientY: number,
  ): { nx: number; ny: number } | null => {
    const stageEl = stageRef.current;
    if (!stageEl) {
      return null;
    }
    const rect = stageEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return null;
    }
    const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    return { nx, ny };
  };

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (paneKind !== 'original' || !highlightDrawMode || e.button !== 0 || selectedHighlightId) {
      return;
    }
    if (e.target instanceof Element && e.target.closest('button, [data-no-canvas-pointer="true"]')) {
      return;
    }
    const pt = getNormalizedStagePoint(e.clientX, e.clientY);
    if (!pt) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer events that lack an active browser pointer
    }
    setDragState({
      pointerId: e.pointerId,
      startX: pt.nx,
      startY: pt.ny,
      curX: pt.nx,
      curY: pt.ny,
    });
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) {
      return;
    }
    const pt = getNormalizedStagePoint(e.clientX, e.clientY);
    if (!pt) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    setDragState({
      ...drag,
      curX: pt.nx,
      curY: pt.ny,
    });
  };

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore synthetic pointer release errors
    }
    setDragState(null);
    const pt = getNormalizedStagePoint(e.clientX, e.clientY);
    const endX = pt ? pt.nx : drag.curX;
    const endY = pt ? pt.ny : drag.curY;
    const x0 = Math.min(drag.startX, endX);
    const y0 = Math.min(drag.startY, endY);
    const x1 = Math.max(drag.startX, endX);
    const y1 = Math.max(drag.startY, endY);
    if (x1 - x0 >= 0.012 && y1 - y0 >= 0.006 && onFinishHighlightDrag) {
      const box: Box = [
        Number(x0.toFixed(4)),
        Number(y0.toFixed(4)),
        Number(x1.toFixed(4)),
        Number(y1.toFixed(4)),
      ];
      onFinishHighlightDrag(pageNum, box);
    }
  };

  const handleStagePointerCancel = (e: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) {
      return;
    }
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore synthetic pointer release errors
    }
    setDragState(null);
  };

  const previewRect: Box | null = dragState
    ? [
        Math.min(dragState.startX, dragState.curX),
        Math.min(dragState.startY, dragState.curY),
        Math.max(dragState.startX, dragState.curX),
        Math.max(dragState.startY, dragState.curY),
      ]
    : null;
  const isDrawingEnabled = paneKind === 'original' && highlightDrawMode;
  const isInkInteractive =
    paneKind === 'original' && inkVisible && inkTool !== 'off' && inkInputMode !== 'scroll_only';
  const suppressOverlayPointer = isDrawingEnabled || isInkInteractive;

  const fullWidth = Math.max(120, Math.floor(pageSize.width * scale));
  const fullHeight = Math.max(160, Math.floor(pageSize.height * scale));
  const isCropped = Boolean(cropBox?.isCropped);
  const cropWidth =
    isCropped && cropBox
      ? Math.max(120, Math.round(fullWidth * cropBox.widthRatio))
      : fullWidth;
  const cropOffsetX = isCropped && cropBox ? Math.round(fullWidth * cropBox.minX) : 0;

  useEffect(() => {
    const el = shellRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setNearby(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        setNearby(Boolean(entry?.isIntersecting));
      },
      { root: el.parentElement?.parentElement ?? null, rootMargin: '700px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (nearby && paneKind === 'original') {
      onPageNearby?.(pageNum);
    }
  }, [nearby, paneKind, pageNum, onPageNearby]);

  useEffect(() => {
    if (!nearby) {
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      return;
    }
    if (pageNum > pdfDoc.numPages) {
      return;
    }
    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;

    const renderPage = async (): Promise<void> => {
      const canvas = canvasRef.current;
      if (!canvas) {
        return;
      }
      try {
        const page = await pdfDoc.getPage(pageNum);
        if (cancelled) {
          return;
        }
        const baseViewport = page.getViewport({ scale: 1 });
        const targetScale =
          paneKind === 'translated' && fullWidth > 0 && baseViewport.width > 0
            ? fullWidth / baseViewport.width
            : scale;
        const viewport = page.getViewport({ scale: targetScale });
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
      } catch (err: unknown) {
        if (!cancelled && !isRenderCancelledError(err)) {
          console.error(`Failed rendering bilingual ${paneKind} PDF page ${pageNum}:`, err);
        }
      }
    };

    void renderPage();
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [nearby, pdfDoc, pageNum, scale, paneKind, fullWidth]);

  return (
    <div
      ref={shellRef}
      className="bi-pdf-page-shell"
      data-bi-pdf-page={pageNum}
      data-bi-pane={paneKind}
    >
      <div className="bi-pdf-page-tag">PAGE {pageNum}</div>
      <div
        className="bi-pdf-page-frame"
        style={{ position: 'relative', width: cropWidth, height: fullHeight }}
      >
      <div
        ref={(el) => registerPageEl(pageNum, el)}
        className={`bi-pdf-page-crop ${isCropped ? 'is-cropped' : ''}`}
        data-cropped={isCropped ? 'true' : 'false'}
        style={{ width: cropWidth, height: fullHeight }}
      >
        <div
          ref={stageRef}
          className={[
            'bi-pdf-page-stage',
            isDrawingEnabled ? 'is-hl-draw is-hl-draw-mode' : '',
            paneKind === 'original' && !suppressOverlayPointer ? 'pl-longpress-surface' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          style={{
            width: fullWidth,
            height: fullHeight,
            transform: cropOffsetX > 0 ? `translateX(-${cropOffsetX}px)` : undefined,
            touchAction: isDrawingEnabled ? 'none' : undefined,
          }}
          onPointerDown={(e) => {
            if (isDrawingEnabled) {
              handleStagePointerDown(e);
              return;
            }
            if (paneKind === 'original' && !isInkInteractive && stageRef.current) {
              onLongPressStage?.(e, pageNum, stageRef.current);
            }
          }}
          onPointerMove={isDrawingEnabled ? handleStagePointerMove : undefined}
          onPointerUp={isDrawingEnabled ? handleStagePointerUp : undefined}
          onPointerCancel={isDrawingEnabled ? handleStagePointerCancel : undefined}
          onContextMenu={(e) => {
            if (paneKind === 'original' && !suppressOverlayPointer && stageRef.current) {
              onContextMenuStage?.(e, pageNum, stageRef.current);
            }
          }}
        >
        <canvas
          ref={canvasRef}
          className="pdf-canvas pdf-canvas-original-base"
          aria-label={`${paneKind === 'original' ? '原版英文' : '挂载中文'} PDF 第 ${pageNum} 页`}
        />

        {paneKind === 'original' && sentenceOverlays.length > 0 && (
          <div
            className="bi-pdf-hit-layer"
            style={suppressOverlayPointer ? { pointerEvents: 'none' } : undefined}
          >
            {sentenceOverlays.map((item) => {
              const seqId = item.sentence.seq_id;
              const isHovered = hoveredSeqId === seqId;
              const isActive = activeSeqId === seqId;
              const isPulsing = pulsingSeqId === seqId;
              return item.rects.map((rect, rectIdx) => {
                const [x0, y0, x1, y1] = rect;
                const width = Math.max(0.002, x1 - x0);
                const height = Math.max(0.004, y1 - y0);
                return (
                  <div
                    key={`bi-srect-${seqId}-${rectIdx}`}
                    ref={rectIdx === 0 ? (el) => registerSentenceEl?.(seqId, el) : undefined}
                    className={[
                      'bi-pdf-sentence-rect',
                      !suppressOverlayPointer ? 'pl-longpress-surface' : '',
                      isHovered ? 'is-cross-hover' : '',
                      isActive ? 'is-cross-active' : '',
                      isPulsing ? 'pdf-sentence-locate-pulse' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    data-bi-pdf-seq={seqId}
                    data-bi-pdf-block={item.blockId}
                    style={{
                      left: `${(x0 * 100).toFixed(3)}%`,
                      top: `${(y0 * 100).toFixed(3)}%`,
                      width: `${(width * 100).toFixed(3)}%`,
                      height: `${(height * 100).toFixed(3)}%`,
                    }}
                    onMouseEnter={() => {
                      if (!suppressOverlayPointer) onHoverSentence?.(seqId);
                    }}
                    onMouseLeave={() => {
                      if (!suppressOverlayPointer) onHoverSentence?.(null);
                    }}
                    onPointerDown={(e) => {
                      if (!suppressOverlayPointer) {
                        onLongPressSentence?.(e, item);
                      }
                    }}
                    onClick={() => {
                      if (!suppressOverlayPointer) onClickSentence?.(seqId, item.blockId, pageNum);
                    }}
                    onContextMenu={(e) => {
                      if (!suppressOverlayPointer) onContextMenuSentence?.(e, item);
                    }}
                  />
                );
              });
            })}
          </div>
        )}

        {paneKind === 'original' && sentenceOverlays.length === 0 && overlayBlocks.length > 0 && (
          <div
            className="bi-pdf-hit-layer"
            style={suppressOverlayPointer ? { pointerEvents: 'none' } : undefined}
          >
            {overlayBlocks.map((item) => {
              const isHovered = hoveredBlockId === item.block.id;
              const isActive = activeBlockId === item.block.id;
              const isPulsing = pulsingBlockId === item.block.id;
              return (
                <div
                  key={`bi-hit-${item.block.id}`}
                  ref={(el) => registerBlockEl?.(item.block.id, el)}
                  className={[
                    'bi-pdf-block-hitbox',
                    !suppressOverlayPointer ? 'pl-longpress-surface' : '',
                    isHovered ? 'is-cross-hover' : '',
                    isActive ? 'is-cross-active' : '',
                    isPulsing ? 'pdf-block-locate-pulse' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  data-bi-pdf-block={item.block.id}
                  style={{
                    left: `${(item.normLeft * 100).toFixed(3)}%`,
                    top: `${(item.normTop * 100).toFixed(3)}%`,
                    width: `${(item.normWidth * 100).toFixed(3)}%`,
                    height: `${(item.normHeight * 100).toFixed(3)}%`,
                  }}
                  onMouseEnter={() => {
                    if (!suppressOverlayPointer) onHoverBlock?.(item.block.id);
                  }}
                  onMouseLeave={() => {
                    if (!suppressOverlayPointer) onHoverBlock?.(null);
                  }}
                  onPointerDown={(e) => {
                    if (!suppressOverlayPointer) {
                      onLongPressBlock?.(e, item);
                    }
                  }}
                  onClick={() => {
                    if (!suppressOverlayPointer) onClickBlock?.(item.block.id, pageNum);
                  }}
                  onContextMenu={(e) => {
                    if (!suppressOverlayPointer) onContextMenuBlock?.(e, item);
                  }}
                />
              );
            })}
          </div>
        )}

        {paneKind === 'original' && nearby && references && referenceEvents && !suppressOverlayPointer && (
          <PdfReferenceLayer index={references} page={pageNum} events={referenceEvents} />
        )}

        {paneKind === 'original' && (pageHighlights.length > 0 || previewRect !== null) && (
          <PdfHighlightOverlay
            highlights={pageHighlights}
            pulsingHighlightId={pulsingHighlightId}
            selectedHighlightId={selectedHighlightId}
            previewRect={previewRect}
            previewColor={highlightColor}
            interactive={!isInkInteractive}
            onSelectHighlight={(hl, anchorRect) => onSelectHighlight?.(hl, anchorRect)}
          />
        )}

        {paneKind === 'original' && onCommitInkStroke && onDeleteInkStroke && (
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
            sourceCanvasRef={canvasRef}
            onCommitStroke={onCommitInkStroke}
            onDeleteStroke={onDeleteInkStroke}
            onLassoAction={onLassoAction}
            onTouchFallbackHint={onInkTouchFallbackHint}
            onPenScrollGesture={onPenScrollGesture}
          />
        )}
        </div>
      </div>
      {paneKind === 'original' && onOpenAskHistoryItem && pageAskHistory.length > 0 && (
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
      </div>
    </div>
  );
};

export interface BilingualViewProps {
  paper: PaperSummary;
  blocks: BlockItem[];
  sentences: SentenceItem[];
  pageSizes: Record<string, PageSize>;
  references?: PaperReferencesResponse | null;
  referenceEvents: ReferenceEvents;
  pinnedIds?: Set<string>;
  highlights?: HighlightItem[];
  askHistory?: AskHistoryItem[];
  onOpenAskHistoryItem?: (item: AskHistoryItem) => void;
  onDeleteAskHistoryItem?: (item: AskHistoryItem) => void;
  initialPageNum?: number;
  jumpToPageRequest?: PageJumpRequest | null;
  expandedGlossSeqIds: Set<string>;
  loadingGlossSeqIds: Set<string>;
  hasApiAvailable: boolean;
  isTranslatingPages: boolean;
  onCurrentPageChange?: (pageNum: number) => void;
  onEditTranslation: (seqId: string, translatedText: string) => Promise<void>;
  onRequestGloss: (seqIds: string[]) => Promise<void>;
  onCloseGloss: (seqId: string) => void;
  onSaveGlossTokens: (seqId: string, tokens: WordGlossToken[]) => Promise<void>;
  onRefreshGloss: (seqId: string) => Promise<void>;
  onAddToNotes: (sentence: SentenceItem, includeGloss: boolean) => void;
  onOpenQuickNote: (draft: QuickNoteDraft) => void;
  onAskEquation: (equation: EquationRefItem) => void;
  onAskSentence?: (draft: QuickNoteDraft) => void;
  onTogglePinReference?: (item: PinnedReferenceItem) => void;
  onHoverReference?: (payload: ReferenceHoverPayload) => void;
  onLeaveReference?: () => void;
  onClickReference?: (payload: ReferenceHoverPayload) => void;
  onTranslatePages: (pageNums: number[] | null) => Promise<void>;
  onOpenTranslationModal: () => void;
  cropMargins?: boolean;
  onToggleCropMargins?: () => void;
  focusedHighlight?: { id: string; pageNum: number; nonce: number } | null;
  onCreateHighlight?: (input: HighlightCreateInput) => Promise<HighlightItem | null>;
  onUpdateHighlight?: (id: string, patch: HighlightPatchInput) => Promise<HighlightItem | null>;
  onDeleteHighlight?: (id: string) => Promise<void>;
  onAppendHighlightToNote?: (highlight: HighlightItem) => void;
  zenMode?: boolean;
  onToggleZenMode?: () => void;
  headerFooterSeqIds?: ReadonlySet<string>;
  referenceSeqIds?: ReadonlySet<string>;
  streamingTranslate?: StreamingTranslateState | null;
  onStopStreamingTranslate?: () => void;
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

type BilingualLongPressPayload =
  | {
      kind: 'block';
      pageNum: number;
      blockId: string;
      sentences: SentenceItem[];
      fallbackSource: string;
    }
  | {
      kind: 'equation';
      pageNum: number;
      equation: EquationRefItem;
      blockId?: string;
    }
  | {
      kind: 'page';
      pageNum: number;
    };

export const BilingualView: React.FC<BilingualViewProps> = ({
  paper,
  blocks,
  sentences,
  pageSizes,
  references = null,
  referenceEvents,
  pinnedIds,
  highlights = [],
  askHistory,
  onOpenAskHistoryItem,
  onDeleteAskHistoryItem,
  initialPageNum,
  jumpToPageRequest,
  expandedGlossSeqIds,
  loadingGlossSeqIds,
  hasApiAvailable,
  isTranslatingPages,
  onCurrentPageChange,
  onEditTranslation,
  onRequestGloss,
  onCloseGloss,
  onSaveGlossTokens,
  onRefreshGloss,
  onAddToNotes,
  onOpenQuickNote,
  onAskEquation,
  onAskSentence,
  onTogglePinReference,
  onHoverReference,
  onLeaveReference,
  onClickReference,
  onTranslatePages,
  onOpenTranslationModal,
  cropMargins,
  onToggleCropMargins,
  focusedHighlight = null,
  onCreateHighlight,
  onUpdateHighlight,
  onDeleteHighlight,
  onAppendHighlightToNote,
  zenMode = false,
  headerFooterSeqIds,
  referenceSeqIds,
  streamingTranslate = null,
  onStopStreamingTranslate,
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
  const [prefs, setPrefs] = useState<BilingualPrefs>(loadBilingualPrefs);
  const updatePrefs = useCallback((patch: Partial<BilingualPrefs>): void => {
    setPrefs((prev) => {
      const next: BilingualPrefs = {
        ...prev,
        ...patch,
        splitRatio:
          patch.splitRatio !== undefined ? clampSplitRatio(patch.splitRatio) : prev.splitRatio,
        zhFontSize:
          patch.zhFontSize !== undefined
            ? clampZhFontSize(patch.zhFontSize)
            : clampZhFontSize(prev.zhFontSize),
      };
      persistBilingualPrefs(next);
      return next;
    });
  }, []);

  const [originalPdf, setOriginalPdf] = useState<PDFDocumentProxy | null>(null);
  const [translatedPdf, setTranslatedPdf] = useState<PDFDocumentProxy | null>(null);
  const [isLoadingPdf, setIsLoadingPdf] = useState(true);
  const [pdfLoadError, setPdfLoadError] = useState<string | null>(null);

  const [fitWidth, setFitWidth] = useState(true);
  const [manualZoom, setManualZoom] = useState(1.0);
  const [pdfPaneWidth, setPdfPaneWidth] = useState(520);
  const [transPdfPaneWidth, setTransPdfPaneWidth] = useState(520);

  const [currentVisiblePage, setCurrentVisiblePage] = useState<number>(
    initialPageNum && initialPageNum >= 1 ? initialPageNum : 1,
  );
  const [hoveredBlockId, setHoveredBlockId] = useState<string | null>(null);
  const [activeBlockId, setActiveBlockId] = useState<string | null>(null);
  const [pulsingBlockId, setPulsingBlockId] = useState<string | null>(null);
  const [hoveredSeqId, setHoveredSeqId] = useState<string | null>(null);
  const [activeSeqId, setActiveSeqId] = useState<string | null>(null);
  const [pulsingSeqId, setPulsingSeqId] = useState<string | null>(null);
  const [sentenceRectsByPage, setSentenceRectsByPage] = useState<Record<number, SentenceRectItem[]>>({});

  const [editingSeqId, setEditingSeqId] = useState<string | null>(null);
  const [draftTranslation, setDraftTranslation] = useState('');
  const [isSavingTranslation, setIsSavingTranslation] = useState(false);

  const [highlightDrawMode, setHighlightDrawMode] = useState(false);
  const [highlightColor, setHighlightColor] = useState<HighlightColor>('yellow');
  const [selectedHighlight, setSelectedHighlight] = useState<{
    item: HighlightItem;
    anchorRect: DOMRect;
  } | null>(null);
  const [pulsingHighlightId, setPulsingHighlightId] = useState<string | null>(null);

  const [foldNoise, setFoldNoise] = useState(true);
  const [expandedNoisePages, setExpandedNoisePages] = useState<Set<number>>(() => new Set());
  const [referencesExpanded, setReferencesExpanded] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const pdfScrollRef = useRef<HTMLDivElement | null>(null);
  const zhScrollRef = useRef<HTMLDivElement | null>(null);
  const transPdfScrollRef = useRef<HTMLDivElement | null>(null);
  const rowScrollRef = useRef<HTMLDivElement | null>(null);

  const pdfPageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const transPdfPageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const zhPageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const rowPageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const pdfBlockElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const zhBlockElsRef = useRef<Map<string, HTMLElement>>(new Map());
  const pdfSeqElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const zhSeqElsRef = useRef<Map<string, HTMLElement>>(new Map());
  const rowBlockElsRef = useRef<Map<string, HTMLElement>>(new Map());
  const rowSeqElsRef = useRef<Map<string, HTMLElement>>(new Map());
  const fetchingRectPagesRef = useRef<Set<number>>(new Set());
  const rectPaperIdRef = useRef<string>(paper.id);
  rectPaperIdRef.current = paper.id;

  const syncLockRef = useRef<{ owner: 'pdf' | 'zh' | 'trans_pdf' | 'jump' | null; until: number }>({
    owner: null,
    until: 0,
  });
  const syncRafRef = useRef<number | null>(null);
  const pulseTimerRef = useRef<number | null>(null);
  const hlPulseTimerRef = useRef<number | null>(null);
  const restoredPaperIdRef = useRef<string | null>(null);
  const lastHandledJumpNonceRef = useRef<number | null>(null);
  const lastHandledHighlightNonceRef = useRef<number | null>(null);
  const prevLayoutRef = useRef<BilingualLayoutMode | null>(null);
  const currentVisiblePageRef = useRef<number>(
    initialPageNum && initialPageNum >= 1 ? initialPageNum : 1,
  );
  currentVisiblePageRef.current = currentVisiblePage;
  const lastReportedPageRef = useRef<number | null>(null);

  const onCurrentPageChangeRef = useRef(onCurrentPageChange);
  onCurrentPageChangeRef.current = onCurrentPageChange;
  const syncScrollRef = useRef(prefs.syncScroll);
  syncScrollRef.current = prefs.syncScroll;
  const scratchpadOpenRef = useRef(scratchpadOpen);
  scratchpadOpenRef.current = scratchpadOpen;

  const fallbackHoldScrolledRef = useRef<boolean>(false);
  const effectiveHoldScrolledRef = hasScrolledDuringHoldRef ?? fallbackHoldScrolledRef;
  const isInkActive = inkTool !== 'off' && inkInputMode !== 'scroll_only';
  const showPenScrollFab =
    Boolean(onCommitInkStroke && onDeleteInkStroke && onInkInputModeChange && onPenScrollHoldChange && onTogglePenScrollLock) &&
    (inkInputMode === 'scroll_only' ||
      (inkInputMode === 'pen_only' && ((inkTool !== 'off' && inkVisible) || scratchpadOpen)));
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

  // Strict mutual exclusion: activating any freehand ink tool turns off rectangle highlight draw mode
  useEffect(() => {
    if (isInkActive) {
      if (highlightDrawMode) {
        setHighlightDrawMode(false);
      }
      setSelectedHighlight(null);
    }
  }, [isInkActive, highlightDrawMode]);

  const longPress = useLongPress<BilingualLongPressPayload>({
    disabled: isInkActive || highlightDrawMode || editingSeqId !== null,
    onTrigger: ({ clientX, clientY, payload }) => {
      if (payload.kind === 'equation') {
        onOpenQuickNote({
          x: clientX,
          y: clientY,
          pageNum: payload.pageNum,
          blockId: payload.blockId,
          sourceText: payload.equation.text,
          equation: payload.equation,
        });
        return;
      }
      if (payload.kind === 'page') {
        onOpenQuickNote({
          x: clientX,
          y: clientY,
          pageNum: payload.pageNum,
          sourceText: '',
        });
        return;
      }
      const sourceText =
        payload.sentences.map((s) => s.source_text).join(' ').trim() ||
        payload.fallbackSource.trim();
      const translatedText = payload.sentences
        .map((s) => s.translated_text ?? '')
        .map((t) => t.trim())
        .filter((t) => t.length > 0)
        .join(' ');
      onOpenQuickNote({
        x: clientX,
        y: clientY,
        pageNum: payload.pageNum,
        blockId: payload.blockId,
        sourceText,
        translatedText: translatedText || undefined,
        seqId: payload.sentences[0]?.seq_id,
      });
    },
  });

  const findEquationAtStagePoint = useCallback(
    (
      pageNum: number,
      stageEl: HTMLDivElement,
      clientX: number,
      clientY: number,
    ): EquationRefItem | null => {
      if (!references || references.equations.length === 0) {
        return null;
      }
      const rect = stageEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        return null;
      }
      const nx = (clientX - rect.left) / rect.width;
      const ny = (clientY - rect.top) / rect.height;
      return (
        references.equations.find(
          (eq) =>
            eq.page_num === pageNum &&
            eq.bbox &&
            eq.bbox[0] <= nx &&
            nx <= eq.bbox[2] &&
            eq.bbox[1] <= ny &&
            ny <= eq.bbox[3],
        ) ?? null
      );
    },
    [references],
  );

  const hasMountedPdf = Boolean(paper.translated_pdf_url && translatedPdf);
  const effectiveLayout: BilingualLayoutMode =
    prefs.layout === 'dual_pdf' && !hasMountedPdf ? 'pdf_split' : prefs.layout;

  const pdfUrl = paper.pdf_url ?? '';
  const translatedPdfUrl = paper.translated_pdf_url ?? null;

  // Load original PDF document
  useEffect(() => {
    if (!pdfUrl) {
      setOriginalPdf(null);
      setIsLoadingPdf(false);
      setPdfLoadError('该论文缺少原版 PDF 文件，可使用「逐段·逐句硬对齐」模式阅读。');
      return;
    }
    let cancelled = false;
    setIsLoadingPdf(true);
    setPdfLoadError(null);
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

  // Load mounted translated PDF if available
  useEffect(() => {
    if (!translatedPdfUrl) {
      setTranslatedPdf(null);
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
      .catch(() => {
        if (!cancelled) {
          setTranslatedPdf(null);
        }
      });
    return () => {
      cancelled = true;
      void loadingTask.destroy();
    };
  }, [translatedPdfUrl]);

  // Cleanup timers & animation frames on unmount
  useEffect(() => {
    return () => {
      if (syncRafRef.current !== null) {
        window.cancelAnimationFrame(syncRafRef.current);
      }
      if (pulseTimerRef.current !== null) {
        window.clearTimeout(pulseTimerRef.current);
      }
      if (hlPulseTimerRef.current !== null) {
        window.clearTimeout(hlPulseTimerRef.current);
      }
    };
  }, []);

  // Reset handled jump nonces when switching to a different paper
  useEffect(() => {
    lastHandledJumpNonceRef.current = null;
    lastHandledHighlightNonceRef.current = null;
  }, [paper.id]);

  // Reset per-paper transient UI state
  useEffect(() => {
    setHoveredBlockId(null);
    setActiveBlockId(null);
    setPulsingBlockId(null);
    setHoveredSeqId(null);
    setActiveSeqId(null);
    setPulsingSeqId(null);
    setEditingSeqId(null);
    setHighlightDrawMode(false);
    setSelectedHighlight(null);
    setPulsingHighlightId(null);
    setExpandedNoisePages(new Set());
    setReferencesExpanded(false);
    setSentenceRectsByPage({});
    fetchingRectPagesRef.current.clear();
    const initPage = initialPageNum && initialPageNum >= 1 ? initialPageNum : 1;
    setCurrentVisiblePage(initPage);
    lastReportedPageRef.current = initPage;
  }, [paper.id, initialPageNum]);

  // Turn off PDF highlight drawing mode when switching to row-aligned view (no PDF canvas)
  useEffect(() => {
    if (effectiveLayout === 'row_aligned' && highlightDrawMode) {
      setHighlightDrawMode(false);
    }
  }, [effectiveLayout, highlightDrawMode]);

  // Press Esc to exit ink tool, highlight draw mode, or clear active sentence selection
  useEffect(() => {
    if (selectedHighlight !== null || editingSeqId !== null) {
      return;
    }
    if (!highlightDrawMode && activeSeqId === null && inkTool === 'off') {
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
      if (inkTool !== 'off') {
        onInkToolChange?.('off');
        return;
      }
      if (highlightDrawMode) {
        setHighlightDrawMode(false);
        return;
      }
      if (activeSeqId !== null) {
        setActiveSeqId(null);
        setActiveBlockId(null);
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [highlightDrawMode, selectedHighlight, editingSeqId, activeSeqId, inkTool, onInkToolChange]);

  // Clear sentence-rect cache if sentence count changes for the active paper
  useEffect(() => {
    setSentenceRectsByPage({});
    fetchingRectPagesRef.current.clear();
  }, [paper.id, sentences.length]);

  const requestPageSentenceRects = useCallback(
    (pageNum: number): void => {
      if (effectiveLayout !== 'pdf_split' || !pdfUrl || pageNum < 1) {
        return;
      }
      if (fetchingRectPagesRef.current.has(pageNum)) {
        return;
      }
      fetchingRectPagesRef.current.add(pageNum);
      const targetPaperId = paper.id;
      void getPaperSentenceRects(targetPaperId, pageNum)
        .then((res) => {
          if (rectPaperIdRef.current !== targetPaperId) {
            return;
          }
          setSentenceRectsByPage((prev) => ({
            ...prev,
            [pageNum]: res.sentences,
          }));
        })
        .catch(() => {
          fetchingRectPagesRef.current.delete(pageNum);
        });
    },
    [effectiveLayout, paper.id, pdfUrl],
  );

  // Preload exact sentence rects for the currently visible page and its neighbors
  useEffect(() => {
    if (effectiveLayout !== 'pdf_split' || !pdfUrl) {
      return;
    }
    const maxPage = Math.max(1, originalPdf?.numPages ?? paper.page_count ?? 1);
    requestPageSentenceRects(currentVisiblePage);
    if (currentVisiblePage + 1 <= maxPage) {
      requestPageSentenceRects(currentVisiblePage + 1);
    }
    if (currentVisiblePage - 1 >= 1) {
      requestPageSentenceRects(currentVisiblePage - 1);
    }
  }, [effectiveLayout, pdfUrl, currentVisiblePage, originalPdf, paper.page_count, requestPageSentenceRects]);

  // Measure PDF pane width for Fit-Width scaling (responds to sidebar collapse, split drag & zenMode)
  useEffect(() => {
    const el = pdfScrollRef.current;
    if (!el || effectiveLayout === 'row_aligned') {
      return;
    }
    const updateWidth = (): void => {
      if (el.clientWidth > 0) {
        setPdfPaneWidth(Math.max(240, el.clientWidth));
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
  }, [effectiveLayout, prefs.splitRatio, prefs.swapSides, zenMode]);

  // Measure translated PDF pane width for dual_pdf mode
  useEffect(() => {
    const el = transPdfScrollRef.current;
    if (!el || effectiveLayout !== 'dual_pdf') {
      return;
    }
    const updateWidth = (): void => {
      if (el.clientWidth > 0) {
        setTransPdfPaneWidth(Math.max(240, el.clientWidth));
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
  }, [effectiveLayout, prefs.splitRatio, prefs.swapSides, zenMode]);

  const { docCrop, pageCrops } = useMemo(
    () => computePdfHorizontalCrop(blocks, pageSizes),
    [blocks, pageSizes],
  );
  const zhFontSize = clampZhFontSize(prefs.zhFontSize);
  const effectiveCropMargins =
    typeof cropMargins === 'boolean' ? cropMargins : prefs.cropMargins;
  const isCropActive = effectiveCropMargins && docCrop.isCropped;

  const prevEffectiveCropRef = useRef<boolean>(effectiveCropMargins);
  useEffect(() => {
    const prev = prevEffectiveCropRef.current;
    if (prev === effectiveCropMargins) {
      return;
    }
    prevEffectiveCropRef.current = effectiveCropMargins;
    if (!fitWidth && docCrop.isCropped) {
      setManualZoom((curr) => {
        const adjusted = effectiveCropMargins
          ? curr / docCrop.widthRatio
          : curr * docCrop.widthRatio;
        return Math.max(0.5, Math.min(2.8, Number(adjusted.toFixed(2))));
      });
    }
    if (typeof cropMargins === 'boolean' && prefs.cropMargins !== cropMargins) {
      setPrefs((p) => (p.cropMargins === cropMargins ? p : { ...p, cropMargins }));
    }
  }, [
    effectiveCropMargins,
    cropMargins,
    fitWidth,
    docCrop.isCropped,
    docCrop.widthRatio,
    prefs.cropMargins,
  ]);

  const maxBasePageWidth = useMemo(() => {
    const widths = Object.values(pageSizes)
      .map((s) => s.width)
      .filter((w) => Number.isFinite(w) && w > 0);
    if (widths.length === 0) {
      return 612;
    }
    return Math.max(...widths);
  }, [pageSizes]);

  const availablePdfWidth = Math.max(240, pdfPaneWidth - 32);

  const computedScale = useMemo(() => {
    if (fitWidth) {
      const baseVisibleWidth = maxBasePageWidth * (isCropActive ? docCrop.widthRatio : 1);
      const fitScale = availablePdfWidth / baseVisibleWidth;
      return Math.max(0.5, Math.min(2.8, Number(fitScale.toFixed(3))));
    }
    return manualZoom;
  }, [fitWidth, availablePdfWidth, maxBasePageWidth, isCropActive, docCrop.widthRatio, manualZoom]);

  const resolveOriginalPageScale = useCallback(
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

  const translatedPdfScale = useMemo(() => {
    if (fitWidth) {
      const availableTransWidth = Math.max(240, transPdfPaneWidth - 32);
      const fitScale = availableTransWidth / maxBasePageWidth;
      return Math.max(0.5, Math.min(2.8, Number(fitScale.toFixed(3))));
    }
    const alignedScale = isCropActive ? manualZoom * docCrop.widthRatio : manualZoom;
    return Math.max(0.5, Math.min(2.8, Number(alignedScale.toFixed(3))));
  }, [fitWidth, transPdfPaneWidth, maxBasePageWidth, isCropActive, manualZoom, docCrop.widthRatio]);

  const isHeaderFooterSeq = useCallback(
    (seqId: string): boolean => Boolean(headerFooterSeqIds?.has(seqId)),
    [headerFooterSeqIds],
  );

  const isReferenceSeq = useCallback(
    (seqId: string): boolean => Boolean(referenceSeqIds?.has(seqId)),
    [referenceSeqIds],
  );

  const togglePageNoiseExpanded = useCallback((pageNum: number): void => {
    setExpandedNoisePages((prev) => {
      const next = new Set(prev);
      if (next.has(pageNum)) {
        next.delete(pageNum);
      } else {
        next.add(pageNum);
      }
      return next;
    });
  }, []);

  const totalNoiseCount = useMemo(() => {
    const unique = new Set<string>();
    headerFooterSeqIds?.forEach((id) => unique.add(id));
    referenceSeqIds?.forEach((id) => unique.add(id));
    return unique.size;
  }, [headerFooterSeqIds, referenceSeqIds]);

  const hasAnyNoise = totalNoiseCount > 0;

  // Organize pages, flowEntries, and overlay hitboxes
  const {
    pageNumbers,
    pagesData,
    overlayBlocksByPage,
    sentenceToBlockId,
    sentenceBySeqId,
    firstSeqIdByBlockId,
  } = useMemo(() => {
    const numPages = Math.max(1, originalPdf?.numPages ?? paper.page_count ?? 1);
    const pagesArr = Array.from({ length: numPages }, (_, i) => i + 1);

    const sentencesByBlock = new Map<string, SentenceItem[]>();
    const seqToBlock = new Map<string, string>();
    const seqMap = new Map<string, SentenceItem>();
    const firstSeqByBlock = new Map<string, string>();

    for (const s of sentences) {
      const list = sentencesByBlock.get(s.block_id);
      if (list) {
        list.push(s);
      } else {
        sentencesByBlock.set(s.block_id, [s]);
        firstSeqByBlock.set(s.block_id, s.seq_id);
      }
      seqToBlock.set(s.seq_id, s.block_id);
      seqMap.set(s.seq_id, s);
    }

    const blocksByPage = new Map<number, BlockItem[]>();
    for (const p of pagesArr) {
      blocksByPage.set(p, []);
    }
    for (const b of blocks) {
      const list = blocksByPage.get(b.page_num);
      if (list) {
        list.push(b);
      } else {
        blocksByPage.set(b.page_num, [b]);
      }
    }

    const structuredPages: Array<{ pageNum: number; entries: FlowEntry[] }> = [];
    const overlaysMap = new Map<number, PdfBlockOverlay[]>();

    for (const pageNum of pagesArr) {
      const pBlocks = blocksByPage.get(pageNum) ?? [];
      const rawEntries = pBlocks.map((block) => ({
        block,
        blockSentences: sentencesByBlock.get(block.id) ?? [],
      }));
      const entries = flowEntries(rawEntries, pageNum, pageSizes[String(pageNum)], references);
      structuredPages.push({ pageNum, entries });

      const size = pageSizes[String(pageNum)] ?? { width: 612, height: 792 };
      const pageOverlays: PdfBlockOverlay[] = [];
      for (const entry of entries) {
        const { block, blockSentences } = entry;
        if (block.block_type === 'figure' && blockSentences.length === 0 && !entry.figure) {
          continue;
        }
        const [x0, y0, x1, y1] = block.bbox;
        if (x1 <= x0 || y1 <= y0 || size.width <= 0 || size.height <= 0) {
          continue;
        }
        const normLeft = Math.max(0, x0 / size.width);
        const normTop = Math.max(0, y0 / size.height);
        const normWidth = Math.min(1 - normLeft, (x1 - x0) / size.width);
        const normHeight = Math.min(1 - normTop, (y1 - y0) / size.height);
        pageOverlays.push({
          block,
          sentences: blockSentences,
          normLeft,
          normTop,
          normWidth,
          normHeight,
        });
      }
      overlaysMap.set(pageNum, pageOverlays);
    }

    return {
      pageNumbers: pagesArr,
      pagesData: structuredPages,
      overlayBlocksByPage: overlaysMap,
      sentenceToBlockId: seqToBlock,
      sentenceBySeqId: seqMap,
      firstSeqIdByBlockId: firstSeqByBlock,
    };
  }, [blocks, sentences, pageSizes, references, originalPdf, paper.page_count]);

  // Clean translation stats excluding folded noise when foldNoise is active
  const { pageSentenceStats, paperCleanTotals } = useMemo(() => {
    const byPage = new Map<number, { total: number; translated: number }>();
    let total = 0;
    let translated = 0;

    for (const s of sentences) {
      if (foldNoise && (isHeaderFooterSeq(s.seq_id) || isReferenceSeq(s.seq_id))) {
        continue;
      }
      const isTranslated = Boolean(s.translated_text && s.translated_text.trim().length > 0);
      total += 1;
      if (isTranslated) {
        translated += 1;
      }
      const st = byPage.get(s.page_num) ?? { total: 0, translated: 0 };
      st.total += 1;
      if (isTranslated) {
        st.translated += 1;
      }
      byPage.set(s.page_num, st);
    }

    return {
      pageSentenceStats: byPage,
      paperCleanTotals: { total, translated },
    };
  }, [sentences, foldNoise, isHeaderFooterSeq, isReferenceSeq]);

  const highlightsByPage = useMemo(() => {
    const hlByPage = new Map<number, HighlightItem[]>();
    for (const hl of highlights) {
      const list = hlByPage.get(hl.page_num);
      if (list) {
        list.push(hl);
      } else {
        hlByPage.set(hl.page_num, [hl]);
      }
    }
    return hlByPage;
  }, [highlights]);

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

  const sentenceOverlaysByPage = useMemo(() => {
    const map = new Map<number, PdfSentenceOverlay[]>();
    for (const [pageKey, items] of Object.entries(sentenceRectsByPage)) {
      const pageNum = Number(pageKey);
      if (!Number.isFinite(pageNum) || !Array.isArray(items) || items.length === 0) {
        continue;
      }
      const overlays: PdfSentenceOverlay[] = [];
      for (const item of items) {
        const sentence = sentenceBySeqId.get(item.seq_id);
        if (!sentence || !item.rects || item.rects.length === 0) {
          continue;
        }
        overlays.push({
          sentence,
          blockId: item.block_id,
          rects: item.rects,
        });
      }
      if (overlays.length > 0) {
        map.set(pageNum, overlays);
      }
    }
    return map;
  }, [sentenceRectsByPage, sentenceBySeqId]);

  const orderedSentences = useMemo<
    Array<{ sentence: SentenceItem; blockId: string; pageNum: number }>
  >(() => {
    const ordered: Array<{ sentence: SentenceItem; blockId: string; pageNum: number }> = [];
    for (const { pageNum, entries } of pagesData) {
      const isPageHfFolded = foldNoise && !expandedNoisePages.has(pageNum);
      const isPageRefsFolded = foldNoise && !referencesExpanded;
      for (const entry of entries) {
        if (
          entry.figure ||
          entry.equation ||
          (entry.block.block_type === 'figure' && entry.blockSentences.length === 0)
        ) {
          continue;
        }
        for (const sentence of entry.blockSentences) {
          if (isPageHfFolded && isHeaderFooterSeq(sentence.seq_id)) {
            continue;
          }
          if (isPageRefsFolded && isReferenceSeq(sentence.seq_id)) {
            continue;
          }
          ordered.push({ sentence, blockId: entry.block.id, pageNum });
        }
      }
    }
    return ordered;
  }, [
    pagesData,
    foldNoise,
    expandedNoisePages,
    referencesExpanded,
    isHeaderFooterSeq,
    isReferenceSeq,
  ]);

  const activeSelectedHighlight = useMemo(() => {
    if (!selectedHighlight) {
      return null;
    }
    const latest = highlights.find((hl) => hl.id === selectedHighlight.item.id);
    return {
      item: latest ?? selectedHighlight.item,
      anchorRect: selectedHighlight.anchorRect,
    };
  }, [selectedHighlight, highlights]);

  const isStreamingThisPaper = Boolean(
    streamingTranslate?.active && streamingTranslate.paperId === paper.id,
  );
  const isTranslationBusy = isTranslatingPages || isStreamingThisPaper;

  const currentPageStats = pageSentenceStats.get(currentVisiblePage) ?? { total: 0, translated: 0 };
  const currentPageMissingCount = Math.max(0, currentPageStats.total - currentPageStats.translated);
  const paperTotalForDisplay = sentences.length > 0 ? paperCleanTotals.total : paper.total_sentences;
  const paperTranslatedForDisplay =
    sentences.length > 0 ? paperCleanTotals.translated : paper.translated_sentences;
  const paperMissingCount = Math.max(0, paperTotalForDisplay - paperTranslatedForDisplay);

  const triggerPulseBlock = useCallback((blockId: string): void => {
    setActiveSeqId(null);
    setPulsingSeqId(null);
    setActiveBlockId(blockId);
    setPulsingBlockId(blockId);
    if (pulseTimerRef.current !== null) {
      window.clearTimeout(pulseTimerRef.current);
    }
    pulseTimerRef.current = window.setTimeout(() => {
      setPulsingBlockId(null);
      pulseTimerRef.current = null;
    }, 1800);
  }, []);

  const triggerPulseSentence = useCallback((seqId: string, blockId?: string): void => {
    setActiveBlockId(blockId ?? null);
    setPulsingBlockId(null);
    setActiveSeqId(seqId);
    setPulsingSeqId(seqId);
    if (pulseTimerRef.current !== null) {
      window.clearTimeout(pulseTimerRef.current);
    }
    pulseTimerRef.current = window.setTimeout(() => {
      setPulsingSeqId(null);
      pulseTimerRef.current = null;
    }, 1800);
  }, []);

  const reportVisiblePage = useCallback((pageNum: number): void => {
    setCurrentVisiblePage((prev) => (prev === pageNum ? prev : pageNum));
    if (lastReportedPageRef.current !== pageNum) {
      lastReportedPageRef.current = pageNum;
      onCurrentPageChangeRef.current?.(pageNum);
    }
  }, []);

  const detectVisiblePageInContainer = useCallback(
    (container: HTMLDivElement | null, pageMap: Map<number, HTMLDivElement>): number | null => {
      if (!container || pageMap.size === 0) {
        return null;
      }
      const cRect = container.getBoundingClientRect();
      const targetY = cRect.top + Math.min(180, cRect.height * 0.35);
      let bestPage = 1;
      let bestDist = Number.POSITIVE_INFINITY;
      for (const [pageNum, el] of pageMap.entries()) {
        const r = el.getBoundingClientRect();
        const dist = Math.max(r.top - targetY, targetY - r.bottom, 0);
        if (dist < bestDist) {
          bestDist = dist;
          bestPage = pageNum;
        }
      }
      return bestPage;
    },
    [],
  );

  // Measure live anchor pairs between Original PDF pane and Chinese Translation pane
  const collectSplitAnchors = useCallback((): {
    pageAnchors: RawBlockAnchor[];
    blockAnchors: RawBlockAnchor[];
  } => {
    const pdfScroll = pdfScrollRef.current;
    const zhScroll = zhScrollRef.current;
    if (!pdfScroll || !zhScroll) {
      return { pageAnchors: [], blockAnchors: [] };
    }

    const pageAnchors: RawBlockAnchor[] = [];
    for (const pageNum of pageNumbers) {
      const pdfPageEl = pdfPageElsRef.current.get(pageNum);
      const zhPageEl = zhPageElsRef.current.get(pageNum);
      if (pdfPageEl && zhPageEl) {
        pageAnchors.push({
          pageNum,
          pdfY: getElementScrollTopOffset(pdfPageEl, pdfScroll),
          zhY: getElementScrollTopOffset(zhPageEl, zhScroll),
        });
      }
    }

    const blockAnchors: RawBlockAnchor[] = [];
    for (const page of pagesData) {
      for (const entry of page.entries) {
        let addedSentenceAnchor = false;
        for (const sent of entry.blockSentences) {
          const pdfSeqEl = pdfSeqElsRef.current.get(sent.seq_id);
          const zhSeqEl = zhSeqElsRef.current.get(sent.seq_id);
          if (pdfSeqEl && zhSeqEl) {
            blockAnchors.push({
              pageNum: page.pageNum,
              pdfY: getElementScrollTopOffset(pdfSeqEl, pdfScroll),
              zhY: getElementScrollTopOffset(zhSeqEl, zhScroll),
            });
            addedSentenceAnchor = true;
          }
        }
        if (!addedSentenceAnchor) {
          const blockId = entry.block.id;
          const pdfBlockEl = pdfBlockElsRef.current.get(blockId);
          const zhBlockEl = zhBlockElsRef.current.get(blockId);
          if (pdfBlockEl && zhBlockEl) {
            blockAnchors.push({
              pageNum: page.pageNum,
              pdfY: getElementScrollTopOffset(pdfBlockEl, pdfScroll),
              zhY: getElementScrollTopOffset(zhBlockEl, zhScroll),
            });
          }
        }
      }
    }

    return { pageAnchors, blockAnchors };
  }, [pageNumbers, pagesData]);

  // Synchronized scroll handler for pdf_split and dual_pdf modes
  const handlePaneScroll = useCallback(
    (source: 'pdf' | 'zh' | 'trans_pdf'): void => {
      const now = performance.now();
      const lock = syncLockRef.current;

      // Track current visible page from whichever pane is active (avoid flicker mid-jump)
      const isJumpLocked = lock.owner === 'jump' && now < lock.until;
      if (!isJumpLocked) {
        if (source === 'pdf') {
          const p = detectVisiblePageInContainer(pdfScrollRef.current, pdfPageElsRef.current);
          if (p !== null) reportVisiblePage(p);
        } else if (source === 'zh') {
          const p = detectVisiblePageInContainer(zhScrollRef.current, zhPageElsRef.current);
          if (p !== null) reportVisiblePage(p);
        } else if (source === 'trans_pdf') {
          const p = detectVisiblePageInContainer(
            transPdfScrollRef.current,
            transPdfPageElsRef.current,
          );
          if (p !== null) reportVisiblePage(p);
        }
      }

      if (!syncScrollRef.current) {
        return;
      }
      if (effectiveLayout === 'pdf_split' && scratchpadOpenRef.current) {
        return;
      }
      if (lock.owner !== null && lock.owner !== source && now < lock.until) {
        return;
      }

      syncLockRef.current = { owner: source, until: now + 150 };
      if (syncRafRef.current !== null) {
        window.cancelAnimationFrame(syncRafRef.current);
      }

      syncRafRef.current = window.requestAnimationFrame(() => {
        syncRafRef.current = null;

        if (effectiveLayout === 'pdf_split') {
          const pdfScroll = pdfScrollRef.current;
          const zhScroll = zhScrollRef.current;
          if (!pdfScroll || !zhScroll) {
            return;
          }
          const pdfMax = Math.max(0, pdfScroll.scrollHeight - pdfScroll.clientHeight);
          const zhMax = Math.max(0, zhScroll.scrollHeight - zhScroll.clientHeight);
          const { pageAnchors, blockAnchors } = collectSplitAnchors();

          if (source === 'pdf') {
            const refLine = Math.min(120, pdfScroll.clientHeight * 0.18);
            const anchors = buildDirectionalAnchors(
              pageAnchors,
              blockAnchors,
              'pdf_to_zh',
              pdfScroll.scrollHeight,
              zhScroll.scrollHeight,
            );
            const mappedY = mapScrollByAnchors(pdfScroll.scrollTop + refLine, anchors);
            const targetTop = Math.max(0, Math.min(zhMax, mappedY - refLine));
            if (Math.abs(zhScroll.scrollTop - targetTop) >= 1) {
              zhScroll.scrollTop = targetTop;
            }
          } else if (source === 'zh') {
            const refLine = Math.min(120, zhScroll.clientHeight * 0.18);
            const anchors = buildDirectionalAnchors(
              pageAnchors,
              blockAnchors,
              'zh_to_pdf',
              zhScroll.scrollHeight,
              pdfScroll.scrollHeight,
            );
            const mappedY = mapScrollByAnchors(zhScroll.scrollTop + refLine, anchors);
            const targetTop = Math.max(0, Math.min(pdfMax, mappedY - refLine));
            if (Math.abs(pdfScroll.scrollTop - targetTop) >= 1) {
              pdfScroll.scrollTop = targetTop;
            }
          }
          return;
        }

        if (effectiveLayout === 'dual_pdf') {
          const origScroll = pdfScrollRef.current;
          const transScroll = transPdfScrollRef.current;
          if (!origScroll || !transScroll) {
            return;
          }
          const rawPairs: ScrollAnchor[] = [];
          for (const pageNum of pageNumbers) {
            const oEl = pdfPageElsRef.current.get(pageNum);
            const tEl = transPdfPageElsRef.current.get(pageNum);
            if (oEl && tEl) {
              const oY = getElementScrollTopOffset(oEl, origScroll);
              const tY = getElementScrollTopOffset(tEl, transScroll);
              rawPairs.push(
                source === 'pdf' ? { sourceY: oY, targetY: tY } : { sourceY: tY, targetY: oY },
              );
            }
          }
          const srcEl = source === 'pdf' ? origScroll : transScroll;
          const dstEl = source === 'pdf' ? transScroll : origScroll;
          const dstMax = Math.max(0, dstEl.scrollHeight - dstEl.clientHeight);
          const refLine = Math.min(120, srcEl.clientHeight * 0.18);
          const anchors = buildMonotonicAnchors(rawPairs, srcEl.scrollHeight, dstEl.scrollHeight);
          const mappedY = mapScrollByAnchors(srcEl.scrollTop + refLine, anchors);
          const targetTop = Math.max(0, Math.min(dstMax, mappedY - refLine));
          if (Math.abs(dstEl.scrollTop - targetTop) >= 1) {
            dstEl.scrollTop = targetTop;
          }
        }
      });
    },
    [collectSplitAnchors, detectVisiblePageInContainer, effectiveLayout, pageNumbers, reportVisiblePage],
  );

  // Track visible page in row_aligned mode
  const handleRowScroll = useCallback((): void => {
    const p = detectVisiblePageInContainer(rowScrollRef.current, rowPageElsRef.current);
    if (p !== null) {
      reportVisiblePage(p);
    }
  }, [detectVisiblePageInContainer, reportVisiblePage]);

  // Smoothly align a specific block/sentence in a scrollable pane
  const scrollContainerToElement = useCallback(
    (
      container: HTMLDivElement | null,
      el: HTMLElement | null,
      behavior: ScrollBehavior = 'smooth',
      align: 'reading' | 'center' = 'reading',
    ): void => {
      if (!container || !el) {
        return;
      }
      const offset = getElementScrollTopOffset(el, container);
      const elHeight = el.getBoundingClientRect().height || el.offsetHeight;
      const pad =
        align === 'center'
          ? Math.max(80, (container.clientHeight - elHeight) * 0.42)
          : Math.min(120, container.clientHeight * 0.18);
      const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
      const targetTop = Math.max(0, Math.min(maxTop, offset - pad));
      const dist = Math.abs(targetTop - container.scrollTop);
      const lockMs =
        behavior === 'smooth'
          ? Math.min(1400, Math.max(900, Math.round(dist * 0.45)))
          : 400;
      const nextUntil = performance.now() + lockMs;
      syncLockRef.current = {
        owner: 'jump',
        until:
          syncLockRef.current.owner === 'jump'
            ? Math.max(syncLockRef.current.until, nextUntil)
            : nextUntil,
      };
      container.scrollTo({ top: targetTop, behavior });
    },
    [],
  );

  const clearActiveHighlight = useCallback((): void => {
    if (pulseTimerRef.current !== null) {
      window.clearTimeout(pulseTimerRef.current);
      pulseTimerRef.current = null;
    }
    setActiveSeqId(null);
    setActiveBlockId(null);
    setPulsingSeqId(null);
    setPulsingBlockId(null);
  }, []);

  const handleClearOnBlankClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>): void => {
      if (activeSeqId === null && activeBlockId === null) {
        return;
      }
      if (window.getSelection()?.toString().trim()) {
        return;
      }
      if (
        e.target instanceof Element &&
        e.target.closest(
          '[data-seq-id], [data-bi-pdf-seq], [data-bi-pdf-block], .bi-zh-standalone-heading, button, input, textarea, select, a, .bi-inline-editor, .bi-gloss-wrap, .bi-prose-action-dock, .pl-hl-rect, .pl-hl-popover, .inline-ref-token, .pl-ink-dock-wrap, .pl-scratchpad-panel, .pl-ink-lasso-popover',
        )
      ) {
        return;
      }
      clearActiveHighlight();
    },
    [activeSeqId, activeBlockId, clearActiveHighlight],
  );

  const handleClickPdfBlock = useCallback(
    (blockId: string, pageNum: number): void => {
      const firstSeq = firstSeqIdByBlockId.get(blockId);
      if (
        (firstSeq && activeSeqId === firstSeq) ||
        (!firstSeq && activeBlockId === blockId && activeSeqId === null)
      ) {
        clearActiveHighlight();
        return;
      }
      if (firstSeq && foldNoise) {
        if (isHeaderFooterSeq(firstSeq) && !expandedNoisePages.has(pageNum)) {
          setExpandedNoisePages((prev) => {
            const next = new Set(prev);
            next.add(pageNum);
            return next;
          });
        } else if (isReferenceSeq(firstSeq) && !referencesExpanded) {
          setReferencesExpanded(true);
        }
      }
      if (firstSeq) {
        triggerPulseSentence(firstSeq, blockId);
      } else {
        triggerPulseBlock(blockId);
      }
      reportVisiblePage(pageNum);
      const zhEl =
        (firstSeq ? zhSeqElsRef.current.get(firstSeq) : null) ??
        zhBlockElsRef.current.get(blockId) ??
        zhPageElsRef.current.get(pageNum) ??
        null;
      scrollContainerToElement(zhScrollRef.current, zhEl, 'smooth');
    },
    [
      activeSeqId,
      activeBlockId,
      clearActiveHighlight,
      firstSeqIdByBlockId,
      foldNoise,
      isHeaderFooterSeq,
      isReferenceSeq,
      expandedNoisePages,
      referencesExpanded,
      reportVisiblePage,
      scrollContainerToElement,
      triggerPulseBlock,
      triggerPulseSentence,
    ],
  );

  const handleClickPdfSentence = useCallback(
    (seqId: string, blockId: string, pageNum: number): void => {
      if (activeSeqId === seqId) {
        clearActiveHighlight();
        return;
      }
      if (foldNoise) {
        if (isHeaderFooterSeq(seqId) && !expandedNoisePages.has(pageNum)) {
          setExpandedNoisePages((prev) => {
            const next = new Set(prev);
            next.add(pageNum);
            return next;
          });
        } else if (isReferenceSeq(seqId) && !referencesExpanded) {
          setReferencesExpanded(true);
        }
      }
      triggerPulseSentence(seqId, blockId);
      reportVisiblePage(pageNum);
      const zhEl =
        zhSeqElsRef.current.get(seqId) ??
        zhBlockElsRef.current.get(blockId) ??
        zhPageElsRef.current.get(pageNum) ??
        null;
      scrollContainerToElement(zhScrollRef.current, zhEl, 'smooth');
    },
    [
      activeSeqId,
      clearActiveHighlight,
      foldNoise,
      isHeaderFooterSeq,
      isReferenceSeq,
      expandedNoisePages,
      referencesExpanded,
      reportVisiblePage,
      scrollContainerToElement,
      triggerPulseSentence,
    ],
  );

  const handleClickZhSentence = useCallback(
    (seqId: string, blockId: string, pageNum: number, clickDetail = 1): void => {
      if (window.getSelection()?.toString().trim()) {
        return;
      }
      if (clickDetail >= 2) {
        return;
      }
      if (activeSeqId === seqId) {
        clearActiveHighlight();
        return;
      }
      triggerPulseSentence(seqId, blockId);
      reportVisiblePage(pageNum);
      const pdfEl =
        pdfSeqElsRef.current.get(seqId) ??
        pdfBlockElsRef.current.get(blockId) ??
        pdfPageElsRef.current.get(pageNum) ??
        null;
      scrollContainerToElement(pdfScrollRef.current, pdfEl, 'smooth');
    },
    [activeSeqId, clearActiveHighlight, reportVisiblePage, scrollContainerToElement, triggerPulseSentence],
  );

  const handleClickZhBlock = useCallback(
    (blockId: string, pageNum: number): void => {
      if (window.getSelection()?.toString().trim()) {
        return;
      }
      if (activeBlockId === blockId && activeSeqId === null) {
        clearActiveHighlight();
        return;
      }
      triggerPulseBlock(blockId);
      reportVisiblePage(pageNum);
      const pdfEl =
        pdfBlockElsRef.current.get(blockId) ??
        pdfPageElsRef.current.get(pageNum) ??
        null;
      scrollContainerToElement(pdfScrollRef.current, pdfEl, 'smooth');
    },
    [activeBlockId, activeSeqId, clearActiveHighlight, reportVisiblePage, scrollContainerToElement, triggerPulseBlock],
  );

  // Restore initial page once per paper
  useEffect(() => {
    if (restoredPaperIdRef.current === paper.id || jumpToPageRequest) {
      return;
    }
    if (effectiveLayout !== 'row_aligned' && isLoadingPdf) {
      return;
    }
    restoredPaperIdRef.current = paper.id;
    const targetPage =
      initialPageNum && initialPageNum > 1 ? Math.min(pageNumbers.length, initialPageNum) : 1;
    if (targetPage <= 1) {
      return;
    }
    const rafId = window.requestAnimationFrame(() => {
      syncLockRef.current = { owner: 'jump', until: performance.now() + 400 };
      if (effectiveLayout === 'row_aligned') {
        const el = rowPageElsRef.current.get(targetPage) ?? null;
        if (el) el.scrollIntoView({ behavior: 'instant', block: 'start' });
      } else {
        const pdfEl = pdfPageElsRef.current.get(targetPage) ?? null;
        const zhEl = zhPageElsRef.current.get(targetPage) ?? null;
        const transEl = transPdfPageElsRef.current.get(targetPage) ?? null;
        if (pdfEl) scrollContainerToElement(pdfScrollRef.current, pdfEl, 'instant');
        if (zhEl) scrollContainerToElement(zhScrollRef.current, zhEl, 'instant');
        if (transEl) scrollContainerToElement(transPdfScrollRef.current, transEl, 'instant');
      }
      reportVisiblePage(targetPage);
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [
    paper.id,
    jumpToPageRequest,
    effectiveLayout,
    isLoadingPdf,
    initialPageNum,
    pageNumbers.length,
    reportVisiblePage,
    scrollContainerToElement,
  ]);

  // Preserve current page when switching between pdf_split, row_aligned, and dual_pdf
  useEffect(() => {
    const prevLayout = prevLayoutRef.current;
    prevLayoutRef.current = effectiveLayout;
    if (prevLayout === null || prevLayout === effectiveLayout) {
      return;
    }
    const targetPage = Math.max(1, Math.min(pageNumbers.length, currentVisiblePageRef.current));
    if (targetPage <= 1) {
      return;
    }
    const rafId = window.requestAnimationFrame(() => {
      syncLockRef.current = { owner: 'jump', until: performance.now() + 400 };
      if (effectiveLayout === 'row_aligned') {
        const el = rowPageElsRef.current.get(targetPage) ?? null;
        if (el) {
          el.scrollIntoView({ behavior: 'instant', block: 'start' });
        }
      } else {
        const pdfEl = pdfPageElsRef.current.get(targetPage) ?? null;
        const zhEl = zhPageElsRef.current.get(targetPage) ?? null;
        const transEl = transPdfPageElsRef.current.get(targetPage) ?? null;
        if (pdfEl) scrollContainerToElement(pdfScrollRef.current, pdfEl, 'instant');
        if (zhEl) scrollContainerToElement(zhScrollRef.current, zhEl, 'instant');
        if (transEl) scrollContainerToElement(transPdfScrollRef.current, transEl, 'instant');
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [effectiveLayout, pageNumbers.length, scrollContainerToElement]);

  // Handle jump-to-page / block / sentence requests from Outline, Search, Notes, or References
  useEffect(() => {
    if (!jumpToPageRequest) {
      return;
    }
    if (lastHandledJumpNonceRef.current === jumpToPageRequest.nonce) {
      return;
    }
    if (effectiveLayout !== 'row_aligned' && (isLoadingPdf || !originalPdf)) {
      return;
    }

    const targetPage = Math.max(1, Math.min(pageNumbers.length, jumpToPageRequest.pageNum));
    const resolvedBlockId =
      jumpToPageRequest.blockId ??
      (jumpToPageRequest.seqId ? sentenceToBlockId.get(jumpToPageRequest.seqId) : undefined);
    const resolvedSeqId =
      jumpToPageRequest.seqId ??
      (resolvedBlockId ? firstSeqIdByBlockId.get(resolvedBlockId) : undefined);

    if (foldNoise && resolvedSeqId) {
      if (isHeaderFooterSeq(resolvedSeqId) && !expandedNoisePages.has(targetPage)) {
        setExpandedNoisePages((prev) => {
          const next = new Set(prev);
          next.add(targetPage);
          return next;
        });
        return;
      }
      if (isReferenceSeq(resolvedSeqId) && !referencesExpanded) {
        setReferencesExpanded(true);
        return;
      }
    }

    lastHandledJumpNonceRef.current = jumpToPageRequest.nonce;

    reportVisiblePage(targetPage);
    if (resolvedSeqId) {
      triggerPulseSentence(resolvedSeqId, resolvedBlockId);
    } else if (resolvedBlockId) {
      triggerPulseBlock(resolvedBlockId);
    }

    if (effectiveLayout === 'row_aligned') {
      const targetEl =
        (resolvedSeqId ? rowSeqElsRef.current.get(resolvedSeqId) : null) ??
        (resolvedBlockId ? rowBlockElsRef.current.get(resolvedBlockId) : null) ??
        rowPageElsRef.current.get(targetPage) ??
        null;
      if (targetEl) {
        scrollTarget(targetEl, 'center');
      }
      return;
    }

    if (effectiveLayout === 'pdf_split') {
      const pdfTarget =
        (resolvedSeqId ? pdfSeqElsRef.current.get(resolvedSeqId) : null) ??
        (resolvedBlockId ? pdfBlockElsRef.current.get(resolvedBlockId) : null) ??
        pdfPageElsRef.current.get(targetPage) ??
        null;
      const zhTarget =
        (resolvedSeqId ? zhSeqElsRef.current.get(resolvedSeqId) : null) ??
        (resolvedBlockId ? zhBlockElsRef.current.get(resolvedBlockId) : null) ??
        zhPageElsRef.current.get(targetPage) ??
        null;
      scrollContainerToElement(pdfScrollRef.current, pdfTarget, 'smooth');
      scrollContainerToElement(zhScrollRef.current, zhTarget, 'smooth');
      return;
    }

    if (effectiveLayout === 'dual_pdf') {
      scrollContainerToElement(
        pdfScrollRef.current,
        pdfPageElsRef.current.get(targetPage) ?? null,
        'smooth',
      );
      scrollContainerToElement(
        transPdfScrollRef.current,
        transPdfPageElsRef.current.get(targetPage) ?? null,
        'smooth',
      );
    }
  }, [
    jumpToPageRequest,
    effectiveLayout,
    isLoadingPdf,
    originalPdf,
    pageNumbers.length,
    sentenceToBlockId,
    firstSeqIdByBlockId,
    reportVisiblePage,
    triggerPulseBlock,
    triggerPulseSentence,
    scrollContainerToElement,
    foldNoise,
    expandedNoisePages,
    referencesExpanded,
    isHeaderFooterSeq,
    isReferenceSeq,
  ]);

  // Keyboard J / K sentence-by-sentence navigation syncing both panes
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.ctrlKey || e.metaKey || e.altKey) {
        return;
      }
      const key = e.key.toLowerCase();
      if (key !== 'j' && key !== 'k') {
        return;
      }
      if (isTypingTarget(e.target)) {
        return;
      }
      if (editingSeqId !== null || selectedHighlight !== null) {
        return;
      }
      if (effectiveLayout === 'dual_pdf' || orderedSentences.length === 0) {
        return;
      }
      if (
        document.querySelector(
          '.modal-backdrop, .search-popover, .research-drawer, .pl-dialog, .quick-note-popover',
        )
      ) {
        return;
      }

      e.preventDefault();
      const delta = key === 'j' ? 1 : -1;
      let nextIdx = -1;
      if (activeSeqId) {
        const currentIdx = orderedSentences.findIndex(
          (item) => item.sentence.seq_id === activeSeqId,
        );
        if (currentIdx !== -1) {
          nextIdx = Math.max(0, Math.min(orderedSentences.length - 1, currentIdx + delta));
        }
      }
      if (nextIdx === -1) {
        const firstOnCurrentPage = orderedSentences.findIndex(
          (item) => item.pageNum === currentVisiblePageRef.current,
        );
        nextIdx =
          firstOnCurrentPage !== -1
            ? firstOnCurrentPage
            : delta > 0
              ? 0
              : orderedSentences.length - 1;
      }

      const target = orderedSentences[nextIdx];
      if (!target) {
        return;
      }

      const { sentence, blockId, pageNum } = target;
      triggerPulseSentence(sentence.seq_id, blockId);
      if (pageNum !== currentVisiblePageRef.current) {
        reportVisiblePage(pageNum);
      }
      if (effectiveLayout === 'pdf_split') {
        requestPageSentenceRects(pageNum);
        const pdfEl =
          pdfSeqElsRef.current.get(sentence.seq_id) ??
          pdfBlockElsRef.current.get(blockId) ??
          pdfPageElsRef.current.get(pageNum) ??
          null;
        const zhEl =
          zhSeqElsRef.current.get(sentence.seq_id) ??
          zhBlockElsRef.current.get(blockId) ??
          zhPageElsRef.current.get(pageNum) ??
          null;
        scrollContainerToElement(pdfScrollRef.current, pdfEl, 'smooth', 'center');
        scrollContainerToElement(zhScrollRef.current, zhEl, 'smooth', 'center');
      } else if (effectiveLayout === 'row_aligned') {
        const rowEl =
          rowSeqElsRef.current.get(sentence.seq_id) ??
          rowBlockElsRef.current.get(blockId) ??
          rowPageElsRef.current.get(pageNum) ??
          null;
        if (rowEl) {
          scrollTarget(rowEl, 'center');
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeSeqId,
    editingSeqId,
    selectedHighlight,
    effectiveLayout,
    orderedSentences,
    triggerPulseSentence,
    reportVisiblePage,
    requestPageSentenceRects,
    scrollContainerToElement,
  ]);

  // Jump & pulse when Notes panel or search focuses a highlight inside View C
  useEffect(() => {
    if (!focusedHighlight || !originalPdf || isLoadingPdf) {
      return;
    }
    if (lastHandledHighlightNonceRef.current === focusedHighlight.nonce) {
      return;
    }
    const targetPage = Math.max(1, Math.min(pageNumbers.length, focusedHighlight.pageNum));
    if (effectiveLayout === 'row_aligned' && pdfUrl) {
      updatePrefs({ layout: 'pdf_split' });
      return;
    }
    lastHandledHighlightNonceRef.current = focusedHighlight.nonce;
    reportVisiblePage(targetPage);

    const container = pdfScrollRef.current;
    if (container) {
      const escapedId =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(focusedHighlight.id)
          : focusedHighlight.id.replace(/["\\]/g, '\\$&');
      const hlEl = container.querySelector<HTMLElement>(`[data-pl-hl-id="${escapedId}"]`);
      if (hlEl) {
        scrollContainerToElement(container, hlEl, 'smooth', 'center');
      } else {
        const pageEl = pdfPageElsRef.current.get(targetPage) ?? null;
        scrollContainerToElement(container, pageEl, 'smooth', 'reading');
      }
      if (effectiveLayout === 'pdf_split') {
        const zhPageEl = zhPageElsRef.current.get(targetPage) ?? null;
        scrollContainerToElement(zhScrollRef.current, zhPageEl, 'smooth', 'reading');
      } else if (effectiveLayout === 'dual_pdf') {
        const transPageEl = transPdfPageElsRef.current.get(targetPage) ?? null;
        scrollContainerToElement(transPdfScrollRef.current, transPageEl, 'smooth', 'reading');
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
  }, [
    focusedHighlight,
    originalPdf,
    isLoadingPdf,
    effectiveLayout,
    pdfUrl,
    pageNumbers.length,
    updatePrefs,
    reportVisiblePage,
    scrollContainerToElement,
  ]);

  const handleSelectHighlight = useCallback(
    (item: HighlightItem, anchorRect: DOMRect): void => {
      setSelectedHighlight({ item, anchorRect });
    },
    [],
  );

  const handleDeleteSelectedHighlight = useMemo(() => {
    if (!onDeleteHighlight) {
      return undefined;
    }
    return async (id: string): Promise<void> => {
      await onDeleteHighlight(id);
      setSelectedHighlight((prev) => (prev && prev.item.id === id ? null : prev));
    };
  }, [onDeleteHighlight]);

  const extractHighlightQuoteAndBlock = useCallback(
    (pageNum: number, rect: Box): { quoteText: string; blockId: string | null } => {
      const pageSentenceOverlays = sentenceOverlaysByPage.get(pageNum) ?? [];
      const matchedSentences: SentenceItem[] = [];
      const seenSeqIds = new Set<string>();
      let bestBlockId: string | null = null;
      let bestBlockArea = 0;

      for (const item of pageSentenceOverlays) {
        let overlap = 0;
        for (const sr of item.rects) {
          overlap += computeBoxOverlapArea(rect, sr);
        }
        if (overlap > 0) {
          if (!seenSeqIds.has(item.sentence.seq_id)) {
            seenSeqIds.add(item.sentence.seq_id);
            matchedSentences.push(item.sentence);
          }
          if (overlap > bestBlockArea) {
            bestBlockArea = overlap;
            bestBlockId = item.blockId;
          }
        }
      }

      let quoteText = matchedSentences
        .map((s) => s.source_text.trim())
        .filter((t) => t.length > 0)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();

      let fallbackBlockId: string | null = null;
      let fallbackBlockText = '';
      let fallbackArea = 0;
      const pageBlocks = overlayBlocksByPage.get(pageNum) ?? [];
      for (const item of pageBlocks) {
        const blockBox: [number, number, number, number] = [
          item.normLeft,
          item.normTop,
          item.normLeft + item.normWidth,
          item.normTop + item.normHeight,
        ];
        const area = computeBoxOverlapArea(rect, blockBox);
        if (area > fallbackArea) {
          fallbackArea = area;
          fallbackBlockId = item.block.id;
          fallbackBlockText =
            item.sentences.map((s) => s.source_text).join(' ').trim() ||
            item.block.source_text.trim();
        }
      }

      if (!quoteText && fallbackBlockText) {
        quoteText = fallbackBlockText;
      }
      if (quoteText.length > 260) {
        quoteText = `${quoteText.slice(0, 259).trimEnd()}…`;
      }

      return {
        quoteText,
        blockId: bestBlockId ?? fallbackBlockId,
      };
    },
    [sentenceOverlaysByPage, overlayBlocksByPage],
  );

  const handleFinishHighlightDrag = useCallback(
    (pageNum: number, rect: Box): void => {
      if (!onCreateHighlight) {
        return;
      }
      const { quoteText, blockId } = extractHighlightQuoteAndBlock(pageNum, rect);
      void onCreateHighlight({
        page_num: pageNum,
        rects: [rect],
        color: highlightColor,
        quote_text: quoteText,
        note_text: '',
        block_id: blockId,
      });
    },
    [extractHighlightQuoteAndBlock, highlightColor, onCreateHighlight],
  );

  const handlePdfLassoAction = useCallback(
    (action: InkLassoActionType, payload: InkLassoActionPayload): void => {
      if (!onLassoAction) {
        return;
      }
      const { quoteText, blockId } = extractHighlightQuoteAndBlock(payload.pageNum, payload.bbox);
      const pageSentenceOverlays = sentenceOverlaysByPage.get(payload.pageNum) ?? [];
      const matchedSentences: SentenceItem[] = [];
      const seenSeqIds = new Set<string>();
      for (const item of pageSentenceOverlays) {
        let overlap = 0;
        for (const sr of item.rects) {
          overlap += computeBoxOverlapArea(payload.bbox, sr);
        }
        if (overlap > 0 && !seenSeqIds.has(item.sentence.seq_id)) {
          seenSeqIds.add(item.sentence.seq_id);
          matchedSentences.push(item.sentence);
        }
      }
      const translatedText = matchedSentences
        .map((s) => (s.translated_text ?? '').trim())
        .filter((t) => t.length > 0)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      const seqId =
        matchedSentences[0]?.seq_id ??
        (blockId ? firstSeqIdByBlockId.get(blockId) : undefined);
      onLassoAction(action, payload, quoteText, {
        translatedText: translatedText || undefined,
        blockId,
        seqId,
      });
    },
    [extractHighlightQuoteAndBlock, sentenceOverlaysByPage, firstSeqIdByBlockId, onLassoAction],
  );

  // Draggable vertical divider handler
  const handleStartResize = useCallback(
    (e: React.PointerEvent<HTMLDivElement>): void => {
      const stageEl = stageRef.current;
      if (!stageEl) {
        return;
      }
      e.preventDefault();
      const target = e.currentTarget;
      target.setPointerCapture(e.pointerId);
      const rect = stageEl.getBoundingClientRect();
      if (rect.width <= 0) {
        return;
      }
      const onMove = (ev: PointerEvent): void => {
        const nextRatio = clampSplitRatio((ev.clientX - rect.left) / rect.width);
        updatePrefs({ splitRatio: nextRatio });
      };
      const onUp = (): void => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [updatePrefs],
  );

  const adjustZoom = (delta: number): void => {
    const base = fitWidth ? computedScale : manualZoom;
    const next = Math.max(0.5, Math.min(2.8, Number((base + delta).toFixed(2))));
    setFitWidth(false);
    setManualZoom(next);
  };

  const handleToggleCropMargins = (): void => {
    const nextCrop = !effectiveCropMargins;
    if (onToggleCropMargins) {
      onToggleCropMargins();
      updatePrefs({ cropMargins: nextCrop });
    } else {
      updatePrefs({ cropMargins: nextCrop });
    }
  };

  const renderLinkedText = useCallback(
    (text: string): React.ReactNode => {
      if (!text || !hasAnyReferences(references) || (!onHoverReference && !onClickReference)) {
        return text;
      }
      const segments = tokenizeReferenceSegments(text, references);
      if (segments.length === 1 && segments[0]?.type === 'text') {
        return text;
      }
      return segments.map((seg, idx) => {
        if (seg.type === 'text') {
          return <React.Fragment key={`t-${idx}`}>{seg.text}</React.Fragment>;
        }
        return (
          <span
            key={`r-${idx}-${seg.kind}-${seg.label}`}
            className={`inline-ref-token inline-ref-${seg.kind}`}
            role="button"
            tabIndex={0}
            onMouseEnter={(e) => {
              if (!onHoverReference) return;
              const rect = e.currentTarget.getBoundingClientRect();
              onHoverReference({
                kind: seg.kind,
                label: seg.label,
                anchorX: rect.left + rect.width / 2,
                anchorY: rect.bottom,
              });
            }}
            onMouseLeave={() => onLeaveReference?.()}
            onClick={(e) => {
              if (!onClickReference) return;
              e.stopPropagation();
              const rect = e.currentTarget.getBoundingClientRect();
              onClickReference({
                kind: seg.kind,
                label: seg.label,
                anchorX: rect.left + rect.width / 2,
                anchorY: rect.bottom,
                pinnedByClick: true,
              });
            }}
            onKeyDown={(e) => {
              if (!onClickReference) return;
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                const rect = e.currentTarget.getBoundingClientRect();
                onClickReference({
                  kind: seg.kind,
                  label: seg.label,
                  anchorX: rect.left + rect.width / 2,
                  anchorY: rect.bottom,
                  pinnedByClick: true,
                });
              }
            }}
          >
            {seg.text}
          </span>
        );
      });
    },
    [references, onHoverReference, onLeaveReference, onClickReference],
  );

  const startEditSentence = (sentence: SentenceItem): void => {
    setEditingSeqId(sentence.seq_id);
    setDraftTranslation(sentence.translated_text ?? '');
  };

  const commitEditSentence = async (seqId: string): Promise<void> => {
    if (isSavingTranslation) {
      return;
    }
    setIsSavingTranslation(true);
    try {
      await onEditTranslation(seqId, draftTranslation.trim());
      setEditingSeqId(null);
    } finally {
      setIsSavingTranslation(false);
    }
  };

  const openQuickNoteForBlock = useCallback(
    (
      e: React.MouseEvent,
      pageNum: number,
      blockId: string,
      blockSentences: SentenceItem[],
      fallbackSource: string,
    ): void => {
      e.preventDefault();
      const sourceText =
        blockSentences.map((s) => s.source_text).join(' ').trim() || fallbackSource.trim();
      const translatedText = blockSentences
        .map((s) => s.translated_text ?? '')
        .map((t) => t.trim())
        .filter((t) => t.length > 0)
        .join(' ');
      onOpenQuickNote({
        x: e.clientX,
        y: e.clientY,
        pageNum,
        blockId,
        sourceText,
        translatedText: translatedText || undefined,
        seqId: blockSentences[0]?.seq_id,
      });
    },
    [onOpenQuickNote],
  );

  const renderInlineEditor = (sentence: SentenceItem): React.ReactNode => (
    <div
      className="bi-inline-editor"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="bi-inline-editor-head">
        <span className="sentence-seq-chip active">{sentence.seq_id}</span>
        <span>修订中文译文</span>
      </div>
      <textarea
        className="inline-edit-textarea"
        rows={3}
        value={draftTranslation}
        onChange={(e) => setDraftTranslation(e.target.value)}
        placeholder="输入本句中文译文..."
        autoFocus
      />
      <div className="inline-edit-actions">
        <button
          type="button"
          className="btn-secondary-sm"
          onClick={() => setEditingSeqId(null)}
          disabled={isSavingTranslation}
        >
          <X size={13} />
          取消
        </button>
        <button
          type="button"
          className="btn-primary-sm"
          onClick={() => void commitEditSentence(sentence.seq_id)}
          disabled={isSavingTranslation}
        >
          <Check size={13} />
          {isSavingTranslation ? '保存中...' : '保存'}
        </button>
      </div>
    </div>
  );

  const renderFigureOrEquationCard = (
    entry: FlowEntry,
    pageNum: number,
    fullWidthSpan = false,
  ): React.ReactNode => {
    if (entry.figure) {
      const fig = entry.figure;
      const pinItem = toPinnedReferenceItem({ kind: fig.kind, item: fig });
      const isPinned = Boolean(pinnedIds?.has(pinItem.id));
      const imgSrc = fig.crop_url ?? fig.image_url;
      return (
        <div
          key={`bi-fig-${entry.block.id}`}
          ref={(el) => {
            if (fullWidthSpan) {
              if (el) rowBlockElsRef.current.set(entry.block.id, el);
              else rowBlockElsRef.current.delete(entry.block.id);
            } else {
              if (el) zhBlockElsRef.current.set(entry.block.id, el);
              else zhBlockElsRef.current.delete(entry.block.id);
            }
          }}
          className={`bi-media-card ${fullWidthSpan ? 'bi-row-fullspan' : ''}`}
        >
          <div className="bi-media-head">
            <span className="bi-media-badge">{fig.display_label}</span>
            {onTogglePinReference && (
              <button
                type="button"
                className={`mini-action-btn ${isPinned ? 'accent' : ''}`}
                onClick={() => onTogglePinReference(pinItem)}
              >
                <Pin size={11} />
                {isPinned ? '已钉住' : '钉图'}
              </button>
            )}
          </div>
          {imgSrc && <img src={imgSrc} alt={fig.display_label} className="bi-media-img" loading="lazy" />}
          {fig.caption && <p className="bi-media-caption">{fig.caption}</p>}
        </div>
      );
    }

    if (entry.equation) {
      const eq = entry.equation;
      const pinItem = toPinnedReferenceItem({ kind: 'equation', item: eq });
      const isPinned = Boolean(pinnedIds?.has(pinItem.id));
      return (
        <div
          key={`bi-eq-${entry.block.id}`}
          ref={(el) => {
            if (fullWidthSpan) {
              if (el) rowBlockElsRef.current.set(entry.block.id, el);
              else rowBlockElsRef.current.delete(entry.block.id);
            } else {
              if (el) zhBlockElsRef.current.set(entry.block.id, el);
              else zhBlockElsRef.current.delete(entry.block.id);
            }
          }}
          className={`bi-media-card bi-equation-card pl-longpress-surface ${fullWidthSpan ? 'bi-row-fullspan' : ''}`}
          onPointerDown={(e) => {
            if (e.target instanceof Element && e.target.closest('button')) {
              return;
            }
            longPress.start(e, {
              kind: 'equation',
              pageNum,
              equation: eq,
              blockId: entry.block.id,
            });
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            onOpenQuickNote({
              x: e.clientX,
              y: e.clientY,
              pageNum,
              blockId: entry.block.id,
              sourceText: eq.text,
              equation: eq,
            });
          }}
        >
          <div className="bi-media-head">
            <span className="bi-media-badge">{eq.display_label}</span>
            <div className="bi-media-actions">
              <button
                type="button"
                className="mini-action-btn"
                onClick={() => onAskEquation(eq)}
              >
                问公式
              </button>
              {onTogglePinReference && (
                <button
                  type="button"
                  className={`mini-action-btn ${isPinned ? 'accent' : ''}`}
                  onClick={() => onTogglePinReference(pinItem)}
                >
                  <Pin size={11} />
                  {isPinned ? '已钉住' : '钉住'}
                </button>
              )}
            </div>
          </div>
          {eq.crop_url ? (
            <img src={eq.crop_url} alt={eq.display_label} className="bi-media-img bi-eq-img" loading="lazy" />
          ) : (
            <code className="bi-eq-fallback">{eq.text}</code>
          )}
        </div>
      );
    }

    if (entry.block.block_type === 'figure' && entry.block.image_url) {
      const size = pageSizes[String(pageNum)];
      const [bx0, by0, bx1, by1] = entry.block.bbox;
      const isTinyBadge =
        Boolean(references) &&
        size !== undefined &&
        size.width > 0 &&
        size.height > 0 &&
        (bx1 - bx0) / size.width < 0.18 &&
        (by1 - by0) / size.height < 0.14;
      if (isTinyBadge) {
        return null;
      }
      return (
        <div
          key={`bi-rawfig-${entry.block.id}`}
          className={`bi-media-card ${fullWidthSpan ? 'bi-row-fullspan' : ''}`}
        >
          <div className="bi-media-head">
            <span className="bi-media-badge">图 · P.{pageNum}</span>
          </div>
          <img
            src={entry.block.image_url}
            alt={`Figure on Page ${pageNum}`}
            className="bi-media-img"
            loading="lazy"
          />
        </div>
      );
    }

    return null;
  };

  const renderNoiseToggleBtn = (): React.ReactNode => {
    if (!hasAnyNoise) {
      return null;
    }
    return (
      <button
        type="button"
        className={`bi-noise-toggle-btn ${foldNoise ? 'is-active' : ''}`}
        aria-pressed={foldNoise}
        onClick={() => setFoldNoise((prev) => !prev)}
        title={
          foldNoise
            ? `已自动折叠 ${totalNoiseCount} 条页眉/页脚/参考文献噪音，点击展开全部原始条目`
            : '点击重新开启降噪，折叠页眉/页脚与参考文献'
        }
      >
        <Filter size={11} />
        {foldNoise ? '降噪: 开' : '降噪: 关'}
      </button>
    );
  };

  const renderPageStatsLabel = (
    pStats: { total: number; translated: number },
    hfCount: number,
    refCount: number,
  ): string => {
    if (pStats.total > 0) {
      return `已译 ${pStats.translated}/${pStats.total} 句`;
    }
    if (foldNoise && refCount > 0) {
      return `参考文献页（${refCount} 条已折叠）`;
    }
    if (foldNoise && hfCount > 0) {
      return '仅页眉/版权信息';
    }
    return '无正文句';
  };

  const renderTranslatePageAction = (pageNum: number, missingCount: number): React.ReactNode => {
    if (missingCount <= 0) {
      return null;
    }
    return (
      <button
        type="button"
        className="bi-inline-translate-btn"
        disabled={isTranslationBusy}
        onClick={(e) => {
          e.stopPropagation();
          if (hasApiAvailable) {
            void onTranslatePages([pageNum]);
          } else {
            onOpenTranslationModal();
          }
        }}
        title={
          hasApiAvailable
            ? `仅翻译第 ${pageNum} 页缺失的 ${missingCount} 句（约 2 秒）`
            : '打开翻译面板配置 API 或外部 AI 接力'
        }
      >
        {isTranslationBusy ? <Loader2 size={11} className="spin" /> : <Wand2 size={11} />}
        {hasApiAvailable ? `翻译本页 (${missingCount}句)` : '去翻译'}
      </button>
    );
  };

  // Pane A: Original PDF Scrollable Pane
  const renderOriginalPdfPane = (): React.ReactNode => (
    <div
      className="bi-pane bi-pane-pdf"
      style={{
        flexGrow: prefs.swapSides ? 1 - prefs.splitRatio : prefs.splitRatio,
      }}
    >
      <div className="bi-pane-header">
        <span className="bi-pane-lang-tag en">EN · 原版 PDF</span>
        <span className="bi-pane-meta">P.{currentVisiblePage} / {pageNumbers.length}</span>
      </div>
      <div
        ref={pdfScrollRef}
        className={`bi-pane-scroll bi-pdf-scroll ${highlightDrawMode ? 'is-hl-draw' : ''}`}
        onScroll={() => handlePaneScroll('pdf')}
        onClick={handleClearOnBlankClick}
      >
        {isLoadingPdf && (
          <div className="pdf-state-card">
            <Loader2 size={20} className="spin" />
            <span>正在渲染原版 PDF...</span>
          </div>
        )}
        {pdfLoadError && (
          <div className="pdf-state-card error">
            <AlertCircle size={18} />
            <span>{pdfLoadError}</span>
          </div>
        )}
        {!isLoadingPdf && !pdfLoadError && originalPdf && (
          <div className="bi-pdf-pages-stack">
            {pageNumbers.map((pageNum) => {
              const pageSize = pageSizes[String(pageNum)] ?? { width: 612, height: 792 };
              const rawPageCrop = isCropActive ? pageCrops[pageNum] : undefined;
              const pageCropBox = rawPageCrop?.isCropped ? rawPageCrop : undefined;
              const pageScale = resolveOriginalPageScale(pageSize, pageCropBox);
              return (
                <BilingualPdfPage
                  key={`bi-orig-${paper.id}-${pageNum}`}
                  paperId={paper.id}
                  pdfDoc={originalPdf}
                  pageNum={pageNum}
                  scale={pageScale}
                  pageSize={pageSize}
                  paneKind="original"
                  cropBox={pageCropBox}
                  overlayBlocks={
                    effectiveLayout === 'pdf_split' ? overlayBlocksByPage.get(pageNum) ?? [] : []
                  }
                  sentenceOverlays={
                    effectiveLayout === 'pdf_split' ? sentenceOverlaysByPage.get(pageNum) ?? [] : []
                  }
                  hoveredBlockId={hoveredBlockId}
                  activeBlockId={activeBlockId}
                  pulsingBlockId={pulsingBlockId}
                  hoveredSeqId={hoveredSeqId}
                  activeSeqId={activeSeqId}
                  pulsingSeqId={pulsingSeqId}
                  references={references}
                  referenceEvents={referenceEvents}
                  pageHighlights={highlightsByPage.get(pageNum) ?? []}
                  highlightDrawMode={highlightDrawMode}
                  highlightColor={highlightColor}
                  pulsingHighlightId={pulsingHighlightId}
                  selectedHighlightId={activeSelectedHighlight?.item.id ?? null}
                  onSelectHighlight={handleSelectHighlight}
                  onFinishHighlightDrag={handleFinishHighlightDrag}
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
                  registerPageEl={(p, el) => {
                    if (el) pdfPageElsRef.current.set(p, el);
                    else pdfPageElsRef.current.delete(p);
                  }}
                  registerBlockEl={(id, el) => {
                    if (el) pdfBlockElsRef.current.set(id, el);
                    else pdfBlockElsRef.current.delete(id);
                  }}
                  registerSentenceEl={(seqId, el) => {
                    if (el) pdfSeqElsRef.current.set(seqId, el);
                    else pdfSeqElsRef.current.delete(seqId);
                  }}
                  onPageNearby={requestPageSentenceRects}
                  onHoverBlock={setHoveredBlockId}
                  onClickBlock={handleClickPdfBlock}
                  onContextMenuBlock={(e, item) => {
                    const stageEl = e.currentTarget.closest('.bi-pdf-page-stage');
                    const eq =
                      stageEl instanceof HTMLDivElement
                        ? findEquationAtStagePoint(pageNum, stageEl, e.clientX, e.clientY)
                        : null;
                    if (eq) {
                      e.preventDefault();
                      e.stopPropagation();
                      onOpenQuickNote({
                        x: e.clientX,
                        y: e.clientY,
                        pageNum,
                        blockId: item.block.id,
                        sourceText: eq.text,
                        equation: eq,
                      });
                      return;
                    }
                    e.stopPropagation();
                    openQuickNoteForBlock(
                      e,
                      pageNum,
                      item.block.id,
                      item.sentences,
                      item.block.source_text,
                    );
                  }}
                  onLongPressBlock={(e, item) => {
                    e.stopPropagation();
                    const stageEl = e.currentTarget.closest('.bi-pdf-page-stage');
                    const eq =
                      stageEl instanceof HTMLDivElement
                        ? findEquationAtStagePoint(pageNum, stageEl, e.clientX, e.clientY)
                        : null;
                    if (eq) {
                      longPress.start(e, {
                        kind: 'equation',
                        pageNum,
                        equation: eq,
                        blockId: item.block.id,
                      });
                      return;
                    }
                    longPress.start(e, {
                      kind: 'block',
                      pageNum,
                      blockId: item.block.id,
                      sentences: item.sentences,
                      fallbackSource: item.block.source_text,
                    });
                  }}
                  onHoverSentence={setHoveredSeqId}
                  onClickSentence={handleClickPdfSentence}
                  onContextMenuSentence={(e, item) => {
                    const stageEl = e.currentTarget.closest('.bi-pdf-page-stage');
                    const eq =
                      stageEl instanceof HTMLDivElement
                        ? findEquationAtStagePoint(pageNum, stageEl, e.clientX, e.clientY)
                        : null;
                    if (eq) {
                      e.preventDefault();
                      e.stopPropagation();
                      onOpenQuickNote({
                        x: e.clientX,
                        y: e.clientY,
                        pageNum,
                        blockId: item.blockId,
                        sourceText: eq.text,
                        equation: eq,
                      });
                      return;
                    }
                    e.stopPropagation();
                    openQuickNoteForBlock(
                      e,
                      pageNum,
                      item.blockId,
                      [item.sentence],
                      item.sentence.source_text,
                    );
                  }}
                  onLongPressSentence={(e, item) => {
                    e.stopPropagation();
                    const stageEl = e.currentTarget.closest('.bi-pdf-page-stage');
                    const eq =
                      stageEl instanceof HTMLDivElement
                        ? findEquationAtStagePoint(pageNum, stageEl, e.clientX, e.clientY)
                        : null;
                    if (eq) {
                      longPress.start(e, {
                        kind: 'equation',
                        pageNum,
                        equation: eq,
                        blockId: item.blockId,
                      });
                      return;
                    }
                    longPress.start(e, {
                      kind: 'block',
                      pageNum,
                      blockId: item.blockId,
                      sentences: [item.sentence],
                      fallbackSource: item.sentence.source_text,
                    });
                  }}
                  onLongPressStage={(e, pNum, stageEl) => {
                    if (e.target instanceof Element && e.target.closest('button, a, .pl-pdf-link')) {
                      return;
                    }
                    const eq = findEquationAtStagePoint(pNum, stageEl, e.clientX, e.clientY);
                    if (eq) {
                      longPress.start(e, {
                        kind: 'equation',
                        pageNum: pNum,
                        equation: eq,
                        blockId: eq.block_id ?? undefined,
                      });
                      return;
                    }
                    longPress.start(e, { kind: 'page', pageNum: pNum });
                  }}
                  onContextMenuStage={(e, pNum, stageEl) => {
                    const eq = findEquationAtStagePoint(pNum, stageEl, e.clientX, e.clientY);
                    if (eq) {
                      e.preventDefault();
                      onOpenQuickNote({
                        x: e.clientX,
                        y: e.clientY,
                        pageNum: pNum,
                        blockId: eq.block_id ?? undefined,
                        sourceText: eq.text,
                        equation: eq,
                      });
                    }
                  }}
                />
              );
            })}
          </div>
        )}
      </div>
    </div>
  );

  // Pane B1: Structured Chinese Translation Pane OR Embedded Per-Page Scratchpad (for pdf_split)
  const renderChineseStreamPane = (): React.ReactNode => {
    const isProseMode = prefs.zhFlowMode === 'prose';
    const showEmbeddedScratchpad = scratchpadOpen && Boolean(onCommitInkStroke && onDeleteInkStroke);

    return (
      <div
        className={`bi-pane bi-pane-zh ${isProseMode ? 'is-prose-mode' : 'is-sentence-mode'}`}
        style={{
          flexGrow: prefs.swapSides ? prefs.splitRatio : 1 - prefs.splitRatio,
        }}
      >
        <div className="bi-pane-header">
          <div className="bi-zh-flow-switch" role="tablist" aria-label="右栏内容切换">
            <button
              type="button"
              role="tab"
              aria-selected={!showEmbeddedScratchpad}
              className={`bi-zh-flow-btn ${!showEmbeddedScratchpad ? 'active' : ''}`}
              onClick={() => onSetScratchpadOpen?.(false)}
              title="查看中文对照译文"
            >
              中文译文
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={showEmbeddedScratchpad}
              className={`bi-zh-flow-btn ${showEmbeddedScratchpad ? 'active' : ''}`}
              onClick={() => onSetScratchpadOpen?.(true)}
              title={`切换到第 ${currentVisiblePage} 页推公式草稿纸`}
            >
              <NotebookPen size={11} style={{ marginRight: 3, verticalAlign: '-1px' }} />
              推公式草稿纸
              {currentPageScratchpadStrokeCount > 0 && (
                <span className="pl-ink-badge" style={{ marginLeft: 4 }}>
                  {currentPageScratchpadStrokeCount}
                </span>
              )}
            </button>
          </div>
          {!showEmbeddedScratchpad && (
            <div className="bi-pane-header-right">
              <div className="bi-zh-flow-switch" role="group" aria-label="译文排版方式">
                <button
                  type="button"
                  className={`bi-zh-flow-btn ${isProseMode ? 'active' : ''}`}
                  aria-pressed={isProseMode}
                  onClick={() => updatePrefs({ zhFlowMode: 'prose' })}
                  title="连贯成文排版（像直接翻译的论文一样阅读，点击任意句可词注/编辑/速记，双击改译文，右键或长按速记）"
                >
                  成文
                </button>
                <button
                  type="button"
                  className={`bi-zh-flow-btn ${!isProseMode ? 'active' : ''}`}
                  aria-pressed={!isProseMode}
                  onClick={() => updatePrefs({ zhFlowMode: 'sentence' })}
                  title="逐句卡片模式（显示 S001 句号与每句独立按钮，适合逐句精校）"
                >
                  逐句
                </button>
              </div>
              {renderNoiseToggleBtn()}
              <span className="bi-pane-meta">
                本页 {currentPageStats.translated}/{currentPageStats.total} 句
              </span>
              {renderTranslatePageAction(currentVisiblePage, currentPageMissingCount)}
            </div>
          )}
        </div>

        {showEmbeddedScratchpad && onCommitInkStroke && onDeleteInkStroke && (
          <PageScratchpadPanel
            variant="embedded"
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

        <div
          ref={zhScrollRef}
          className="bi-pane-scroll bi-zh-scroll"
          style={showEmbeddedScratchpad ? { display: 'none' } : undefined}
          onScroll={() => handlePaneScroll('zh')}
          onClick={handleClearOnBlankClick}
        >
          <div className={`bi-zh-sheet ${isProseMode ? 'is-prose' : 'is-sentence-list'}`}>
            {pagesData.map(({ pageNum, entries }) => {
              const pStats = pageSentenceStats.get(pageNum) ?? { total: 0, translated: 0 };
              const pMissing = Math.max(0, pStats.total - pStats.translated);
              const isHeaderFolded = foldNoise && !expandedNoisePages.has(pageNum);
              const isRefsFolded = foldNoise && !referencesExpanded;
              const { chunks, hfCount, refCount } = buildPageDisplayPlan(
                entries,
                pageNum,
                foldNoise,
                isHeaderFolded,
                isRefsFolded,
                headerFooterSeqIds,
                referenceSeqIds,
              );
              let shownHfCollapseBar = false;
              let shownRefsCollapseBar = false;

              return (
                <section
                  key={`bi-zh-page-${pageNum}`}
                  ref={(el) => {
                    if (el) zhPageElsRef.current.set(pageNum, el as HTMLDivElement);
                    else zhPageElsRef.current.delete(pageNum);
                  }}
                  className="bi-zh-page-section"
                  data-bi-zh-page={pageNum}
                >
                  <div className="bi-page-divider">
                    <span className="bi-page-divider-label">PAGE {pageNum}</span>
                    <span className="bi-page-divider-stats">
                      {renderPageStatsLabel(pStats, hfCount, refCount)}
                    </span>
                    {renderTranslatePageAction(pageNum, pMissing)}
                  </div>

                  {chunks.map((chunk) => {
                    if (chunk.kind === 'media') {
                      return renderFigureOrEquationCard(chunk.entry, pageNum, false);
                    }
                    if (chunk.kind === 'heading_plain') {
                      const hBlock = chunk.entry.block;
                      const isHovered = hoveredBlockId === hBlock.id;
                      const isActive = activeBlockId === hBlock.id;
                      const isPulsing = pulsingBlockId === hBlock.id;
                      return (
                        <h3
                          key={`bi-zh-hdg-${hBlock.id}`}
                          ref={(el) => {
                            if (el) zhBlockElsRef.current.set(hBlock.id, el);
                            else zhBlockElsRef.current.delete(hBlock.id);
                          }}
                          className={[
                            'bi-zh-standalone-heading',
                            isHovered ? 'is-cross-hover' : '',
                            isActive ? 'is-cross-active' : '',
                            isPulsing ? 'is-locate-pulse' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          data-bi-zh-block={hBlock.id}
                          onMouseEnter={() => setHoveredBlockId(hBlock.id)}
                          onMouseLeave={() => setHoveredBlockId(null)}
                          onClick={() => handleClickZhBlock(hBlock.id, pageNum)}
                        >
                          {hBlock.source_text.trim()}
                        </h3>
                      );
                    }
                    if (chunk.kind === 'folded_hf') {
                      return (
                        <button
                          key={chunk.key}
                          type="button"
                          className="bi-noise-fold-chip"
                          aria-expanded={false}
                          onClick={() => togglePageNoiseExpanded(pageNum)}
                        >
                          <ChevronRight size={12} />
                          <span>已折叠 {chunk.count} 条页眉/版权信息 · 展开</span>
                        </button>
                      );
                    }
                    if (chunk.kind === 'folded_refs') {
                      return (
                        <button
                          key={chunk.key}
                          type="button"
                          className="bi-noise-fold-card"
                          aria-expanded={false}
                          onClick={() => setReferencesExpanded(true)}
                        >
                          <BookOpen size={13} />
                          <span>
                            已折叠参考文献区（本页 {chunk.count} 条，翻译默认跳过）· 展开查看
                          </span>
                          <ChevronRight size={13} className="bi-noise-fold-caret" />
                        </button>
                      );
                    }

                    const {
                      entry,
                      sentences: chunkSentences,
                      noiseKind,
                      chunkIndex,
                      isFirstChunkForBlock,
                    } = chunk;
                    const blockId = entry.block.id;
                    const isHeading = entry.block.block_type === 'heading';
                    const showHfCollapse =
                      foldNoise &&
                      noiseKind === 'header_footer' &&
                      !shownHfCollapseBar &&
                      hfCount > 0;
                    if (showHfCollapse) {
                      shownHfCollapseBar = true;
                    }
                    const showRefsCollapse =
                      foldNoise &&
                      noiseKind === 'reference' &&
                      !shownRefsCollapseBar &&
                      refCount > 0;
                    if (showRefsCollapse) {
                      shownRefsCollapseBar = true;
                    }

                    const collapseControls = (
                      <>
                        {showHfCollapse && (
                          <button
                            type="button"
                            className="bi-noise-fold-chip is-expanded"
                            aria-expanded={true}
                            onClick={() => togglePageNoiseExpanded(pageNum)}
                          >
                            <ChevronDown size={12} />
                            <span>已展开 {hfCount} 条页眉/版权信息 · 收起</span>
                          </button>
                        )}
                        {showRefsCollapse && (
                          <button
                            type="button"
                            className="bi-noise-fold-card is-expanded"
                            aria-expanded={true}
                            onClick={() => setReferencesExpanded(false)}
                          >
                            <BookOpen size={13} />
                            <span>已展开参考文献区（本页 {refCount} 条）· 收起</span>
                            <ChevronDown size={13} className="bi-noise-fold-caret" />
                          </button>
                        )}
                      </>
                    );

                    if (isProseMode) {
                      const paraKind = classifyProseParagraphKind(entry, chunkSentences);
                      const editingSentence =
                        chunkSentences.find((s) => s.seq_id === editingSeqId) ?? null;
                      const openGlossSentences = chunkSentences.filter((s) =>
                        expandedGlossSeqIds.has(s.seq_id),
                      );
                      const blockHasActiveSentence = chunkSentences.some(
                        (s) => s.seq_id === activeSeqId,
                      );

                      return (
                        <React.Fragment key={`bi-zh-blk-${blockId}-${chunkIndex}`}>
                          {collapseControls}
                          <div
                            ref={
                              isFirstChunkForBlock
                                ? (el) => {
                                    if (el) zhBlockElsRef.current.set(blockId, el);
                                    else zhBlockElsRef.current.delete(blockId);
                                  }
                                : undefined
                            }
                            className={[
                              'bi-zh-block',
                              'is-prose-block',
                              `is-kind-${paraKind}`,
                              isHeading ? 'is-heading' : '',
                              blockHasActiveSentence ? 'has-active-sentence' : '',
                              noiseKind ? 'is-noise-expanded' : '',
                            ]
                              .filter(Boolean)
                              .join(' ')}
                            data-bi-zh-block={blockId}
                          >
                            <p className={`bi-zh-prose-para is-kind-${paraKind}`}>
                              {chunkSentences.map((sentence, idx) => {
                                const hasZh = Boolean(sentence.translated_text?.trim());
                                const isSentenceHovered = hoveredSeqId === sentence.seq_id;
                                const isSentenceActive = activeSeqId === sentence.seq_id;
                                const isSentencePulsing = pulsingSeqId === sentence.seq_id;
                                const isSentenceEditing = editingSeqId === sentence.seq_id;
                                const conf = formatConfidencePercent(sentence.alignment_confidence);
                                const nextSentence = chunkSentences[idx + 1];
                                const trailingSpace =
                                  nextSentence &&
                                  needsSpaceBetweenInlineSentences(
                                    getSentenceDisplayText(sentence),
                                    getSentenceDisplayText(nextSentence),
                                  )
                                    ? ' '
                                    : '';

                                return (
                                  <React.Fragment key={sentence.seq_id}>
                                    <span
                                      ref={(el) => {
                                        if (el) zhSeqElsRef.current.set(sentence.seq_id, el);
                                        else zhSeqElsRef.current.delete(sentence.seq_id);
                                      }}
                                      className={[
                                        'bi-zh-prose-sent',
                                        'pl-longpress-surface',
                                        hasZh ? 'bi-zh-text' : 'bi-prose-untranslated',
                                        sentence.low_confidence ? 'is-low-confidence' : '',
                                        isSentenceHovered ? 'is-cross-hover' : '',
                                        isSentenceActive || isSentenceEditing ? 'is-cross-active' : '',
                                        isSentencePulsing ? 'is-locate-pulse' : '',
                                      ]
                                        .filter(Boolean)
                                        .join(' ')}
                                      data-seq-id={sentence.seq_id}
                                      title={
                                        sentence.low_confidence
                                          ? `${sentence.seq_id} · 自动对齐置信度偏低${conf !== null ? ` (${conf}%)` : ''}，点击操作或双击修订`
                                          : undefined
                                      }
                                      onMouseEnter={() => setHoveredSeqId(sentence.seq_id)}
                                      onMouseLeave={() => setHoveredSeqId(null)}
                                      onPointerDown={(e) =>
                                        longPress.start(e, {
                                          kind: 'block',
                                          pageNum,
                                          blockId,
                                          sentences: [sentence],
                                          fallbackSource: sentence.source_text,
                                        })
                                      }
                                      onClick={(e) =>
                                        handleClickZhSentence(
                                          sentence.seq_id,
                                          blockId,
                                          pageNum,
                                          e.detail,
                                        )
                                      }
                                      onDoubleClick={(e) => {
                                        e.stopPropagation();
                                        startEditSentence(sentence);
                                      }}
                                      onContextMenu={(e) =>
                                        openQuickNoteForBlock(
                                          e,
                                          pageNum,
                                          blockId,
                                          [sentence],
                                          sentence.source_text,
                                        )
                                      }
                                    >
                                      {hasZh
                                        ? renderLinkedText(sentence.translated_text ?? '')
                                        : sentence.source_text}
                                    </span>
                                    {trailingSpace}
                                  </React.Fragment>
                                );
                              })}
                            </p>

                            {editingSentence && (
                              <div className="bi-prose-inline-panel">
                                {renderInlineEditor(editingSentence)}
                              </div>
                            )}

                            {openGlossSentences.map((gs) => (
                              <div
                                key={`bi-prose-gloss-${gs.seq_id}`}
                                className="bi-gloss-wrap bi-prose-gloss-wrap"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <WordGlossBar
                                  sentence={gs}
                                  isLoading={loadingGlossSeqIds.has(gs.seq_id)}
                                  onSaveTokens={onSaveGlossTokens}
                                  onRefreshGloss={onRefreshGloss}
                                  onAddToNotes={onAddToNotes}
                                  onClose={onCloseGloss}
                                />
                              </div>
                            ))}
                          </div>
                        </React.Fragment>
                      );
                    }

                    return (
                      <React.Fragment key={`bi-zh-blk-${blockId}-${chunkIndex}`}>
                        {collapseControls}
                        <div
                          ref={
                            isFirstChunkForBlock
                              ? (el) => {
                                  if (el) zhBlockElsRef.current.set(blockId, el);
                                  else zhBlockElsRef.current.delete(blockId);
                                }
                              : undefined
                          }
                          className={[
                            'bi-zh-block',
                            isHeading ? 'is-heading' : '',
                            noiseKind ? 'is-noise-expanded' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          data-bi-zh-block={blockId}
                        >
                          <div className="bi-zh-block-sentences">
                            {chunkSentences.map((sentence) => {
                              const hasZh = Boolean(sentence.translated_text?.trim());
                              const isEditing = editingSeqId === sentence.seq_id;
                              const isGlossOpen = expandedGlossSeqIds.has(sentence.seq_id);
                              const isSentenceHovered = hoveredSeqId === sentence.seq_id;
                              const isSentenceActive = activeSeqId === sentence.seq_id;
                              const isSentencePulsing = pulsingSeqId === sentence.seq_id;
                              const conf = formatConfidencePercent(sentence.alignment_confidence);

                              if (isEditing) {
                                return (
                                  <React.Fragment key={sentence.seq_id}>
                                    {renderInlineEditor(sentence)}
                                  </React.Fragment>
                                );
                              }

                              return (
                                <div
                                  key={sentence.seq_id}
                                  ref={(el) => {
                                    if (el) zhSeqElsRef.current.set(sentence.seq_id, el);
                                    else zhSeqElsRef.current.delete(sentence.seq_id);
                                  }}
                                  className={[
                                    'bi-zh-sentence-item',
                                    'bi-zh-sentence-card',
                                    'pl-longpress-surface',
                                    sentence.low_confidence ? 'is-low-confidence' : '',
                                    !hasZh ? 'is-untranslated' : '',
                                    isSentenceHovered ? 'is-cross-hover' : '',
                                    isSentenceActive ? 'is-cross-active' : '',
                                    isSentencePulsing ? 'is-locate-pulse' : '',
                                  ]
                                    .filter(Boolean)
                                    .join(' ')}
                                  data-seq-id={sentence.seq_id}
                                  onMouseEnter={() => setHoveredSeqId(sentence.seq_id)}
                                  onMouseLeave={() => setHoveredSeqId(null)}
                                  onPointerDown={(e) => {
                                    if (
                                      e.target instanceof Element &&
                                      e.target.closest('button, .bi-gloss-wrap')
                                    ) {
                                      return;
                                    }
                                    longPress.start(e, {
                                      kind: 'block',
                                      pageNum,
                                      blockId,
                                      sentences: [sentence],
                                      fallbackSource: sentence.source_text,
                                    });
                                  }}
                                  onClick={(e) =>
                                    handleClickZhSentence(
                                      sentence.seq_id,
                                      blockId,
                                      pageNum,
                                      e.detail,
                                    )
                                  }
                                  onContextMenu={(e) =>
                                    openQuickNoteForBlock(
                                      e,
                                      pageNum,
                                      blockId,
                                      [sentence],
                                      sentence.source_text,
                                    )
                                  }
                                >
                                  <div className="bi-zh-sentence-row">
                                    <span className="bi-seq-pill bi-seq-badge">
                                      {sentence.seq_id}
                                    </span>
                                    <div className="bi-zh-sentence-content">
                                      {sentence.low_confidence && (
                                        <button
                                          type="button"
                                          className="low-confidence-badge bi-low-conf"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            startEditSentence(sentence);
                                          }}
                                          title="自动对齐置信度偏低，点击修订"
                                        >
                                          <AlertTriangle size={10} />
                                          待校对{conf !== null ? ` ${conf}%` : ''}
                                        </button>
                                      )}
                                      {hasZh ? (
                                        <span className="bi-zh-text">
                                          {renderLinkedText(sentence.translated_text ?? '')}
                                        </span>
                                      ) : (
                                        <span className="bi-untranslated-placeholder">
                                          [待译] {sentence.source_text}
                                        </span>
                                      )}
                                    </div>
                                    <div
                                      className="bi-sentence-tools"
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      <button
                                        type="button"
                                        className="sentence-icon-btn"
                                        title="模式 3：逐词直注"
                                        onClick={() => void onRequestGloss([sentence.seq_id])}
                                      >
                                        <Languages size={12} />
                                      </button>
                                      <button
                                        type="button"
                                        className="sentence-icon-btn"
                                        title="编辑中文译文"
                                        onClick={() => startEditSentence(sentence)}
                                      >
                                        <Pencil size={12} />
                                      </button>
                                      <button
                                        type="button"
                                        className="sentence-icon-btn"
                                        title="速记到笔记"
                                        onClick={(e) =>
                                          onOpenQuickNote({
                                            x: e.clientX,
                                            y: e.clientY,
                                            pageNum: sentence.page_num,
                                            blockId,
                                            sourceText: sentence.source_text,
                                            translatedText: sentence.translated_text ?? undefined,
                                            seqId: sentence.seq_id,
                                          })
                                        }
                                      >
                                        <BookmarkPlus size={12} />
                                      </button>
                                    </div>
                                  </div>

                                  {isGlossOpen && (
                                    <div
                                      className="bi-gloss-wrap"
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      <WordGlossBar
                                        sentence={sentence}
                                        isLoading={loadingGlossSeqIds.has(sentence.seq_id)}
                                        onSaveTokens={onSaveGlossTokens}
                                        onRefreshGloss={onRefreshGloss}
                                        onAddToNotes={onAddToNotes}
                                        onClose={onCloseGloss}
                                      />
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      </React.Fragment>
                    );
                  })}
                </section>
              );
            })}
          </div>
        </div>
      </div>
    );
  };

  // Pane B2: Mounted Translated PDF Pane (for dual_pdf)
  const renderMountedPdfPane = (): React.ReactNode => (
    <div
      className="bi-pane bi-pane-pdf"
      style={{
        flexGrow: prefs.swapSides ? prefs.splitRatio : 1 - prefs.splitRatio,
      }}
    >
      <div className="bi-pane-header">
        <span className="bi-pane-lang-tag zh">ZH · 已挂载成品中文 PDF</span>
        <span className="bi-pane-meta">P.{currentVisiblePage} / {translatedPdf?.numPages ?? pageNumbers.length}</span>
      </div>
      <div
        ref={transPdfScrollRef}
        className="bi-pane-scroll bi-pdf-scroll"
        onScroll={() => handlePaneScroll('trans_pdf')}
      >
        {translatedPdf && (
          <div className="bi-pdf-pages-stack">
            {pageNumbers.map((pageNum) => (
              <BilingualPdfPage
                key={`bi-trans-${paper.id}-${pageNum}`}
                paperId={paper.id}
                pdfDoc={translatedPdf}
                pageNum={pageNum}
                scale={translatedPdfScale}
                pageSize={pageSizes[String(pageNum)] ?? { width: 612, height: 792 }}
                paneKind="translated"
                registerPageEl={(p, el) => {
                  if (el) transPdfPageElsRef.current.set(p, el);
                  else transPdfPageElsRef.current.delete(p);
                }}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );

  // Sub-mode 2: Row-Locked Hard-Aligned Bilingual Grid (Paragraph or Sentence granularity)
  const renderRowAlignedMode = (): React.ReactNode => {
    const leftPct = `${(prefs.splitRatio * 100).toFixed(2)}%`;
    const rightPct = `${((1 - prefs.splitRatio) * 100).toFixed(2)}%`;
    const gridStyle = {
      '--bi-col-left': leftPct,
      '--bi-col-right': rightPct,
    } as React.CSSProperties;

    const enHeader = <span className="bi-pane-lang-tag en">EN · 英文原文</span>;
    const zhHeader = (
      <div className="bi-row-header-zh">
        <span className="bi-pane-lang-tag zh">ZH · 中文译文</span>
        <div className="bi-pane-header-right">
          {renderNoiseToggleBtn()}
          {renderTranslatePageAction(currentVisiblePage, currentPageMissingCount)}
        </div>
      </div>
    );

    return (
      <div ref={stageRef} className="bi-row-root" style={gridStyle}>
        <div className="bi-row-sticky-header-bar">
          <div className="bi-row-sticky-header">
            <div className="bi-row-header-cell">{prefs.swapSides ? zhHeader : enHeader}</div>
            <div
              className="bi-row-header-resizer"
              role="separator"
              aria-orientation="vertical"
              aria-label="拖动调整左右栏比例"
              title="左右拖动调整比例，双击复位 50:50"
              onPointerDown={handleStartResize}
              onDoubleClick={() => updatePrefs({ splitRatio: 0.5 })}
            />
            <div className="bi-row-header-cell">{prefs.swapSides ? enHeader : zhHeader}</div>
          </div>
        </div>

        <div
          ref={rowScrollRef}
          className="bi-row-scroll"
          onScroll={handleRowScroll}
          onClick={handleClearOnBlankClick}
        >
          <div className="bi-row-sheet">
            {pagesData.map(({ pageNum, entries }) => {
              const pStats = pageSentenceStats.get(pageNum) ?? { total: 0, translated: 0 };
              const pMissing = Math.max(0, pStats.total - pStats.translated);
              const isHeaderFolded = foldNoise && !expandedNoisePages.has(pageNum);
              const isRefsFolded = foldNoise && !referencesExpanded;
              const { chunks, hfCount, refCount } = buildPageDisplayPlan(
                entries,
                pageNum,
                foldNoise,
                isHeaderFolded,
                isRefsFolded,
                headerFooterSeqIds,
                referenceSeqIds,
              );
              let shownHfCollapseBar = false;
              let shownRefsCollapseBar = false;

              return (
                <section
                  key={`bi-row-page-${pageNum}`}
                  ref={(el) => {
                    if (el) rowPageElsRef.current.set(pageNum, el as HTMLDivElement);
                    else rowPageElsRef.current.delete(pageNum);
                  }}
                  className="bi-row-page-section"
                  data-bi-row-page={pageNum}
                >
                  <div className="bi-page-divider bi-row-fullspan">
                    <span className="bi-page-divider-label">PAGE {pageNum}</span>
                    <span className="bi-page-divider-stats">
                      {renderPageStatsLabel(pStats, hfCount, refCount)}
                    </span>
                    {renderTranslatePageAction(pageNum, pMissing)}
                  </div>

                  {chunks.map((chunk) => {
                    if (chunk.kind === 'media') {
                      return renderFigureOrEquationCard(chunk.entry, pageNum, true);
                    }
                    if (chunk.kind === 'heading_plain') {
                      const hBlock = chunk.entry.block;
                      return (
                        <h3
                          key={`bi-row-hdg-${hBlock.id}`}
                          ref={(el) => {
                            if (el) rowBlockElsRef.current.set(hBlock.id, el);
                            else rowBlockElsRef.current.delete(hBlock.id);
                          }}
                          className="bi-zh-standalone-heading bi-row-standalone-heading bi-row-fullspan"
                          data-bi-row-block={hBlock.id}
                        >
                          {hBlock.source_text.trim()}
                        </h3>
                      );
                    }
                    if (chunk.kind === 'folded_hf') {
                      return (
                        <button
                          key={chunk.key}
                          type="button"
                          className="bi-noise-fold-chip bi-row-fullspan"
                          aria-expanded={false}
                          onClick={() => togglePageNoiseExpanded(pageNum)}
                        >
                          <ChevronRight size={12} />
                          <span>已折叠 {chunk.count} 条页眉/版权信息 · 展开</span>
                        </button>
                      );
                    }
                    if (chunk.kind === 'folded_refs') {
                      return (
                        <button
                          key={chunk.key}
                          type="button"
                          className="bi-noise-fold-card bi-row-fullspan"
                          aria-expanded={false}
                          onClick={() => setReferencesExpanded(true)}
                        >
                          <BookOpen size={13} />
                          <span>
                            已折叠参考文献区（本页 {chunk.count} 条，翻译默认跳过）· 展开查看
                          </span>
                          <ChevronRight size={13} className="bi-noise-fold-caret" />
                        </button>
                      );
                    }

                    const {
                      entry,
                      sentences: chunkSentences,
                      noiseKind,
                      chunkIndex,
                      isFirstChunkForBlock,
                    } = chunk;
                    const blockId = entry.block.id;
                    const isHeading = entry.block.block_type === 'heading';
                    const isPulsing = pulsingBlockId === blockId;
                    const showHfCollapse =
                      foldNoise &&
                      noiseKind === 'header_footer' &&
                      !shownHfCollapseBar &&
                      hfCount > 0;
                    if (showHfCollapse) {
                      shownHfCollapseBar = true;
                    }
                    const showRefsCollapse =
                      foldNoise &&
                      noiseKind === 'reference' &&
                      !shownRefsCollapseBar &&
                      refCount > 0;
                    if (showRefsCollapse) {
                      shownRefsCollapseBar = true;
                    }

                    const collapseBars = (
                      <>
                        {showHfCollapse && (
                          <button
                            type="button"
                            className="bi-noise-fold-chip is-expanded bi-row-fullspan"
                            aria-expanded={true}
                            onClick={() => togglePageNoiseExpanded(pageNum)}
                          >
                            <ChevronDown size={12} />
                            <span>已展开 {hfCount} 条页眉/版权信息 · 收起</span>
                          </button>
                        )}
                        {showRefsCollapse && (
                          <button
                            type="button"
                            className="bi-noise-fold-card is-expanded bi-row-fullspan"
                            aria-expanded={true}
                            onClick={() => setReferencesExpanded(false)}
                          >
                            <BookOpen size={13} />
                            <span>已展开参考文献区（本页 {refCount} 条）· 收起</span>
                            <ChevronDown size={13} className="bi-noise-fold-caret" />
                          </button>
                        )}
                      </>
                    );

                    if (prefs.granularity === 'sentence') {
                      return (
                        <React.Fragment key={`bi-sent-grp-${blockId}-${chunkIndex}`}>
                          {collapseBars}
                          <div
                            ref={
                              isFirstChunkForBlock
                                ? (el) => {
                                    if (el) rowBlockElsRef.current.set(blockId, el);
                                    else rowBlockElsRef.current.delete(blockId);
                                  }
                                : undefined
                            }
                            className={[
                              'bi-sentence-group',
                              noiseKind ? 'is-noise-expanded' : '',
                            ]
                              .filter(Boolean)
                              .join(' ')}
                          >
                            {chunkSentences.map((sentence) => {
                            const hasZh = Boolean(sentence.translated_text?.trim());
                            const isEditing = editingSeqId === sentence.seq_id;
                            const isGlossOpen = expandedGlossSeqIds.has(sentence.seq_id);
                            const isRowHover = hoveredSeqId === sentence.seq_id;
                            const isRowActive = activeSeqId === sentence.seq_id;
                            const isRowPulsing = pulsingSeqId === sentence.seq_id || isPulsing;
                            const conf = formatConfidencePercent(sentence.alignment_confidence);

                            const enCell = (
                              <div className={`bi-row-cell bi-cell-en ${isHeading ? 'is-heading' : ''}`}>
                                <span className="bi-seq-pill bi-seq-badge">{sentence.seq_id}</span>
                                <span className="bi-en-text">{renderLinkedText(sentence.source_text)}</span>
                              </div>
                            );

                            const zhCell = (
                              <div className={`bi-row-cell bi-cell-zh ${isHeading ? 'is-heading' : ''}`}>
                                {isEditing ? (
                                  renderInlineEditor(sentence)
                                ) : (
                                  <>
                                    <div className="bi-cell-zh-body">
                                      {sentence.low_confidence && (
                                        <button
                                          type="button"
                                          className="low-confidence-badge bi-low-conf"
                                          onClick={() => startEditSentence(sentence)}
                                        >
                                          <AlertTriangle size={10} />
                                          待校对{conf !== null ? ` ${conf}%` : ''}
                                        </button>
                                      )}
                                      {hasZh ? (
                                        <span className="bi-zh-text bi-row-zh-text">
                                          {renderLinkedText(sentence.translated_text ?? '')}
                                        </span>
                                      ) : (
                                        <span className="bi-untranslated-placeholder">
                                          尚未翻译 · 点击上方「翻译本页」或右侧铅笔录入
                                        </span>
                                      )}
                                    </div>
                                    <div className="bi-sentence-tools">
                                      <button
                                        type="button"
                                        className="sentence-icon-btn"
                                        title="模式 3：逐词直注"
                                        onClick={() => void onRequestGloss([sentence.seq_id])}
                                      >
                                        <Languages size={12} />
                                      </button>
                                      <button
                                        type="button"
                                        className="sentence-icon-btn"
                                        title="编辑中文译文"
                                        onClick={() => startEditSentence(sentence)}
                                      >
                                        <Pencil size={12} />
                                      </button>
                                      <button
                                        type="button"
                                        className="sentence-icon-btn"
                                        title="速记到笔记"
                                        onClick={(e) =>
                                          onOpenQuickNote({
                                            x: e.clientX,
                                            y: e.clientY,
                                            pageNum: sentence.page_num,
                                            blockId,
                                            sourceText: sentence.source_text,
                                            translatedText: sentence.translated_text ?? undefined,
                                            seqId: sentence.seq_id,
                                          })
                                        }
                                      >
                                        <BookmarkPlus size={12} />
                                      </button>
                                    </div>
                                  </>
                                )}
                              </div>
                            );

                            return (
                              <div
                                key={`bi-srow-${sentence.seq_id}`}
                                ref={(el) => {
                                  if (el) rowSeqElsRef.current.set(sentence.seq_id, el);
                                  else rowSeqElsRef.current.delete(sentence.seq_id);
                                }}
                                className={[
                                  'bi-aligned-row',
                                  'bi-sentence-row',
                                  'pl-longpress-surface',
                                  isRowHover ? 'is-row-hover' : '',
                                  isRowActive ? 'is-row-active is-cross-active' : '',
                                  isRowPulsing ? 'is-locate-pulse' : '',
                                ]
                                  .filter(Boolean)
                                  .join(' ')}
                                data-seq-id={sentence.seq_id}
                                onMouseEnter={() => setHoveredSeqId(sentence.seq_id)}
                                onMouseLeave={() => setHoveredSeqId(null)}
                                onPointerDown={(e) => {
                                  if (
                                    e.target instanceof Element &&
                                    e.target.closest('button, .bi-gloss-wrap')
                                  ) {
                                    return;
                                  }
                                  longPress.start(e, {
                                    kind: 'block',
                                    pageNum,
                                    blockId,
                                    sentences: [sentence],
                                    fallbackSource: sentence.source_text,
                                  });
                                }}
                                onClick={(e) => {
                                  if (!isEditing) {
                                    if (window.getSelection()?.toString().trim()) {
                                      return;
                                    }
                                    if (e.detail === 1 && activeSeqId === sentence.seq_id) {
                                      clearActiveHighlight();
                                      return;
                                    }
                                    setActiveSeqId(sentence.seq_id);
                                    setActiveBlockId(blockId);
                                    reportVisiblePage(pageNum);
                                  }
                                }}
                                onContextMenu={(e) =>
                                  openQuickNoteForBlock(
                                    e,
                                    pageNum,
                                    blockId,
                                    [sentence],
                                    sentence.source_text,
                                  )
                                }
                              >
                                <div className="bi-aligned-grid">
                                  {prefs.swapSides ? zhCell : enCell}
                                  <div className="bi-grid-col-divider" aria-hidden="true" />
                                  {prefs.swapSides ? enCell : zhCell}
                                </div>
                                {isGlossOpen && (
                                  <div className="bi-gloss-wrap bi-gloss-row-span">
                                    <WordGlossBar
                                      sentence={sentence}
                                      isLoading={loadingGlossSeqIds.has(sentence.seq_id)}
                                      onSaveTokens={onSaveGlossTokens}
                                      onRefreshGloss={onRefreshGloss}
                                      onAddToNotes={onAddToNotes}
                                      onClose={onCloseGloss}
                                    />
                                  </div>
                                )}
                              </div>
                            );
                          })}
                          </div>
                        </React.Fragment>
                      );
                    }

                    // Paragraph-locked horizontal alignment (with per-sentence cross-hover!)
                    const openGlossSentences = chunkSentences.filter((s) =>
                      expandedGlossSeqIds.has(s.seq_id),
                    );
                    const editingSentence = chunkSentences.find(
                      (s) => s.seq_id === editingSeqId,
                    );

                    const enParaCell = (
                      <div className={`bi-row-cell bi-cell-en ${isHeading ? 'is-heading' : ''}`}>
                        <p className="bi-para-flow">
                          {chunkSentences.map((s) => (
                            <span
                              key={`en-${s.seq_id}`}
                              ref={(el) => {
                                if (el) rowSeqElsRef.current.set(s.seq_id, el);
                                else rowSeqElsRef.current.delete(s.seq_id);
                              }}
                              className={[
                                'bi-para-span',
                                'bi-en-text',
                                hoveredSeqId === s.seq_id ? 'is-seq-hover' : '',
                                activeSeqId === s.seq_id ? 'is-seq-active is-cross-active' : '',
                                pulsingSeqId === s.seq_id ? 'is-locate-pulse' : '',
                              ]
                                .filter(Boolean)
                                .join(' ')}
                              data-seq-id={s.seq_id}
                              onMouseEnter={() => setHoveredSeqId(s.seq_id)}
                              onMouseLeave={() => setHoveredSeqId(null)}
                              onClick={() => {
                                setActiveSeqId(s.seq_id);
                                setActiveBlockId(blockId);
                                void onRequestGloss([s.seq_id]);
                              }}
                            >
                              {renderLinkedText(s.source_text)}{' '}
                            </span>
                          ))}
                        </p>
                      </div>
                    );

                    const zhParaCell = (
                      <div className={`bi-row-cell bi-cell-zh ${isHeading ? 'is-heading' : ''}`}>
                        {editingSentence ? (
                          renderInlineEditor(editingSentence)
                        ) : (
                          <div className="bi-para-zh-wrap">
                            <p className="bi-para-flow">
                              {chunkSentences.map((s, idx) => {
                                const hasZh = Boolean(s.translated_text?.trim());
                                const nextSentence = chunkSentences[idx + 1];
                                const trailingSpace =
                                  nextSentence &&
                                  needsSpaceBetweenInlineSentences(
                                    getSentenceDisplayText(s),
                                    getSentenceDisplayText(nextSentence),
                                  )
                                    ? ' '
                                    : '';
                                return (
                                  <React.Fragment key={`zh-${s.seq_id}`}>
                                    <span
                                      className={[
                                        'bi-para-span',
                                        hasZh ? 'bi-zh-text bi-row-zh-text' : 'bi-untranslated-inline',
                                        hoveredSeqId === s.seq_id ? 'is-seq-hover' : '',
                                        activeSeqId === s.seq_id ? 'is-seq-active is-cross-active' : '',
                                        pulsingSeqId === s.seq_id ? 'is-locate-pulse' : '',
                                      ]
                                        .filter(Boolean)
                                        .join(' ')}
                                      onMouseEnter={() => setHoveredSeqId(s.seq_id)}
                                      onMouseLeave={() => setHoveredSeqId(null)}
                                      onClick={(e) => {
                                        if (window.getSelection()?.toString().trim()) {
                                          return;
                                        }
                                        if (e.detail >= 2) {
                                          return;
                                        }
                                        if (activeSeqId === s.seq_id) {
                                          clearActiveHighlight();
                                          return;
                                        }
                                        setActiveSeqId(s.seq_id);
                                        setActiveBlockId(blockId);
                                      }}
                                      onDoubleClick={() => startEditSentence(s)}
                                    >
                                      {hasZh
                                        ? renderLinkedText(s.translated_text ?? '')
                                        : `[${s.seq_id} 待译]`}
                                    </span>
                                    {trailingSpace}
                                  </React.Fragment>
                                );
                              })}
                            </p>
                            <div className="bi-para-actions">
                              <button
                                type="button"
                                className="sentence-icon-btn"
                                title="逐词直注（本段首句）"
                                onClick={() => {
                                  const first = chunkSentences[0];
                                  if (first) void onRequestGloss([first.seq_id]);
                                }}
                              >
                                <Languages size={12} />
                              </button>
                              <button
                                type="button"
                                className="sentence-icon-btn"
                                title="修订译文（双击任意句也可编辑）"
                                onClick={() => {
                                  const target =
                                    chunkSentences.find((s) => s.seq_id === hoveredSeqId) ??
                                    chunkSentences[0];
                                  if (target) startEditSentence(target);
                                }}
                              >
                                <Pencil size={12} />
                              </button>
                              <button
                                type="button"
                                className="sentence-icon-btn"
                                title="本段速记到笔记"
                                onClick={(e) =>
                                  openQuickNoteForBlock(
                                    e,
                                    pageNum,
                                    blockId,
                                    chunkSentences,
                                    entry.block.source_text,
                                  )
                                }
                              >
                                <BookmarkPlus size={12} />
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );

                    return (
                      <React.Fragment key={`bi-prow-${blockId}-${chunkIndex}`}>
                        {collapseBars}
                        <div
                          ref={
                            isFirstChunkForBlock
                              ? (el) => {
                                  if (el) rowBlockElsRef.current.set(blockId, el);
                                  else rowBlockElsRef.current.delete(blockId);
                                }
                              : undefined
                          }
                          className={[
                            'bi-aligned-row',
                            'bi-para-row',
                            'pl-longpress-surface',
                            isPulsing ? 'is-locate-pulse' : '',
                            noiseKind ? 'is-noise-expanded' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          data-bi-row-block={blockId}
                          onPointerDown={(e) => {
                            if (
                              e.target instanceof Element &&
                              e.target.closest('button, .bi-gloss-wrap')
                            ) {
                              return;
                            }
                            longPress.start(e, {
                              kind: 'block',
                              pageNum,
                              blockId,
                              sentences: chunkSentences,
                              fallbackSource: entry.block.source_text,
                            });
                          }}
                          onContextMenu={(e) =>
                            openQuickNoteForBlock(
                              e,
                              pageNum,
                              blockId,
                              chunkSentences,
                              entry.block.source_text,
                            )
                          }
                        >
                          <div className="bi-aligned-grid">
                            {prefs.swapSides ? zhParaCell : enParaCell}
                            <div className="bi-grid-col-divider" aria-hidden="true" />
                            {prefs.swapSides ? enParaCell : zhParaCell}
                          </div>

                          {openGlossSentences.map((gs) => (
                            <div key={`bi-pgloss-${gs.seq_id}`} className="bi-gloss-wrap bi-gloss-row-span">
                              <WordGlossBar
                                sentence={gs}
                                isLoading={loadingGlossSeqIds.has(gs.seq_id)}
                                onSaveTokens={onSaveGlossTokens}
                                onRefreshGloss={onRefreshGloss}
                                onAddToNotes={onAddToNotes}
                                onClose={onCloseGloss}
                              />
                            </div>
                          ))}
                        </div>
                      </React.Fragment>
                    );
                  })}
                </section>
              );
            })}
          </div>
        </div>
      </div>
    );
  };

  const zoomPercent = Math.round(computedScale * 100);
  const cropBoostPercent = docCrop.isCropped ? Math.round((1 / docCrop.widthRatio - 1) * 100) : 0;
  const cropButtonTitle = effectiveCropMargins
    ? docCrop.isCropped
      ? `智能裁切 PDF 左右白边放大正文（已开启，正文约放大 +${cropBoostPercent}%，快捷键 C）`
      : '智能裁切 PDF 左右白边放大正文（当前论文左右边距已较窄，保持原幅，快捷键 C）'
    : '智能裁切 PDF 左右白边放大正文（快捷键 C）';

  return (
    <div
      className="bi-view-root bilingual-view"
      style={{ '--bi-zh-font-size': `${zhFontSize}px` } as React.CSSProperties}
    >
      {/* Bilingual Sub-Toolbar */}
      <div className="pdf-subbar bi-subbar" data-no-canvas-pointer="true">
        <div className="pdf-subbar-left">
          <div className="bi-mode-pills bi-layout-switch" role="tablist" aria-label="双语对照布局">
            <button
              type="button"
              role="tab"
              aria-selected={effectiveLayout === 'pdf_split'}
              className={`bi-mode-pill ${effectiveLayout === 'pdf_split' ? 'active' : ''}`}
              onClick={() => updatePrefs({ layout: 'pdf_split' })}
              title="原版 PDF（保图保公式）与中文译文左右对照，锚点同步滚动 + 双向点击高亮"
            >
              <Columns2 size={12} />
              原版 PDF ⇄ 译文
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={effectiveLayout === 'row_aligned'}
              className={`bi-mode-pill ${effectiveLayout === 'row_aligned' ? 'active' : ''}`}
              onClick={() => updatePrefs({ layout: 'row_aligned' })}
              title="左右严格同一水平行硬对齐，绝不漂移"
            >
              <Rows3 size={12} />
              逐段·逐句硬对齐
            </button>
            {hasMountedPdf && (
              <button
                type="button"
                role="tab"
                aria-selected={effectiveLayout === 'dual_pdf'}
                className={`bi-mode-pill ${effectiveLayout === 'dual_pdf' ? 'active' : ''}`}
                onClick={() => updatePrefs({ layout: 'dual_pdf' })}
                title="原版英文 PDF 与已挂载的成品中文 PDF（如 pdf2zh/BabelDOC）左右同页并排"
              >
                <FileText size={12} />
                双 PDF 并排
              </button>
            )}
          </div>

          {effectiveLayout === 'row_aligned' && (
            <>
              <span className="bi-subbar-sep" aria-hidden="true" />
              <div className="bi-granularity-group" role="group" aria-label="硬对齐粒度">
                <button
                  type="button"
                  className={`mini-action-btn ${prefs.granularity === 'paragraph' ? 'accent active' : ''}`}
                  onClick={() => updatePrefs({ granularity: 'paragraph' as BilingualGranularity })}
                >
                  按段
                </button>
                <button
                  type="button"
                  className={`mini-action-btn ${prefs.granularity === 'sentence' ? 'accent active' : ''}`}
                  onClick={() => updatePrefs({ granularity: 'sentence' as BilingualGranularity })}
                >
                  按句
                </button>
              </div>
            </>
          )}

          <span className="bi-subbar-sep" aria-hidden="true" />

          <button
            type="button"
            className="mini-action-btn bi-swap-btn"
            onClick={() => updatePrefs({ swapSides: !prefs.swapSides })}
            title="一键互换左右语言栏位置"
          >
            <ArrowLeftRight size={12} />
            {prefs.swapSides ? '中左 · 英右' : '英左 · 中右'}
          </button>

          {effectiveLayout !== 'row_aligned' && (
            <button
              type="button"
              className={`mini-action-btn bi-sync-btn ${prefs.syncScroll ? 'accent active' : ''}`}
              aria-pressed={prefs.syncScroll}
              onClick={() => updatePrefs({ syncScroll: !prefs.syncScroll })}
              title="按段落锚点同步左右滚动（关闭后可自由独立翻阅）"
            >
              {prefs.syncScroll ? <Link2 size={12} /> : <Link2Off size={12} />}
              {prefs.syncScroll ? '同步滚动：开' : '同步滚动：关'}
            </button>
          )}

          {effectiveLayout !== 'row_aligned' && onCreateHighlight && (
            <>
              <span className="bi-subbar-sep" aria-hidden="true" />
              <button
                type="button"
                className={`mini-action-btn bi-hl-toggle-btn ${highlightDrawMode ? 'accent active is-active' : ''}`}
                aria-pressed={highlightDrawMode}
                onClick={() => {
                  setHighlightDrawMode((prev) => {
                    const next = !prev;
                    if (next) {
                      onInkToolChange?.('off');
                    }
                    return next;
                  });
                }}
                title="在原版 PDF 上拖框添加荧光高亮"
              >
                <Highlighter size={12} />
                高亮
              </button>
              {highlightDrawMode && (
                <div
                  className="bi-hl-color-picker"
                  role="radiogroup"
                  aria-label="选择荧光高亮颜色"
                >
                  {HIGHLIGHT_COLOR_ORDER.map((c) => {
                    const meta = HIGHLIGHT_COLORS[c];
                    const isSelected = highlightColor === c;
                    return (
                      <button
                        key={c}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        className={`bi-hl-color-dot bi-hl-dot-${c} ${isSelected ? 'is-active active' : ''}`}
                        style={{ backgroundColor: meta.hex }}
                        onClick={() => setHighlightColor(c)}
                        title={`${meta.label}高亮`}
                        aria-label={`选择${meta.label}荧光高亮`}
                      />
                    );
                  })}
                </div>
              )}
            </>
          )}

          <span className="bi-subbar-sep" aria-hidden="true" />

          {isStreamingThisPaper && streamingTranslate ? (
            <div
              className="bi-stream-status"
              role="status"
              aria-live="polite"
              title={
                streamingTranslate.skippedNoise > 0
                  ? `实时流式翻译中 · 已自动跳过 ${streamingTranslate.skippedNoise} 条页眉/页脚/参考文献噪音`
                  : '实时流式翻译中 · 已完成的页面会自动保存'
              }
            >
              <Loader2 size={12} className="spin bi-stream-spinner" />
              <span className="bi-stream-label">
                {streamingTranslate.total > 0
                  ? `P.${streamingTranslate.currentPage ?? currentVisiblePage} · ${streamingTranslate.completed}/${streamingTranslate.total} 句`
                  : `P.${streamingTranslate.currentPage ?? currentVisiblePage} · 翻译中...`}
              </span>
              {onStopStreamingTranslate && (
                <button
                  type="button"
                  className="bi-stream-stop-btn"
                  onClick={onStopStreamingTranslate}
                  title="暂停翻译（已完成的译文会自动保存）"
                >
                  <Square size={9} />
                  暂停
                </button>
              )}
            </div>
          ) : (
            <>
              {currentPageMissingCount > 0 ? (
                <button
                  type="button"
                  className="mini-action-btn ai-digest-btn"
                  disabled={isTranslationBusy}
                  onClick={() => {
                    if (hasApiAvailable) {
                      void onTranslatePages([currentVisiblePage]);
                    } else {
                      onOpenTranslationModal();
                    }
                  }}
                  title={
                    hasApiAvailable
                      ? `使用已配置大模型即时翻译第 ${currentVisiblePage} 页（仅 ${currentPageMissingCount} 句）`
                      : '前往翻译面板配置 API 或外部 AI 接力'
                  }
                >
                  {isTranslationBusy ? <Loader2 size={12} className="spin" /> : <Wand2 size={12} />}
                  {isTranslationBusy
                    ? `正在翻译 P.${currentVisiblePage}...`
                    : `翻译本页 (P.${currentVisiblePage})`}
                </button>
              ) : (
                <span
                  className="bi-page-status-chip is-ready"
                  title={`第 ${currentVisiblePage} 页译文已就绪`}
                >
                  <span className="bi-status-dot" aria-hidden="true" />
                  P.{currentVisiblePage} 译文已就绪
                </span>
              )}

              {paperMissingCount > 0 && hasApiAvailable && (
                <button
                  type="button"
                  className="mini-action-btn"
                  disabled={isTranslationBusy}
                  onClick={() => void onTranslatePages(null)}
                  title={`翻译全篇剩余 ${paperMissingCount} 句`}
                >
                  翻译全文 ({paperMissingCount}句)
                </button>
              )}
            </>
          )}
        </div>

        <div className="pdf-subbar-right">
          <span className="pdf-page-counter">
            已译 {paperTranslatedForDisplay}/{paperTotalForDisplay} 句
          </span>
          {effectiveLayout !== 'dual_pdf' && (
            <>
              <span className="bi-subbar-sep" aria-hidden="true" />
              <div
                className="bi-font-group"
                role="group"
                aria-label="调节中文译文字号"
                title="调节中文译文字号"
              >
                <button
                  type="button"
                  className="bi-font-btn"
                  disabled={zhFontSize <= MIN_ZH_FONT_SIZE}
                  onClick={() => updatePrefs({ zhFontSize: clampZhFontSize(zhFontSize - 1) })}
                  title="缩小中文译文字号"
                  aria-label="缩小中文译文字号"
                >
                  A-
                </button>
                <span
                  className="bi-font-size-val"
                  aria-live="polite"
                  title={`当前中文译文字号 ${zhFontSize}px`}
                >
                  {zhFontSize}
                </span>
                <button
                  type="button"
                  className="bi-font-btn"
                  disabled={zhFontSize >= MAX_ZH_FONT_SIZE}
                  onClick={() => updatePrefs({ zhFontSize: clampZhFontSize(zhFontSize + 1) })}
                  title="增大中文译文字号"
                  aria-label="增大中文译文字号"
                >
                  A+
                </button>
              </div>
            </>
          )}
          {effectiveLayout !== 'row_aligned' && (
            <>
              <span className="bi-subbar-sep" aria-hidden="true" />
              <div className="pdf-zoom-group">
                <button
                  type="button"
                  className="mini-action-btn"
                  onClick={() => adjustZoom(-0.12)}
                  disabled={zoomPercent <= 50}
                  title="缩小 PDF"
                  aria-label="缩小 PDF"
                >
                  <ZoomOut size={13} />
                </button>
                <span className="pdf-zoom-value">{zoomPercent}%</span>
                <button
                  type="button"
                  className="mini-action-btn"
                  onClick={() => adjustZoom(0.12)}
                  disabled={zoomPercent >= 280}
                  title="放大 PDF"
                  aria-label="放大 PDF"
                >
                  <ZoomIn size={13} />
                </button>
                <button
                  type="button"
                  className={`mini-action-btn ${fitWidth ? 'accent active' : ''}`}
                  onClick={() => setFitWidth(true)}
                  title="自适应分屏宽度"
                >
                  <Scan size={12} />
                  适应
                </button>
                <button
                  type="button"
                  className={`mini-action-btn bi-crop-btn ${effectiveCropMargins ? 'accent active' : ''}`}
                  aria-pressed={effectiveCropMargins}
                  data-crop-active={isCropActive ? 'true' : 'false'}
                  onClick={handleToggleCropMargins}
                  title={cropButtonTitle}
                >
                  <Crop size={12} />
                  去白边
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Main Bilingual Canvas */}
      {effectiveLayout === 'row_aligned' ? (
        renderRowAlignedMode()
      ) : (
        <div ref={stageRef} className="bi-split-stage">
          {prefs.swapSides
            ? effectiveLayout === 'dual_pdf'
              ? renderMountedPdfPane()
              : renderChineseStreamPane()
            : renderOriginalPdfPane()}

          <div
            className="bi-split-resizer bi-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="拖动调整左右分屏宽度"
            title="拖动调整左右分屏宽度，双击恢复 50:50"
            onPointerDown={handleStartResize}
            onDoubleClick={() => updatePrefs({ splitRatio: 0.5 })}
          />

          {prefs.swapSides
            ? renderOriginalPdfPane()
            : effectiveLayout === 'dual_pdf'
              ? renderMountedPdfPane()
              : renderChineseStreamPane()}
        </div>
      )}

      {activeSelectedHighlight && (
        <HighlightPopover
          highlight={activeSelectedHighlight.item}
          anchorRect={activeSelectedHighlight.anchorRect}
          onUpdate={onUpdateHighlight}
          onDelete={handleDeleteSelectedHighlight}
          onAppendToNote={onAppendHighlightToNote}
          onClose={() => setSelectedHighlight(null)}
        />
      )}

      {/* Enhanced Bottom Frosted Action Dock (works across PDF pane, Chinese pane & aligned grid) */}
      {(() => {
        if (effectiveLayout === 'dual_pdf' || editingSeqId !== null || isInkActive || highlightDrawMode) {
          return null;
        }
        const dockSentence =
          (activeSeqId ? sentenceBySeqId.get(activeSeqId) ?? null : null) ??
          (activeBlockId
            ? sentenceBySeqId.get(firstSeqIdByBlockId.get(activeBlockId) ?? '') ?? null
            : null);
        const dockBlock =
          (activeBlockId ? blocks.find((b) => b.id === activeBlockId) ?? null : null) ??
          (dockSentence ? blocks.find((b) => b.id === dockSentence.block_id) ?? null : null);
        if (!dockSentence && !dockBlock) {
          return null;
        }
        const dockPageNum = dockSentence?.page_num ?? dockBlock?.page_num ?? currentVisiblePage;
        const dockBlockId = dockSentence?.block_id ?? dockBlock?.id;
        const dockSourceText = dockSentence?.source_text ?? dockBlock?.source_text ?? '';
        const dockTranslatedText = dockSentence?.translated_text ?? undefined;
        const dockConf = dockSentence
          ? formatConfidencePercent(dockSentence.alignment_confidence)
          : null;
        const isDockGlossOpen = dockSentence
          ? expandedGlossSeqIds.has(dockSentence.seq_id)
          : false;
        const matchedEq =
          references?.equations.find(
            (eq) =>
              (dockBlockId && eq.block_id === dockBlockId) ||
              (eq.page_num === dockPageNum &&
                eq.bbox &&
                dockBlock &&
                (() => {
                  const sz = pageSizes[String(dockPageNum)];
                  if (!sz || sz.width <= 0 || sz.height <= 0) return false;
                  const bBox: [number, number, number, number] = [
                    dockBlock.bbox[0] / sz.width,
                    dockBlock.bbox[1] / sz.height,
                    dockBlock.bbox[2] / sz.width,
                    dockBlock.bbox[3] / sz.height,
                  ];
                  return computeBoxOverlapArea(bBox, eq.bbox) > 0;
                })()),
          ) ?? null;

        return (
          <div
            className="bi-prose-action-dock"
            role="toolbar"
            aria-label={`当前选中${dockSentence ? `句 ${dockSentence.seq_id}` : `段 P.${dockPageNum}`} 操作栏`}
            style={{
              bottom: inkToolbarCollapsed ? 16 : 68,
              zIndex: 128,
            }}
            data-no-longpress="true"
            onClick={(e) => e.stopPropagation()}
          >
            <span className="bi-dock-seq" title="当前定位（支持 J / K 切换上下句，Esc 收起）">
              {dockSentence ? dockSentence.seq_id : `P.${dockPageNum}`}
            </span>
            {dockSentence?.low_confidence && (
              <button
                type="button"
                className="low-confidence-badge bi-dock-low-conf"
                onClick={() => startEditSentence(dockSentence)}
                title="自动对齐置信度偏低，点击修订"
              >
                <AlertTriangle size={10} />
                待校对{dockConf !== null ? ` ${dockConf}%` : ''}
              </button>
            )}
            <span className="bi-dock-sep" aria-hidden="true" />
            {dockSentence && (
              <button
                type="button"
                className={`bi-dock-btn ${isDockGlossOpen ? 'is-active' : ''}`}
                onClick={() => {
                  if (effectiveLayout === 'pdf_split' && scratchpadOpen) {
                    onSetScratchpadOpen?.(false);
                  }
                  if (isDockGlossOpen) {
                    onCloseGloss(dockSentence.seq_id);
                  } else {
                    void onRequestGloss([dockSentence.seq_id]);
                  }
                }}
                title="模式 3：展开或收起本句逐词直注"
              >
                <Languages size={13} />
                <span>词注</span>
              </button>
            )}
            {dockSentence && (
              <button
                type="button"
                className="bi-dock-btn"
                onClick={() => {
                  if (effectiveLayout === 'pdf_split' && scratchpadOpen) {
                    onSetScratchpadOpen?.(false);
                  }
                  startEditSentence(dockSentence);
                }}
                title="修订本句中文译文"
              >
                <Pencil size={13} />
                <span>编辑</span>
              </button>
            )}
            <button
              type="button"
              className="bi-dock-btn"
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                onOpenQuickNote({
                  x: rect.left,
                  y: Math.max(72, rect.top - 12),
                  pageNum: dockPageNum,
                  blockId: dockBlockId,
                  sourceText: dockSourceText,
                  translatedText: dockTranslatedText,
                  seqId: dockSentence?.seq_id,
                  equation: matchedEq ?? undefined,
                });
              }}
              title="速记到笔记（iPad 也可长按任意句/段呼出）"
            >
              <BookmarkPlus size={13} />
              <span>速记</span>
            </button>
            <button
              type="button"
              className="bi-dock-btn"
              onClick={() => {
                if (matchedEq) {
                  onAskEquation(matchedEq);
                  return;
                }
                if (onAskSentence) {
                  onAskSentence({
                    x: 0,
                    y: 0,
                    pageNum: dockPageNum,
                    blockId: dockBlockId,
                    sourceText: dockSourceText,
                    translatedText: dockTranslatedText,
                    seqId: dockSentence?.seq_id,
                  });
                }
              }}
              title={matchedEq ? `向 AI 提问 ${matchedEq.display_label}` : '向 AI 提问本句公式、符号与推导'}
            >
              <MessageCircleQuestion size={13} />
              <span>问公式</span>
            </button>
            <span className="bi-dock-sep" aria-hidden="true" />
            <button
              type="button"
              className="bi-dock-btn bi-dock-close"
              onClick={clearActiveHighlight}
              title="取消选中（Esc）"
              aria-label="取消选中"
            >
              <X size={13} />
            </button>
          </div>
        );
      })()}

      {/* Drawer Scratchpad for non-pdf_split layouts (row_aligned & dual_pdf) */}
      {effectiveLayout !== 'pdf_split' &&
        scratchpadOpen &&
        onCommitInkStroke &&
        onDeleteInkStroke && (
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

      {/* Floating Freehand Ink Toolbar */}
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
