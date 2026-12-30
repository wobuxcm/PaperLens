import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  AlertCircle,
  BookOpen,
  Crop,
  Highlighter,
  Loader2,
  Maximize2,
  Pin,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  BlockItem,
  EquationRefItem,
  PageJumpRequest,
  PageSize,
  PaperReferencesResponse,
  PaperSummary,
  PinnedReferenceItem,
  QuickNoteDraft,
  SentenceItem,
} from '../types/paper';
import { PdfReferenceLayer, type ReferenceEvents } from './PdfReferenceLayer';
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
import { computePdfHorizontalCrop, type PageCropBox } from '../utils/bilingualSync';
import { LongPressRing, useLongPress } from '../utils/useLongPress';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
const localPdfResources = {
  cMapUrl: '/pdfjs/cmaps/',
  cMapPacked: true,
  standardFontDataUrl: '/pdfjs/standard_fonts/',
  wasmUrl: '/pdfjs/wasm/',
  iccUrl: '/pdfjs/iccs/',
};

interface PdfOverlayViewProps {
  paper: PaperSummary;
  blocks: BlockItem[];
  sentences: SentenceItem[];
  pageSizes: Record<string, PageSize>;
  jumpToPageRequest?: PageJumpRequest | null;
  referenceEvents: ReferenceEvents;
  initialPageNum?: number;
  references?: PaperReferencesResponse | null;
  pinnedIds?: Set<string>;
  onCurrentPageChange?: (pageNum: number) => void;
  onTogglePinReference?: (item: PinnedReferenceItem) => void;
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
  scale: number;
  pageSize: PageSize;
  cropBox?: PageCropBox;
  overlayBlocks: OverlayBlockData[];
  highlightedBlockId: string | null;
  registerPageEl: (pageNum: number, el: HTMLDivElement | null) => void;
  registerBlockEl: (blockId: string, el: HTMLDivElement | null) => void;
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
  scale,
  pageSize,
  cropBox,
  overlayBlocks,
  highlightedBlockId,
  registerPageEl,
  registerBlockEl,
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

  const [nearby, setNearby] = useState(false);
  const fullWidth = Math.max(120, Math.floor(pageSize.width * scale));
  const fullHeight = Math.max(160, Math.floor(pageSize.height * scale));
  const isCropped = Boolean(cropBox?.isCropped);
  const cropWidth =
    isCropped && cropBox
      ? Math.max(120, Math.round(fullWidth * cropBox.widthRatio))
      : fullWidth;
  const cropOffsetX = isCropped && cropBox ? Math.round(fullWidth * cropBox.minX) : 0;

  // Keep page geometry and hit targets for jump-to-block, while allocating the
  // single backing canvas only within a small band around the viewport (crucial on iPad).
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
    if (nearby) {
      return;
    }
    const canvas = origCanvasRef.current;
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }, [nearby]);

  // Render original PDF page onto the single canvas layer
  useEffect(() => {
    if (!nearby) {
      return;
    }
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
  }, [nearby, originalPdf, pageNum, scale]);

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
            className={`pdf-page-stage coord-overlay-mode ${isCropped ? 'is-cropped' : ''}`}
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
            {/* Single High-DPI Original PDF Canvas */}
            <canvas
              ref={origCanvasRef}
              className="pdf-canvas pdf-canvas-original-base"
              aria-label={`原版英文 PDF 第 ${pageNum} 页`}
            />

            {/* Block Hit-Targets for jump-to-block pulse & right-click / long-press quick notes */}
            <div className="pdf-hit-layer">
              {overlayBlocks.map((item) => {
                const isLocatePulse = highlightedBlockId === item.block.id;
                return (
                  <div
                    key={`hit-${item.block.id}`}
                    ref={(el) => registerBlockEl(item.block.id, el)}
                    className={[
                      'pdf-block-hitbox',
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

            {/* Freehand Ink Layer (shared layer="pdf" strokes with Bilingual view) */}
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
  jumpToPageRequest,
  referenceEvents,
  initialPageNum,
  references,
  pinnedIds,
  onCurrentPageChange,
  onTogglePinReference,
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
  const pageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const blockElsRef = useRef<Map<string, HTMLDivElement>>(new Map());

  const [originalPdf, setOriginalPdf] = useState<PDFDocumentProxy | null>(null);
  const [pdfLoadError, setPdfLoadError] = useState<string | null>(null);
  const [isLoadingPdf, setIsLoadingPdf] = useState(true);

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
  const [currentVisiblePage, setCurrentVisiblePage] = useState(1);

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
  const refsDrawerWrapRef = useRef<HTMLDivElement | null>(null);
  const refsDrawerPanelRef = useRef<HTMLDivElement | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const restoredInitialPagePaperRef = useRef<string | null>(null);
  const lastReportedPageRef = useRef<number | null>(null);
  const onCurrentPageChangeRef = useRef(onCurrentPageChange);
  onCurrentPageChangeRef.current = onCurrentPageChange;
  const initialPageNumRef = useRef(initialPageNum);
  initialPageNumRef.current = initialPageNum;

  const pdfUrl = paper.pdf_url ?? '';

  // Load original PDF via local bundled pdfjs worker
  useEffect(() => {
    if (!pdfUrl) {
      setOriginalPdf(null);
      setIsLoadingPdf(false);
      setPdfLoadError('该论文缺少原版 PDF 路径，请重新导入。');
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

  // Build normalized block hit-targets for jump-to-block, highlight quote fallback & quick notes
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

  const overlayBlockMapRef = useRef(overlayBlockMap);
  overlayBlockMapRef.current = overlayBlockMap;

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

  // Reset per-paper transient UI state when switching papers
  useEffect(() => {
    const initPage = initialPageNumRef.current;
    setCurrentVisiblePage(initPage && initPage >= 1 ? initPage : 1);
    lastReportedPageRef.current = initPage && initPage >= 1 ? initPage : 1;
    setHighlightedBlockId(null);
    setRefsDrawerOpen(false);
    setHighlightBrushActive(false);
    setHighlightDrag(null);
    setActiveHighlightId(null);
    setActiveHighlightAnchor(null);
    setPulsingHighlightId(null);
  }, [paper.id]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
      if (hlPulseTimerRef.current !== null) {
        window.clearTimeout(hlPulseTimerRef.current);
      }
    };
  }, []);

  const registerPageEl = useCallback((pageNum: number, el: HTMLDivElement | null): void => {
    if (el) {
      pageElsRef.current.set(pageNum, el);
    } else {
      pageElsRef.current.delete(pageNum);
    }
  }, []);

  const registerBlockEl = useCallback((blockId: string, el: HTMLDivElement | null): void => {
    if (el) {
      blockElsRef.current.set(blockId, el);
    } else {
      blockElsRef.current.delete(blockId);
    }
  }, []);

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
        setCurrentVisiblePage(targetPage);
      }
    });
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [isLoadingPdf, pdfLoadError, originalPdf, paper.id, initialPageNum, jumpToPageRequest]);

  // Smooth jump to requested page / block from Notes, Search, Outline, or References
  useEffect(() => {
    if (!jumpToPageRequest || !originalPdf || isLoadingPdf) {
      return;
    }
    const container = scrollContainerRef.current;
    if (!container) {
      return;
    }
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
  }, [jumpToPageRequest, originalPdf, isLoadingPdf]);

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

  // Track currently visible page during scroll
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

    container.addEventListener('scroll', updateVisiblePage, { passive: true });
    return () => container.removeEventListener('scroll', updateVisiblePage);
  }, []);

  // Mutual exclusion between active ink writing and highlight brush
  useEffect(() => {
    if (!isInkActive) {
      return;
    }
    if (highlightBrushActiveRef.current) {
      setHighlightBrushActive(false);
      setHighlightDrag(null);
    }
    setActiveHighlightId(null);
    setActiveHighlightAnchor(null);
  }, [isInkActive]);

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
  }, [focusedHighlight, originalPdf, isLoadingPdf]);

  const extractHighlightQuoteAndBlock = useCallback(
    (pageNum: number, box: Box): { quoteText: string; blockId: string | null } => {
      const [bx0, by0, bx1, by1] = box;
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
            bestBlockText =
              item.sentences.map((s) => s.source_text).join(' ').trim() ||
              item.block.source_text.trim();
          }
        }
      }

      const quoteText =
        bestBlockText.length > 260
          ? `${bestBlockText.slice(0, 259).trimEnd()}…`
          : bestBlockText;

      return { quoteText, blockId: bestBlockId };
    },
    [overlayBlocksByPage],
  );

  const handleToggleHighlightBrush = useCallback((): void => {
    setHighlightBrushActive((prev) => {
      const next = !prev;
      if (next) {
        onInkToolChange?.('off');
      } else {
        setHighlightDrag(null);
      }
      return next;
    });
  }, [onInkToolChange]);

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
    disabled: isInkActive || highlightBrushActive,
    onTrigger: ({ clientX, clientY, target }) => {
      const draft = resolveQuickNoteAt(target, clientX, clientY);
      if (!draft) {
        return;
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
    longPress.start(e);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (isInkActiveRef.current || !highlightBrushActiveRef.current) {
      return;
    }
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
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (isInkActiveRef.current) {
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
    }
  };

  const handlePointerCancel = (): void => {
    if (highlightDragRef.current) {
      setHighlightDrag(null);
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

  const jumpFromDrawer = useCallback((pageNum: number): void => {
    const container = scrollContainerRef.current;
    const targetEl = container?.querySelector<HTMLElement>(
      `[data-pdf-page-num="${pageNum}"]`,
    );
    if (targetEl) {
      scrollTarget(targetEl, 'start');
    }
    setCurrentVisiblePage(pageNum);
    lastReportedPageRef.current = pageNum;
    onCurrentPageChangeRef.current?.(pageNum);
    setRefsDrawerOpen(false);
  }, []);

  return (
    <div className="pdf-view-root">
      {/* Compact Original PDF Toolbar */}
      <div className="pdf-subbar" data-no-canvas-pointer="true">
        <div className="pdf-subbar-left">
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
                                <button
                                  type="button"
                                  className="pl-link"
                                  onClick={() => {
                                    setRefsDrawerOpen(false);
                                    onAskEquation(item);
                                  }}
                                >
                                  问公式
                                </button>
                              </div>
                              <RefThumbnail cropUrl={item.crop_url} alt={item.display_label} />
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
          <span className="pdf-subbar-hint" title="右键或长按段落可提问、追溯符号或速记">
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
          highlightBrushActive ? 'is-hl-brush' : '',
          !isInkActive && !highlightBrushActive ? 'pl-longpress-surface' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onContextMenu={handleContextMenu}
      >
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
                  scale={pageScale}
                  pageSize={pageSize}
                  cropBox={pageCropBox}
                  overlayBlocks={overlayBlocksByPage.get(pageNum) ?? []}
                  highlightedBlockId={highlightedBlockId}
                  registerPageEl={registerPageEl}
                  registerBlockEl={registerBlockEl}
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
                  highlightInteractive={!highlightBrushActive && !isInkActive}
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

      {/* Slide-over Per-Page Scratchpad Drawer */}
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
