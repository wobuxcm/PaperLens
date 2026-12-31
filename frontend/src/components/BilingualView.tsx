import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AskHistoryItem,
  Box,
  HighlightItem,
  HighlightPatchInput,
  InkLayer,
  InkStrokeCreateInput,
  InkStrokeItem,
} from '../research/api';
import { HighlightPopover } from '../research/Highlights';
import type {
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
  StreamingTranslateState,
  WordGlossToken,
} from '../types/paper';
import { hasAnyReferences, tokenizeReferenceSegments } from '../utils/referenceLinks';
import { flowEntries, type FlowEntry } from '../utils/reflowLayout';
import {
  clampSplitRatio,
  clampZhFontSize,
  loadBilingualPrefs,
  persistBilingualPrefs,
} from '../utils/storage';
import type { ReferenceEvents } from './PdfReferenceLayer';
import type {
  InkActiveTool,
  InkInputMode,
  InkLassoActionPayload,
  InkLassoActionType,
} from './InkPageOverlay';
import {
  InkFloatingToolbar,
  resolveInkStrokeStyle,
  type InkWidthPreset,
} from './InkFloatingToolbar';
import { PageScratchpadPanel } from './PageScratchpadPanel';
import { PenScrollAssistFab } from './PenScrollAssistFab';
import { LongPressRing, useLongPress } from '../utils/useLongPress';
import { computeBoxOverlapArea } from './bilingual/bilingualLayoutPlan';
import type {
  BilingualLongPressPayload,
  PdfBlockOverlay,
  PdfSentenceOverlay,
} from './bilingual/bilingualTypes';
import { useBilingualPdfDocs } from './bilingual/useBilingualPdfDocs';
import { useBilingualSyncScroll } from './bilingual/useBilingualSyncScroll';
import { OriginalPdfPane } from './bilingual/OriginalPdfPane';
import { ChineseStreamPane } from './bilingual/ChineseStreamPane';
import { MountedPdfPane } from './bilingual/MountedPdfPane';
import { RowAlignedMode } from './bilingual/RowAlignedMode';
import { BilingualSubbar } from './bilingual/BilingualSubbar';
import { BilingualActionDock } from './bilingual/BilingualActionDock';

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

  const [currentVisiblePage, setCurrentVisiblePage] = useState<number>(
    initialPageNum && initialPageNum >= 1 ? initialPageNum : 1,
  );
  const [hoveredBlockId, setHoveredBlockId] = useState<string | null>(null);
  const [activeBlockId, setActiveBlockId] = useState<string | null>(null);
  const [pulsingBlockId, setPulsingBlockId] = useState<string | null>(null);
  const [hoveredSeqId, setHoveredSeqId] = useState<string | null>(null);
  const [activeSeqId, setActiveSeqId] = useState<string | null>(null);
  const [pulsingSeqId, setPulsingSeqId] = useState<string | null>(null);

  const [editingSeqId, setEditingSeqId] = useState<string | null>(null);
  const [draftTranslation, setDraftTranslation] = useState('');
  const [isSavingTranslation, setIsSavingTranslation] = useState(false);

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

  const fallbackHoldScrolledRef = useRef<boolean>(false);
  const effectiveHoldScrolledRef = hasScrolledDuringHoldRef ?? fallbackHoldScrolledRef;
  const isInkActive = inkTool !== 'off' && inkInputMode !== 'scroll_only';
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

  useEffect(() => {
    if (isInkActive) {
      setSelectedHighlight(null);
    }
  }, [isInkActive]);

  const longPress = useLongPress<BilingualLongPressPayload>({
    disabled: isInkActive || editingSeqId !== null,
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

  const handleStartLongPress = useCallback(
    (e: React.PointerEvent<HTMLElement>, payload: BilingualLongPressPayload): void => {
      if (payload.kind === 'equation') {
        longPress.start(e, payload);
      } else if (payload.kind === 'page') {
        longPress.start(e, payload);
      } else {
        longPress.start(e, payload);
      }
    },
    [longPress],
  );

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

  const pdfUrl = paper.pdf_url ?? '';
  const translatedPdfUrl = paper.translated_pdf_url ?? null;

  const {
    originalPdf,
    translatedPdf,
    isLoadingPdf,
    pdfLoadError,
    hasMountedPdf,
    effectiveLayout,
    fitWidth,
    setFitWidth,
    sentenceRectsByPage,
    requestPageSentenceRects,
    clearSentenceRectsCache,
    docCrop,
    pageCrops,
    effectiveCropMargins,
    isCropActive,
    computedScale,
    resolveOriginalPageScale,
    translatedPdfScale,
    adjustZoom,
    handleToggleCropMargins,
  } = useBilingualPdfDocs({
    paperId: paper.id,
    pageCount: paper.page_count,
    pdfUrl,
    translatedPdfUrl,
    sentencesLength: sentences.length,
    blocks,
    pageSizes,
    prefs,
    setPrefs,
    updatePrefs,
    cropMargins,
    onToggleCropMargins,
    zenMode,
    currentVisiblePage,
    pdfScrollRef,
    transPdfScrollRef,
  });

  const zhFontSize = clampZhFontSize(prefs.zhFontSize);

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

  const {
    reportVisiblePage,
    handlePaneScroll,
    handleRowScroll,
    clearActiveHighlight,
    handleClearOnBlankClick,
    handleClickPdfBlock,
    handleClickPdfSentence,
    handleClickZhSentence,
    handleClickZhBlock,
    resetLastReportedPage,
  } = useBilingualSyncScroll({
    paperId: paper.id,
    pdfUrl,
    initialPageNum,
    jumpToPageRequest,
    focusedHighlight,
    effectiveLayout,
    isLoadingPdf,
    originalPdf,
    syncScroll: prefs.syncScroll,
    scratchpadOpen,
    pageNumbers,
    pagesData,
    sentenceToBlockId,
    firstSeqIdByBlockId,
    orderedSentences,
    foldNoise,
    expandedNoisePages,
    setExpandedNoisePages,
    referencesExpanded,
    setReferencesExpanded,
    isHeaderFooterSeq,
    isReferenceSeq,
    currentVisiblePage,
    setCurrentVisiblePage,
    activeBlockId,
    setActiveBlockId,
    setPulsingBlockId,
    activeSeqId,
    setActiveSeqId,
    setPulsingSeqId,
    setPulsingHighlightId,
    editingSeqId,
    hasSelectedHighlight: selectedHighlight !== null,
    onCurrentPageChange,
    updatePrefs,
    requestPageSentenceRects,
    domRefs: {
      pdfScrollRef,
      zhScrollRef,
      transPdfScrollRef,
      rowScrollRef,
      pdfPageElsRef,
      transPdfPageElsRef,
      zhPageElsRef,
      rowPageElsRef,
      pdfBlockElsRef,
      zhBlockElsRef,
      pdfSeqElsRef,
      zhSeqElsRef,
      rowBlockElsRef,
      rowSeqElsRef,
    },
  });

  // Reset per-paper transient UI state
  useEffect(() => {
    setHoveredBlockId(null);
    setActiveBlockId(null);
    setPulsingBlockId(null);
    setHoveredSeqId(null);
    setActiveSeqId(null);
    setPulsingSeqId(null);
    setEditingSeqId(null);
    setSelectedHighlight(null);
    setPulsingHighlightId(null);
    setExpandedNoisePages(new Set());
    setReferencesExpanded(false);
    clearSentenceRectsCache();
    const initPage = initialPageNum && initialPageNum >= 1 ? initialPageNum : 1;
    setCurrentVisiblePage(initPage);
    resetLastReportedPage(initPage);
  }, [paper.id, initialPageNum, clearSentenceRectsCache, resetLastReportedPage]);

  // Press Esc to exit ink tool or clear active sentence selection
  useEffect(() => {
    if (selectedHighlight !== null || editingSeqId !== null) {
      return;
    }
    if (activeSeqId === null && inkTool === 'off') {
      return;
    }
    const onEsc = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented) {
        return;
      }
      if (
        document.querySelector(
          '.modal-backdrop, .search-popover, .research-drawer, .pl-dialog, .pl-float-window, .quick-note-popover, .pl-ink-lasso-popover',
        )
      ) {
        return;
      }
      if (inkTool !== 'off') {
        onInkToolChange?.('off');
        return;
      }
      if (activeSeqId !== null) {
        setActiveSeqId(null);
        setActiveBlockId(null);
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [selectedHighlight, editingSeqId, activeSeqId, inkTool, onInkToolChange]);

  const handleSelectHighlight = useCallback((item: HighlightItem, anchorRect: DOMRect): void => {
    setSelectedHighlight({ item, anchorRect });
  }, []);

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

  const startEditSentence = useCallback((sentence: SentenceItem): void => {
    setEditingSeqId(sentence.seq_id);
    setDraftTranslation(sentence.translated_text ?? '');
  }, []);

  const commitEditSentence = useCallback(
    async (seqId: string): Promise<void> => {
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
    },
    [isSavingTranslation, onEditTranslation, draftTranslation],
  );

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

  const handleToggleFoldNoise = useCallback((): void => {
    setFoldNoise((prev) => !prev);
  }, []);

  const handleSelectRowSentence = useCallback(
    (seqId: string, blockId: string, pageNum?: number): void => {
      setActiveSeqId(seqId);
      setActiveBlockId(blockId);
      if (pageNum !== undefined) {
        reportVisiblePage(pageNum);
      }
    },
    [reportVisiblePage],
  );

  const zoomPercent = Math.round(computedScale * 100);
  const cropBoostPercent = docCrop.isCropped ? Math.round((1 / docCrop.widthRatio - 1) * 100) : 0;
  const cropButtonTitle = effectiveCropMargins
    ? docCrop.isCropped
      ? `智能裁切 PDF 左右白边放大正文（已开启，正文约放大 +${cropBoostPercent}%，快捷键 C）`
      : '智能裁切 PDF 左右白边放大正文（当前论文左右边距已较窄，保持原幅，快捷键 C）'
    : '智能裁切 PDF 左右白边放大正文（快捷键 C）';

  const originalPdfPaneEl = (
    <OriginalPdfPane
      paperId={paper.id}
      flexGrow={prefs.swapSides ? 1 - prefs.splitRatio : prefs.splitRatio}
      currentVisiblePage={currentVisiblePage}
      pageNumbers={pageNumbers}
      pdfScrollRef={pdfScrollRef}
      onScroll={() => handlePaneScroll('pdf')}
      onClearOnBlankClick={handleClearOnBlankClick}
      isLoadingPdf={isLoadingPdf}
      pdfLoadError={pdfLoadError}
      originalPdf={originalPdf}
      pageSizes={pageSizes}
      isCropActive={isCropActive}
      pageCrops={pageCrops}
      resolveOriginalPageScale={resolveOriginalPageScale}
      effectiveLayout={effectiveLayout}
      overlayBlocksByPage={overlayBlocksByPage}
      sentenceOverlaysByPage={sentenceOverlaysByPage}
      hoveredBlockId={hoveredBlockId}
      activeBlockId={activeBlockId}
      pulsingBlockId={pulsingBlockId}
      hoveredSeqId={hoveredSeqId}
      activeSeqId={activeSeqId}
      pulsingSeqId={pulsingSeqId}
      references={references}
      referenceEvents={referenceEvents}
      highlightsByPage={highlightsByPage}
      pulsingHighlightId={pulsingHighlightId}
      selectedHighlightId={activeSelectedHighlight?.item.id ?? null}
      onSelectHighlight={handleSelectHighlight}
      askHistoryByPage={askHistoryByPage}
      askInkActive={isInkActive && inkVisible}
      onOpenAskHistoryItem={onOpenAskHistoryItem}
      onDeleteAskHistoryItem={onDeleteAskHistoryItem}
      pdfInkByPage={pdfInkByPage}
      inkTool={inkTool}
      activeInkStyle={activeInkStyle}
      inkInputMode={inkInputMode}
      penScrollHold={penScrollHold}
      inkStraightenHighlighter={inkStraightenHighlighter}
      inkVisible={inkVisible}
      onCommitInkStroke={onCommitInkStroke}
      onDeleteInkStroke={onDeleteInkStroke}
      onLassoAction={handlePdfLassoAction}
      onInkTouchFallbackHint={onInkTouchFallbackHint}
      onPenScrollGesture={onPenScrollGesture}
      pdfPageElsRef={pdfPageElsRef}
      pdfBlockElsRef={pdfBlockElsRef}
      pdfSeqElsRef={pdfSeqElsRef}
      requestPageSentenceRects={requestPageSentenceRects}
      onHoverBlock={setHoveredBlockId}
      onClickBlock={handleClickPdfBlock}
      onHoverSentence={setHoveredSeqId}
      onClickSentence={handleClickPdfSentence}
      findEquationAtStagePoint={findEquationAtStagePoint}
      onOpenQuickNote={onOpenQuickNote}
      openQuickNoteForBlock={openQuickNoteForBlock}
      onStartLongPress={handleStartLongPress}
    />
  );

  const secondaryPaneEl =
    effectiveLayout === 'dual_pdf' ? (
      <MountedPdfPane
        paperId={paper.id}
        flexGrow={prefs.swapSides ? prefs.splitRatio : 1 - prefs.splitRatio}
        currentVisiblePage={currentVisiblePage}
        pageNumbers={pageNumbers}
        translatedPdf={translatedPdf}
        translatedPdfScale={translatedPdfScale}
        pageSizes={pageSizes}
        transPdfScrollRef={transPdfScrollRef}
        transPdfPageElsRef={transPdfPageElsRef}
        onScroll={() => handlePaneScroll('trans_pdf')}
      />
    ) : (
      <ChineseStreamPane
        paperId={paper.id}
        flexGrow={prefs.swapSides ? prefs.splitRatio : 1 - prefs.splitRatio}
        zhFlowMode={prefs.zhFlowMode}
        updatePrefs={updatePrefs}
        scratchpadOpen={scratchpadOpen}
        onSetScratchpadOpen={onSetScratchpadOpen}
        currentVisiblePage={currentVisiblePage}
        currentPageScratchpadStrokeCount={currentPageScratchpadStrokeCount}
        currentPageStats={currentPageStats}
        currentPageMissingCount={currentPageMissingCount}
        isTranslationBusy={isTranslationBusy}
        hasApiAvailable={hasApiAvailable}
        onTranslatePages={onTranslatePages}
        onOpenTranslationModal={onOpenTranslationModal}
        hasAnyNoise={hasAnyNoise}
        foldNoise={foldNoise}
        totalNoiseCount={totalNoiseCount}
        onToggleFoldNoise={handleToggleFoldNoise}
        expandedNoisePages={expandedNoisePages}
        togglePageNoiseExpanded={togglePageNoiseExpanded}
        referencesExpanded={referencesExpanded}
        setReferencesExpanded={setReferencesExpanded}
        headerFooterSeqIds={headerFooterSeqIds}
        referenceSeqIds={referenceSeqIds}
        inkStrokes={inkStrokes}
        inkInputMode={inkInputMode}
        penScrollHold={penScrollHold}
        inkPenColor={inkPenColor}
        inkHighlighterColor={inkHighlighterColor}
        inkWidthPreset={inkWidthPreset}
        inkStraightenHighlighter={inkStraightenHighlighter}
        canUndoInk={canUndoInk}
        canRedoInk={canRedoInk}
        onCommitInkStroke={onCommitInkStroke}
        onDeleteInkStroke={onDeleteInkStroke}
        onUpdateInkStrokes={onUpdateInkStrokes}
        onDeleteInkStrokes={onDeleteInkStrokes}
        onClearInkPage={onClearInkPage}
        onUndoInk={onUndoInk}
        onRedoInk={onRedoInk}
        onInkInputModeChange={onInkInputModeChange}
        onPenScrollGesture={onPenScrollGesture}
        onAskScratchpad={onAskScratchpad}
        onSaveScratchpadToNote={onSaveScratchpadToNote}
        zhScrollRef={zhScrollRef}
        onScroll={() => handlePaneScroll('zh')}
        onClearOnBlankClick={handleClearOnBlankClick}
        pagesData={pagesData}
        pageSentenceStats={pageSentenceStats}
        zhPageElsRef={zhPageElsRef}
        zhBlockElsRef={zhBlockElsRef}
        zhSeqElsRef={zhSeqElsRef}
        hoveredBlockId={hoveredBlockId}
        activeBlockId={activeBlockId}
        pulsingBlockId={pulsingBlockId}
        hoveredSeqId={hoveredSeqId}
        activeSeqId={activeSeqId}
        pulsingSeqId={pulsingSeqId}
        onHoverBlock={setHoveredBlockId}
        onHoverSentence={setHoveredSeqId}
        onClickZhBlock={handleClickZhBlock}
        onClickZhSentence={handleClickZhSentence}
        editingSeqId={editingSeqId}
        draftTranslation={draftTranslation}
        isSavingTranslation={isSavingTranslation}
        onChangeDraftTranslation={setDraftTranslation}
        onCancelEditSentence={() => setEditingSeqId(null)}
        onStartEditSentence={startEditSentence}
        onCommitEditSentence={(seqId) => void commitEditSentence(seqId)}
        expandedGlossSeqIds={expandedGlossSeqIds}
        loadingGlossSeqIds={loadingGlossSeqIds}
        onRequestGloss={onRequestGloss}
        onCloseGloss={onCloseGloss}
        onSaveGlossTokens={onSaveGlossTokens}
        onRefreshGloss={onRefreshGloss}
        onAddToNotes={onAddToNotes}
        onOpenQuickNote={onOpenQuickNote}
        openQuickNoteForBlock={openQuickNoteForBlock}
        onStartLongPress={handleStartLongPress}
        renderLinkedText={renderLinkedText}
        pinnedIds={pinnedIds}
        pageSizes={pageSizes}
        references={references}
        onTogglePinReference={onTogglePinReference}
        onAskEquation={onAskEquation}
      />
    );

  return (
    <div
      className="bi-view-root bilingual-view"
      style={{ '--bi-zh-font-size': `${zhFontSize}px` } as React.CSSProperties}
    >
      <BilingualSubbar
        effectiveLayout={effectiveLayout}
        hasMountedPdf={hasMountedPdf}
        prefs={prefs}
        updatePrefs={updatePrefs}
        isStreamingThisPaper={isStreamingThisPaper}
        streamingTranslate={streamingTranslate}
        onStopStreamingTranslate={onStopStreamingTranslate}
        currentVisiblePage={currentVisiblePage}
        currentPageMissingCount={currentPageMissingCount}
        paperMissingCount={paperMissingCount}
        paperTranslatedForDisplay={paperTranslatedForDisplay}
        paperTotalForDisplay={paperTotalForDisplay}
        isTranslationBusy={isTranslationBusy}
        hasApiAvailable={hasApiAvailable}
        onTranslatePages={onTranslatePages}
        onOpenTranslationModal={onOpenTranslationModal}
        zhFontSize={zhFontSize}
        zoomPercent={zoomPercent}
        fitWidth={fitWidth}
        onSetFitWidth={() => setFitWidth(true)}
        onAdjustZoom={adjustZoom}
        effectiveCropMargins={effectiveCropMargins}
        isCropActive={isCropActive}
        cropButtonTitle={cropButtonTitle}
        onToggleCropMargins={handleToggleCropMargins}
      />

      {/* Main Bilingual Canvas */}
      {effectiveLayout === 'row_aligned' ? (
        <RowAlignedMode
          stageRef={stageRef}
          rowScrollRef={rowScrollRef}
          splitRatio={prefs.splitRatio}
          swapSides={prefs.swapSides}
          granularity={prefs.granularity}
          updatePrefs={updatePrefs}
          onStartResize={handleStartResize}
          onRowScroll={handleRowScroll}
          onClearOnBlankClick={handleClearOnBlankClick}
          currentVisiblePage={currentVisiblePage}
          currentPageMissingCount={currentPageMissingCount}
          isTranslationBusy={isTranslationBusy}
          hasApiAvailable={hasApiAvailable}
          onTranslatePages={onTranslatePages}
          onOpenTranslationModal={onOpenTranslationModal}
          hasAnyNoise={hasAnyNoise}
          foldNoise={foldNoise}
          totalNoiseCount={totalNoiseCount}
          onToggleFoldNoise={handleToggleFoldNoise}
          expandedNoisePages={expandedNoisePages}
          togglePageNoiseExpanded={togglePageNoiseExpanded}
          referencesExpanded={referencesExpanded}
          setReferencesExpanded={setReferencesExpanded}
          headerFooterSeqIds={headerFooterSeqIds}
          referenceSeqIds={referenceSeqIds}
          pagesData={pagesData}
          pageSentenceStats={pageSentenceStats}
          rowPageElsRef={rowPageElsRef}
          rowBlockElsRef={rowBlockElsRef}
          rowSeqElsRef={rowSeqElsRef}
          hoveredSeqId={hoveredSeqId}
          activeSeqId={activeSeqId}
          pulsingBlockId={pulsingBlockId}
          pulsingSeqId={pulsingSeqId}
          onHoverSentence={setHoveredSeqId}
          onSelectSentence={handleSelectRowSentence}
          clearActiveHighlight={clearActiveHighlight}
          editingSeqId={editingSeqId}
          draftTranslation={draftTranslation}
          isSavingTranslation={isSavingTranslation}
          onChangeDraftTranslation={setDraftTranslation}
          onCancelEditSentence={() => setEditingSeqId(null)}
          onStartEditSentence={startEditSentence}
          onCommitEditSentence={(seqId) => void commitEditSentence(seqId)}
          expandedGlossSeqIds={expandedGlossSeqIds}
          loadingGlossSeqIds={loadingGlossSeqIds}
          onRequestGloss={onRequestGloss}
          onCloseGloss={onCloseGloss}
          onSaveGlossTokens={onSaveGlossTokens}
          onRefreshGloss={onRefreshGloss}
          onAddToNotes={onAddToNotes}
          onOpenQuickNote={onOpenQuickNote}
          openQuickNoteForBlock={openQuickNoteForBlock}
          onStartLongPress={handleStartLongPress}
          renderLinkedText={renderLinkedText}
          pinnedIds={pinnedIds}
          pageSizes={pageSizes}
          references={references}
          onTogglePinReference={onTogglePinReference}
          onAskEquation={onAskEquation}
        />
      ) : (
        <div ref={stageRef} className="bi-split-stage">
          {prefs.swapSides ? secondaryPaneEl : originalPdfPaneEl}

          <div
            className="bi-split-resizer bi-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="拖动调整左右分屏宽度"
            title="拖动调整左右分屏宽度，双击恢复 50:50"
            onPointerDown={handleStartResize}
            onDoubleClick={() => updatePrefs({ splitRatio: 0.5 })}
          />

          {prefs.swapSides ? originalPdfPaneEl : secondaryPaneEl}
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

      <BilingualActionDock
        effectiveLayout={effectiveLayout}
        editingSeqId={editingSeqId}
        isInkActive={isInkActive}
        activeSeqId={activeSeqId}
        activeBlockId={activeBlockId}
        currentVisiblePage={currentVisiblePage}
        sentenceBySeqId={sentenceBySeqId}
        firstSeqIdByBlockId={firstSeqIdByBlockId}
        blocks={blocks}
        references={references}
        pageSizes={pageSizes}
        expandedGlossSeqIds={expandedGlossSeqIds}
        inkToolbarCollapsed={inkToolbarCollapsed}
        scratchpadOpen={scratchpadOpen}
        onSetScratchpadOpen={onSetScratchpadOpen}
        onRequestGloss={onRequestGloss}
        onCloseGloss={onCloseGloss}
        onStartEditSentence={startEditSentence}
        onOpenQuickNote={onOpenQuickNote}
        onAskEquation={onAskEquation}
        onAskSentence={onAskSentence}
        onClearActiveHighlight={clearActiveHighlight}
      />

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
