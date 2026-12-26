import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FileText,
  Languages,
  Maximize2,
  MousePointerClick,
  Pin,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import type {
  BlockItem,
  EquationRefItem,
  PageSize,
  PageJumpRequest,
  PaperReferencesResponse,
  PaperSummary,
  PinnedReferenceItem,
  QuickNoteDraft,
  ReadingMode,
  ReferenceHoverPayload,
  SentenceItem,
  WordGlossToken,
} from '../types/paper';
import { flowEntries, type FlowEntry } from '../utils/reflowLayout';
import { toPinnedReferenceItem } from '../utils/referenceLinks';
import { SentenceUnit } from './SentenceUnit';
import { scrollTarget } from '../utils/scrollTarget';
import { applyTouchSpotlightOffset } from '../utils/spotlightOffset';
import { LongPressRing, useLongPress } from '../utils/useLongPress';

interface ReflowViewProps {
  paper: PaperSummary | null;
  blocks: BlockItem[];
  pageSizes: Record<string, PageSize>;
  onAskEquation: (equation: EquationRefItem) => void;
  referencesReady: boolean;
  sentences: SentenceItem[];
  mode: ReadingMode;
  spotlightRadius: number;
  resetNonce: number;
  jumpToPageRequest?: PageJumpRequest | null;
  initialPageNum?: number;
  references?: PaperReferencesResponse | null;
  pinnedIds?: Set<string>;
  expandedGlossSeqIds: Set<string>;
  loadingGlossSeqIds: Set<string>;
  onModeChange: (nextMode: ReadingMode) => void;
  onCurrentPageChange?: (pageNum: number) => void;
  onTogglePinReference?: (item: PinnedReferenceItem) => void;
  onHoverReference?: (payload: ReferenceHoverPayload) => void;
  onLeaveReference?: () => void;
  onClickReference?: (payload: ReferenceHoverPayload) => void;
  onRevealBatchLocalAndSync: (seqIds: string[], isRevealed: boolean) => void;
  onToggleSingleReveal: (seqId: string, nextRevealed: boolean) => Promise<void>;
  onEditTranslation: (seqId: string, translatedText: string) => Promise<void>;
  onRequestGloss: (seqIds: string[]) => Promise<void>;
  onCloseGloss: (seqId: string) => void;
  onSaveGlossTokens: (seqId: string, tokens: WordGlossToken[]) => Promise<void>;
  onRefreshGloss: (seqId: string) => Promise<void>;
  onAddToNotes: (sentence: SentenceItem, includeGloss: boolean) => void;
  onOpenQuickNote: (draft: QuickNoteDraft) => void;
  onLoadSample: () => Promise<void>;
  onOpenUpload: () => void;
  onOpenTranslationModal: () => void;
  isSampleLoading: boolean;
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

function findSentenceSeqIdFromTarget(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) {
    return null;
  }
  const unit = target.closest('[data-seq-id]');
  return unit?.getAttribute('data-seq-id') ?? null;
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

function buildPinnedItemForFigureBlock(
  block: BlockItem,
  blockSentences: SentenceItem[],
  references: PaperReferencesResponse | null | undefined,
): PinnedReferenceItem {
  const byBlock = references?.figures.find((item) => item.block_id === block.id);
  if (byBlock) {
    return {
      id: byBlock.id,
      kind: byBlock.kind,
      displayLabel: byBlock.display_label,
      pageNum: byBlock.page_num,
      captionOrText: byBlock.caption,
      imageUrl: byBlock.image_url,
      cropUrl: byBlock.crop_url,
    };
  }
  const captionText =
    blockSentences
      .map((s) => s.source_text)
      .join(' ')
      .trim() ||
    block.source_text.trim() ||
    `Figure (Page ${block.page_num})`;
  const labelMatch = captionText.match(
    /\b(?:Fig(?:ure|\.)?|Table|Tab\.)\s*([A-Za-z]?\d+(?:\.\d+)?)/i,
  );
  if (labelMatch && labelMatch[1]) {
    const label = labelMatch[1];
    const isTable = /^(?:table|tab\.)/i.test(labelMatch[0]);
    const matched = references?.figures.find(
      (item) =>
        item.kind === (isTable ? 'table' : 'figure') &&
        item.page_num === block.page_num &&
        item.label.toLowerCase() === label.toLowerCase(),
    );
    if (matched) {
      return {
        id: matched.id,
        kind: matched.kind,
        displayLabel: matched.display_label,
        pageNum: matched.page_num,
        captionOrText: matched.caption,
        imageUrl: matched.image_url ?? block.image_url,
        cropUrl: matched.crop_url,
      };
    }
  }
  return {
    id: `fig-block-${block.id}`,
    kind: 'figure',
    displayLabel: `图 · P.${block.page_num}`,
    pageNum: block.page_num,
    captionOrText: captionText,
    imageUrl: block.image_url,
    cropUrl: null,
  };
}

const MathContent = React.lazy(() => import('../research/MathContent'));

export const ReflowView: React.FC<ReflowViewProps> = ({
  paper,
  blocks,
  pageSizes,
  referencesReady,
  onAskEquation,
  sentences,
  mode,
  spotlightRadius,
  resetNonce,
  jumpToPageRequest,
  initialPageNum,
  references,
  pinnedIds,
  expandedGlossSeqIds,
  loadingGlossSeqIds,
  onModeChange,
  onCurrentPageChange,
  onTogglePinReference,
  onHoverReference,
  onLeaveReference,
  onClickReference,
  onRevealBatchLocalAndSync,
  onToggleSingleReveal,
  onEditTranslation,
  onRequestGloss,
  onCloseGloss,
  onSaveGlossTokens,
  onRefreshGloss,
  onAddToNotes,
  onOpenQuickNote,
  onLoadSample,
  onOpenUpload,
  onOpenTranslationModal,
  isSampleLoading,
}) => {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const veilRingRef = useRef<HTMLDivElement | null>(null);
  const coverElementsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const unitElementsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const restoredInitialPagePaperRef = useRef<string | null>(null);
  const locatePulseTimerRef = useRef<number | null>(null);
  const lastReportedPageRef = useRef<number | null>(null);
  const onCurrentPageChangeRef = useRef(onCurrentPageChange);
  onCurrentPageChangeRef.current = onCurrentPageChange;

  const [dragSelectedSeqIds, setDragSelectedSeqIds] = useState<Set<string>>(new Set());
  const [isDraggingGloss, setIsDraggingGloss] = useState(false);
  const [zoomedFigure, setZoomedFigure] = useState<{ url: string; caption: string } | null>(null);
  const longPressTriggeredRef = useRef(false);

  const sentenceMap = useMemo(() => {
    const map = new Map<string, SentenceItem>();
    for (const sentence of sentences) {
      map.set(sentence.seq_id, sentence);
    }
    return map;
  }, [sentences]);

  const sentenceMapRef = useRef(sentenceMap);
  sentenceMapRef.current = sentenceMap;

  const modeRef = useRef(mode);
  modeRef.current = mode;

  const spotlightRadiusRef = useRef(spotlightRadius);
  spotlightRadiusRef.current = spotlightRadius;

  const expandedGlossRef = useRef(expandedGlossSeqIds);
  expandedGlossRef.current = expandedGlossSeqIds;

  // Unified pointer state refs
  const pointerDownRef = useRef<{
    active: boolean;
    x: number;
    y: number;
    startSeqId: string | null;
    pointerType: string;
  }>({ active: false, x: 0, y: 0, startSeqId: null, pointerType: 'mouse' });
  const isDraggingRef = useRef(false);
  const draggedSeqIdsRef = useRef<Set<string>>(new Set());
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
  const rafRef = useRef<number | null>(null);

  // Scratch batching refs
  const scratchSessionRevealedRef = useRef<Set<string>>(new Set());
  const scratchPendingQueueRef = useRef<Set<string>>(new Set());
  const scratchFlushTimerRef = useRef<number | null>(null);
  const prevResetNonce = useRef(resetNonce);
  const syncBatch = useRef(onRevealBatchLocalAndSync);
  syncBatch.current = onRevealBatchLocalAndSync;

  // The DOM is updated ahead of the 180 ms batch. Invalidate those marks
  // synchronously before an older RAF, unmount or timer can send them again.
  React.useLayoutEffect(() => {
    if (prevResetNonce.current === resetNonce) return;
    prevResetNonce.current = resetNonce;
    if (scratchFlushTimerRef.current !== null) window.clearTimeout(scratchFlushTimerRef.current);
    if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
    scratchFlushTimerRef.current = null;
    rafRef.current = null;
    scratchPendingQueueRef.current.clear();
    scratchSessionRevealedRef.current.clear();
    for (const el of coverElementsRef.current.values()) el.classList.remove('is-scratched');
  }, [resetNonce]);

  // Reset local scratch cache when switching paper or sentences reset
  useEffect(() => {
    const revealed = new Set<string>();
    for (const s of sentences) {
      const cover = coverElementsRef.current.get(s.seq_id);
      if ((s.is_revealed || scratchPendingQueueRef.current.has(s.seq_id)) && s.translated_text) {
        revealed.add(s.seq_id);
        cover?.classList.add('is-scratched');
      } else {
        cover?.classList.remove('is-scratched');
      }
    }
    scratchSessionRevealedRef.current = revealed;
  }, [sentences]);

  const flushScratchQueue = useCallback((): void => {
    if (scratchFlushTimerRef.current !== null) {
      window.clearTimeout(scratchFlushTimerRef.current);
      scratchFlushTimerRef.current = null;
    }
    if (scratchPendingQueueRef.current.size === 0) {
      return;
    }
    const batch = Array.from(scratchPendingQueueRef.current);
    scratchPendingQueueRef.current.clear();
    syncBatch.current(batch, true);
  }, []);

  useEffect(() => {
    const onHide = () => { if (document.hidden) flushScratchQueue(); };
    window.addEventListener('pagehide', flushScratchQueue);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      window.removeEventListener('pagehide', flushScratchQueue);
      document.removeEventListener('visibilitychange', onHide);
      if (clickTimerRef.current !== null) {
        window.clearTimeout(clickTimerRef.current);
      }
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
      if (locatePulseTimerRef.current !== null) {
        window.clearTimeout(locatePulseTimerRef.current);
      }
      flushScratchQueue();
    };
  }, [flushScratchQueue]);

  const registerCoverEl = useCallback((seqId: string, el: HTMLDivElement | null): void => {
    if (el) {
      coverElementsRef.current.set(seqId, el);
    } else {
      coverElementsRef.current.delete(seqId);
    }
  }, []);

  const registerUnitEl = useCallback((seqId: string, el: HTMLDivElement | null): void => {
    if (el) {
      unitElementsRef.current.set(seqId, el);
    } else {
      unitElementsRef.current.delete(seqId);
    }
  }, []);

  const clearAllSpotlightMasks = useCallback((): void => {
    for (const el of coverElementsRef.current.values()) {
      if (el.classList.contains('spotlight-masked')) {
        el.classList.remove('spotlight-masked');
        el.removeAttribute('data-spotlight-active');
        el.style.removeProperty('--lx');
        el.style.removeProperty('--ly');
        el.style.removeProperty('--lens-r');
      }
    }
    const ring = veilRingRef.current;
    if (ring) {
      ring.classList.remove('is-visible');
    }
  }, []);

  const applySpotlightAt = useCallback(
    (clientX: number, clientY: number, pointerType = 'mouse'): void => {
      const radius = spotlightRadiusRef.current;
      const containerTop = scrollContainerRef.current?.getBoundingClientRect().top ?? 0;
      const minTop = Math.max(8, Math.round(containerTop + 4));
      const { x: effectiveX, y: effectiveY } = applyTouchSpotlightOffset(
        clientX,
        clientY,
        pointerType,
        radius,
        minTop,
      );
      const map = sentenceMapRef.current;
      const openGloss = expandedGlossRef.current;
      let anyMasked = false;

      for (const [seqId, el] of coverElementsRef.current.entries()) {
        const sentence = map.get(seqId);
        const canSpotlight =
          Boolean(sentence?.translated_text) &&
          !sentence?.is_revealed &&
          !openGloss.has(seqId);

        if (!canSpotlight) {
          if (el.classList.contains('spotlight-masked')) {
            el.classList.remove('spotlight-masked');
            el.removeAttribute('data-spotlight-active');
          }
          continue;
        }

        const rect = el.getBoundingClientRect();
        if (circleIntersectsRect(effectiveX, effectiveY, radius + 12, rect)) {
          const lx = effectiveX - rect.left;
          const ly = effectiveY - rect.top;
          el.style.setProperty('--lx', `${lx.toFixed(1)}px`);
          el.style.setProperty('--ly', `${ly.toFixed(1)}px`);
          el.style.setProperty('--lens-r', `${radius}px`);
          el.classList.add('spotlight-masked');
          el.setAttribute('data-spotlight-active', 'true');
          anyMasked = true;
        } else if (el.classList.contains('spotlight-masked')) {
          el.classList.remove('spotlight-masked');
          el.removeAttribute('data-spotlight-active');
          el.style.removeProperty('--lx');
          el.style.removeProperty('--ly');
        }
      }

      const ring = veilRingRef.current;
      if (ring) {
        if (anyMasked) {
          const half = (radius * 2.12) / 2;
          const blurPx = Math.max(1.5, Math.min(2.4, 1.5 + (radius - 12) * 0.006));
          ring.style.setProperty('--veil-r', `${radius}px`);
          ring.style.setProperty('--veil-blur', `${blurPx.toFixed(2)}px`);
          ring.style.transform = `translate3d(${(effectiveX - half).toFixed(1)}px, ${(effectiveY - half).toFixed(1)}px, 0)`;
          ring.classList.add('is-visible');
        } else {
          ring.classList.remove('is-visible');
        }
      }
    },
    [],
  );

  const applyScratchAt = useCallback(
    (clientX: number, clientY: number): void => {
      const brushHitRadius = Math.max(8, Math.min(44, Math.round(spotlightRadiusRef.current * 0.4)));
      const map = sentenceMapRef.current;
      const openGloss = expandedGlossRef.current;
      const newlyRevealed: string[] = [];

      for (const [seqId, el] of unitElementsRef.current.entries()) {
        if (scratchSessionRevealedRef.current.has(seqId) || openGloss.has(seqId)) {
          continue;
        }
        const sentence = map.get(seqId);
        if (!sentence?.translated_text || sentence.is_revealed) {
          continue;
        }
        const rect = el.getBoundingClientRect();
        if (circleIntersectsRect(clientX, clientY, brushHitRadius, rect)) {
          scratchSessionRevealedRef.current.add(seqId);
          scratchPendingQueueRef.current.add(seqId);
          newlyRevealed.push(seqId);
        }
      }

      if (newlyRevealed.length > 0) {
        // Optimistically update cover DOM immediately for zero-frame delay while React state commits
        for (const seqId of newlyRevealed) {
          const cover = coverElementsRef.current.get(seqId);
          if (cover) {
            cover.classList.add('is-scratched');
          }
        }
        if (scratchFlushTimerRef.current !== null) {
          window.clearTimeout(scratchFlushTimerRef.current);
        }
        scratchFlushTimerRef.current = window.setTimeout(() => {
          flushScratchQueue();
        }, 180);
      }
    },
    [flushScratchQueue],
  );

  // Sync masks whenever mode or spotlight radius changes
  useEffect(() => {
    if (mode !== 'spotlight') {
      clearAllSpotlightMasks();
    }
    if (mode !== 'scratch') {
      flushScratchQueue();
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
    clearAllSpotlightMasks,
    flushScratchQueue,
    applySpotlightAt,
  ]);

  // Keep spotlight aligned & track visible page during scroll
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) {
      return;
    }
    const updateVisiblePage = (): void => {
      const pageNodes = container.querySelectorAll<HTMLElement>('[data-reflow-page-num]');
      if (pageNodes.length === 0) {
        return;
      }
      const cRect = container.getBoundingClientRect();
      const viewportMidY = cRect.top + cRect.height * 0.45;
      let bestPage = 1;
      let bestDist = Number.POSITIVE_INFINITY;
      pageNodes.forEach((node) => {
        const raw = node.getAttribute('data-reflow-page-num');
        const pageNum = Number(raw);
        if (!Number.isFinite(pageNum) || pageNum < 1) {
          return;
        }
        const r = node.getBoundingClientRect();
        const dist = Math.max(r.top - viewportMidY, viewportMidY - r.bottom, 0);
        if (dist < bestDist) {
          bestDist = dist;
          bestPage = pageNum;
        }
      });
      if (lastReportedPageRef.current !== bestPage) {
        lastReportedPageRef.current = bestPage;
        onCurrentPageChangeRef.current?.(bestPage);
      }
    };

    const handleScroll = (): void => {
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
  }, [applySpotlightAt, paper?.id]);

  // Helper to apply locate pulse animation cleanly on a target element
  const triggerLocatePulse = useCallback((el: HTMLElement): void => {
    if (locatePulseTimerRef.current !== null) {
      window.clearTimeout(locatePulseTimerRef.current);
      locatePulseTimerRef.current = null;
    }
    const prevNodes = scrollContainerRef.current?.querySelectorAll('.pdf-block-locate-pulse');
    prevNodes?.forEach((node) => node.classList.remove('pdf-block-locate-pulse'));
    void el.offsetWidth;
    el.classList.add('pdf-block-locate-pulse');
    locatePulseTimerRef.current = window.setTimeout(() => {
      el.classList.remove('pdf-block-locate-pulse');
      locatePulseTimerRef.current = null;
    }, 2000);
  }, []);

  // Jump to requested sentence (seqId), block (blockId), or page (pageNum)
  useEffect(() => {
    if (!jumpToPageRequest || !referencesReady) {
      return;
    }
    const container = scrollContainerRef.current;
    if (!container) {
      return;
    }
    const escapeAttr = (value: string): string =>
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(value)
        : value.replace(/["\\]/g, '\\$&');
    if (jumpToPageRequest.seqId) {
      const seqEl =
        unitElementsRef.current.get(jumpToPageRequest.seqId) ??
        container.querySelector<HTMLElement>(
          `[data-seq-id="${escapeAttr(jumpToPageRequest.seqId)}"]`,
        );
      if (seqEl) {
        const transcript = seqEl.closest('details');
        if (transcript) transcript.open = true;
        scrollTarget(seqEl, 'center');
        triggerLocatePulse(seqEl);
        lastReportedPageRef.current = jumpToPageRequest.pageNum;
        onCurrentPageChangeRef.current?.(jumpToPageRequest.pageNum);
        return;
      }
    }
    if (jumpToPageRequest.blockId) {
      const blockEl = container.querySelector<HTMLElement>(
        `[data-reflow-block-id="${escapeAttr(jumpToPageRequest.blockId)}"]`,
      );
      if (blockEl) {
        const transcript = blockEl.closest('details');
        if (transcript) transcript.open = true;
        scrollTarget(blockEl, 'center');
        triggerLocatePulse(blockEl);
        lastReportedPageRef.current = jumpToPageRequest.pageNum;
        onCurrentPageChangeRef.current?.(jumpToPageRequest.pageNum);
        return;
      }
    }
    const targetEl = container.querySelector<HTMLElement>(
      `[data-reflow-page-num="${jumpToPageRequest.pageNum}"]`,
    );
    if (targetEl) {
      scrollTarget(targetEl, 'start');
      lastReportedPageRef.current = jumpToPageRequest.pageNum;
      onCurrentPageChangeRef.current?.(jumpToPageRequest.pageNum);
    }
  }, [jumpToPageRequest, triggerLocatePulse, referencesReady]);

  const computeDragSelection = useCallback(
    (x1: number, y1: number, x2: number, y2: number, startSeqId: string | null): void => {
      const minX = Math.min(x1, x2) - 4;
      const maxX = Math.max(x1, x2) + 4;
      const minY = Math.min(y1, y2) - 4;
      const maxY = Math.max(y1, y2) + 4;

      const selected = new Set<string>();
      if (startSeqId) {
        selected.add(startSeqId);
      }

      for (const [seqId, el] of unitElementsRef.current.entries()) {
        const rect = el.getBoundingClientRect();
        const intersects =
          rect.right >= minX &&
          rect.left <= maxX &&
          rect.bottom >= minY &&
          rect.top <= maxY;
        if (intersects) {
          selected.add(seqId);
        }
      }

      // Only trigger React state update when selection set actually changes
      const prev = draggedSeqIdsRef.current;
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
        draggedSeqIdsRef.current = selected;
        setDragSelectedSeqIds(new Set(selected));
      }
    },
    [],
  );

  const resolveQuickNoteFromTarget = useCallback(
    (target: EventTarget | null, clientX: number, clientY: number): QuickNoteDraft | null => {
      if (isInteractiveTarget(target)) {
        return null;
      }
      const seqId = findSentenceSeqIdFromTarget(target);
      if (!seqId) {
        const el = target instanceof Element ? target.closest('[data-reflow-block-id]') : null;
        const block = el && blocks.find((b) => b.id === el.getAttribute('data-reflow-block-id'));
        if (block && block.block_type !== 'figure') {
          return {
            x: clientX,
            y: clientY,
            pageNum: block.page_num,
            blockId: block.id,
            sourceText: block.source_text,
          };
        }
        return null;
      }
      const sentence = sentenceMapRef.current.get(seqId);
      if (!sentence) {
        return null;
      }
      const selection = window.getSelection();
      const selectedText =
        selection &&
        !selection.isCollapsed &&
        selection.anchorNode &&
        scrollContainerRef.current?.contains(selection.anchorNode)
          ? selection.toString().trim()
          : '';
      return {
        x: clientX,
        y: clientY,
        pageNum: sentence.page_num,
        sourceText: selectedText || sentence.source_text,
        translatedText: sentence.translated_text ?? undefined,
        seqId: sentence.seq_id,
      };
    },
    [blocks],
  );

  const longPress = useLongPress<QuickNoteDraft | null>({
    disabled: mode === 'spotlight' || mode === 'scratch' || isDraggingGloss,
    onTrigger: ({ clientX, clientY, target, payload }) => {
      const draft = payload
        ? { ...payload, x: clientX, y: clientY }
        : resolveQuickNoteFromTarget(target, clientX, clientY);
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

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0 || isInteractiveTarget(e.target)) {
      return;
    }
    longPressTriggeredRef.current = false;
    const startSeqId = findSentenceSeqIdFromTarget(e.target);
    pointerDownRef.current = {
      active: true,
      x: e.clientX,
      y: e.clientY,
      startSeqId,
      pointerType: e.pointerType,
    };
    isDraggingRef.current = false;
    draggedSeqIdsRef.current = new Set();

    if (modeRef.current !== 'spotlight' && modeRef.current !== 'scratch') {
      longPress.start(e, null);
    }

    // iPad Touch & Apple Pencil: pressing in Mode 1/2 starts sweeping immediately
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

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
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
      const dx = cx - pointerDownRef.current.x;
      const dy = cy - pointerDownRef.current.y;
      const distance = Math.hypot(dx, dy);

      if (!isDraggingRef.current && distance > 6) {
        isDraggingRef.current = true;
        setIsDraggingGloss(true);
        // Cancel any pending single-click toggle when dragging for Mode 3
        if (clickTimerRef.current !== null) {
          window.clearTimeout(clickTimerRef.current);
          clickTimerRef.current = null;
          lastClickPosRef.current = null;
        }
        // Clear any stray native text selection so drag highlight stays crisp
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
          pointerDownRef.current.startSeqId,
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

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (longPressTriggeredRef.current) {
      longPressTriggeredRef.current = false;
      pointerDownRef.current.active = false;
      return;
    }
    const isTouchUp =
      e.pointerType === 'touch' ||
      (pointerDownRef.current.active && pointerDownRef.current.pointerType === 'touch');

    if (!pointerDownRef.current.active) {
      if (isTouchUp) {
        if (rafRef.current !== null) {
          window.cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
        lastPointerRef.current.inside = false;
        if (modeRef.current === 'spotlight') {
          clearAllSpotlightMasks();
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
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      lastPointerRef.current.inside = false;
      if (modeRef.current === 'spotlight') {
        clearAllSpotlightMasks();
      }
    }

    if (
      isTouchOrPen &&
      movedDist > 6 &&
      (modeRef.current === 'spotlight' || modeRef.current === 'scratch')
    ) {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (modeRef.current === 'spotlight') {
        clearAllSpotlightMasks();
      }
      return;
    }

    if (isDraggingRef.current) {
      isDraggingRef.current = false;
      setIsDraggingGloss(false);
      const selectedList = Array.from(draggedSeqIdsRef.current);
      draggedSeqIdsRef.current = new Set();
      setDragSelectedSeqIds(new Set());

      if (selectedList.length > 0) {
        void onRequestGloss(selectedList);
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

    // Explicit Mode 3 top-bar selection: single-clicking a sentence directly opens its gloss
    if (modeRef.current === 'gloss' && downState.startSeqId) {
      void onRequestGloss([downState.startSeqId]);
      return;
    }

    // Unified single-click vs double-click detection (230ms debounce window)
    const prevClick = lastClickPosRef.current;
    if (
      clickTimerRef.current !== null &&
      prevClick &&
      Math.hypot(upX - prevClick.x, upY - prevClick.y) <= 18
    ) {
      // Double click -> Toggle Mode 2 (Persistent Scratch-Off)
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
      lastClickPosRef.current = null;

      const nextMode: ReadingMode = modeRef.current === 'scratch' ? 'browse' : 'scratch';
      onModeChange(nextMode);
      if (nextMode === 'scratch') {
        clearAllSpotlightMasks();
      }
      return;
    }

    // First click -> wait 230ms to distinguish single click from double click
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
        clearAllSpotlightMasks();
      }
    }, 230);
  };

  const handleCanvasPointerCancel = (e: React.PointerEvent<HTMLDivElement>): void => {
    pointerDownRef.current.active = false;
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
      draggedSeqIdsRef.current = new Set();
      setDragSelectedSeqIds(new Set());
    }
    if (modeRef.current === 'spotlight') {
      clearAllSpotlightMasks();
    }
  };

  const handleCanvasPointerLeave = (): void => {
    lastPointerRef.current.inside = false;
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (isDraggingRef.current) {
      isDraggingRef.current = false;
      pointerDownRef.current.active = false;
      setIsDraggingGloss(false);
      const selectedList = Array.from(draggedSeqIdsRef.current);
      draggedSeqIdsRef.current = new Set();
      setDragSelectedSeqIds(new Set());
      if (selectedList.length > 0) {
        void onRequestGloss(selectedList);
      }
    }
    if (modeRef.current === 'spotlight') {
      clearAllSpotlightMasks();
    }
  };

  const handleCanvasContextMenu = (e: React.MouseEvent<HTMLDivElement>): void => {
    const draft = resolveQuickNoteFromTarget(e.target, e.clientX, e.clientY);
    if (!draft) {
      return;
    }
    e.preventDefault();
    onOpenQuickNote(draft);
  };

  // Group blocks by page and attach sentences per block
  const { pages, orphanSentences } = useMemo(() => {
    const sentencesByBlock = new Map<string, SentenceItem[]>();
    const blockIdSet = new Set(blocks.map((b) => b.id));
    const orphans: SentenceItem[] = [];

    for (const s of sentences) {
      if (!blockIdSet.has(s.block_id)) {
        orphans.push(s);
        continue;
      }
      const list = sentencesByBlock.get(s.block_id);
      if (list) {
        list.push(s);
      } else {
        sentencesByBlock.set(s.block_id, [s]);
      }
    }

    const pageMap = new Map<number, Array<{ block: BlockItem; blockSentences: SentenceItem[] }>>();
    const sortedBlocks = [...blocks].sort((a, b) =>
      a.page_num !== b.page_num ? a.page_num - b.page_num : a.block_index - b.block_index,
    );

    for (const block of sortedBlocks) {
      const entry = {
        block,
        blockSentences: sentencesByBlock.get(block.id) ?? [],
      };
      const existing = pageMap.get(block.page_num);
      if (existing) {
        existing.push(entry);
      } else {
        pageMap.set(block.page_num, [entry]);
      }
    }

    const orderedPages = Array.from(pageMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([pageNum, entries]) => ({
        pageNum, entries: flowEntries(entries, pageNum, pageSizes[String(pageNum)], references),
      }));

    return { pages: orderedPages, orphanSentences: orphans };
  }, [blocks, sentences, pageSizes, references]);

  // Restore last reading page ONCE per paper when opened
  useEffect(() => {
    if (!paper) {
      restoredInitialPagePaperRef.current = null;
      lastReportedPageRef.current = null;
      return;
    }
    if (!referencesReady || jumpToPageRequest || pages.length === 0 || restoredInitialPagePaperRef.current === paper.id) {
      return;
    }
    lastReportedPageRef.current = initialPageNum && initialPageNum >= 1 ? initialPageNum : 1;
    if (!initialPageNum || initialPageNum <= 1) {
      restoredInitialPagePaperRef.current = paper.id;
      return;
    }
    const targetPage = Math.min(paper.page_count, initialPageNum);
    const rafId = window.requestAnimationFrame(() => {
      const container = scrollContainerRef.current;
      if (!container) {
        return;
      }
      const targetEl = container.querySelector<HTMLElement>(
        `[data-reflow-page-num="${targetPage}"]`,
      );
      if (targetEl) {
        restoredInitialPagePaperRef.current = paper.id;
        targetEl.scrollIntoView({ behavior: 'instant', block: 'start' });
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [paper?.id, pages.length, initialPageNum, referencesReady]);

  // Empty Landing Hero when no paper is selected
  if (!paper) {
    return (
      <div className="reflow-scroll landing-stage">
        <div className="optics-hero-card">
          <div className="optics-hero-bg" aria-hidden="true" />
          <div className="optics-hero-content">
            <div className="hero-kicker">
              <img src="/assets/app-icon.webp" alt="PaperLens" className="hero-app-icon" />
              <span>PaperLens · 双层渐进式英文论文精读工作台</span>
            </div>
            <h1 className="hero-title">渐进式双层精读每一篇英文学术论文</h1>
            <p className="hero-subtitle">
              原生双视图（<strong>原版 PDF 坐标透视 A</strong> + <strong>句句精读重排 B</strong>），支持{' '}
              <strong>聚光灯透视</strong>、<strong>持久刮刮乐</strong> 与{' '}
              <strong>离线划句逐词直注</strong>；支持 Zotero 只读导入、API 直译与外部 AI 零成本接力，以及 iPad 离线精读。
            </p>

            <div className="hero-cta-row">
              <button
                type="button"
                className="btn-hero-primary"
                onClick={() => void onLoadSample()}
                disabled={isSampleLoading}
              >
                <Sparkles size={16} />
                {isSampleLoading ? '正在加载示例论文...' : '加载示例论文'}
              </button>
              <button type="button" className="btn-hero-secondary" onClick={onOpenUpload}>
                <Upload size={16} />
                上传本地英文 PDF
              </button>
            </div>

            <div className="hero-mode-grid">
              <div className="hero-mode-card">
                <div className="hero-mode-icon teal">
                  <MousePointerClick size={18} />
                </div>
                <h3>模式 1 · 聚光灯透视</h3>
                <p>单击画布开启。指针经过处即时透视中文译文、移开恢复英文，半径可精细缩至单字大小。</p>
              </div>
              <div className="hero-mode-card">
                <div className="hero-mode-icon amber">
                  <FileText size={18} />
                </div>
                <h3>模式 2 · 持久刮刮乐</h3>
                <p>双击画布开启。滑过即永久揭开中文译文并写入本地数据库，按 R 键随时一键复位。</p>
              </div>
              <div className="hero-mode-card">
                <div className="hero-mode-icon slate">
                  <Languages size={18} />
                </div>
                <h3>模式 3 · 划句逐词直注</h3>
                <p>长按拖选任意英文句子，行距平滑展开并在每个单词正下方对齐学术语境中文词义。</p>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const ratio = (box: number[], page: number) => {
    const size = pageSizes[String(page)];
    return size ? ((box[2]! - box[0]!) * size.width) / ((box[3]! - box[1]!) * size.height) : undefined;
  };
  const renderEntry = ({ block, blockSentences, equation, fragments, figure }: FlowEntry): React.ReactNode => {
    const pageNum = block.page_num;
    if (equation && fragments && equation.crop_url) {
      const pin = toPinnedReferenceItem({ kind:'equation', item:equation });
      return <section key={equation.id} className="pl-equation">
        <div className="pl-actions" data-no-canvas-pointer="true">
          <b>{equation.display_label}</b>
          <div className="pl-inline">
            <button className="pl-small" onClick={() => onAskEquation(equation)}>问公式</button>
            <button className="pl-small" onClick={() => onTogglePinReference?.(pin)}>
              <Pin size={12}/>{pinnedIds?.has(pin.id) ? '已钉住' : '钉住对照'}
            </button>
          </div>
        </div>
        <button type="button" className="pl-eq-image pl-longpress-surface" title="点击放大原式，长按或右键速记"
          onPointerDown={e => {
            if (modeRef.current !== 'spotlight' && modeRef.current !== 'scratch') {
              longPress.start(e, {
                x: e.clientX,
                y: e.clientY,
                pageNum,
                sourceText: equation.text,
                equation,
                blockId: block.id,
              });
            }
          }}
          onContextMenu={e => { e.preventDefault(); e.stopPropagation(); onOpenQuickNote({
            x:e.clientX, y:e.clientY, pageNum, sourceText:equation.text, equation, blockId:block.id,
          }); }}
          onClick={() => setZoomedFigure({ url:equation.crop_url!, caption:equation.display_label })}>
          <img src={equation.crop_url} alt={equation.display_label} loading="lazy"
            style={{ aspectRatio:equation.bbox ? ratio(equation.bbox,pageNum) : undefined }}/>
        </button>
        <details>
          <summary data-no-canvas-pointer="true">查看提取的公式文本</summary>
          {fragments.map(renderEntry)}
        </details>
      </section>;
    }
    if (block.block_type === 'figure') {
      const pinItem = figure ? toPinnedReferenceItem({ kind:'figure', item:figure }) :
        buildPinnedItemForFigureBlock(block, blockSentences, references);
      const imageUrl = figure?.crop_url || block.image_url;
      const isPinned = Boolean(pinnedIds?.has(pinItem.id));
      return (
        <figure
          key={block.id}
          className="figure-card figure-card-pin-wrap"
          data-reflow-block-id={block.id}
          data-no-canvas-pointer="true"
        >
          {onTogglePinReference && (
            <button
              type="button"
              className={`figure-pin-btn ${isPinned ? 'is-pinned' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                onTogglePinReference(pinItem);
              }}
              title={isPinned ? '取消钉住对照' : '钉住图表以便跨页对照'}
            >
              <Pin size={12} />
              {isPinned ? '已钉住' : '钉住对照'}
            </button>
          )}
          {imageUrl && (
            <div
              className="figure-image-frame"
              onClick={() =>
                setZoomedFigure({
                  url: imageUrl,
                  caption: figure?.caption || block.source_text || `Figure (Page ${block.page_num})`,
                })
              }
            >
              <img
                src={imageUrl}
                alt={figure?.display_label || block.source_text || `论文插图 第 ${block.page_num} 页`}
                style={{ aspectRatio: figure?.bbox ? ratio(figure.bbox,pageNum)
                  : Math.max(1,block.bbox[2]-block.bbox[0]) / Math.max(1,block.bbox[3]-block.bbox[1]) }}
                loading="lazy"
              />
              <span className="figure-zoom-hint">
                <Maximize2 size={13} />
                点击放大原图
              </span>
            </div>
          )}
          {blockSentences.length > 0 ? (
            <figcaption className="figure-caption-sentences">
              {blockSentences.map((sentence) => (
                <SentenceUnit
                  key={sentence.seq_id}
                  sentence={sentence}
                  blockType="figure"
                  isDragSelected={dragSelectedSeqIds.has(sentence.seq_id)}
                  isGlossOpen={expandedGlossSeqIds.has(sentence.seq_id)}
                  isGlossLoading={loadingGlossSeqIds.has(sentence.seq_id)}
                  references={references}
                  onHoverReference={onHoverReference}
                  onLeaveReference={onLeaveReference}
                  onClickReference={onClickReference}
                  registerUnitEl={registerUnitEl}
                  registerCoverEl={registerCoverEl}
                  onToggleReveal={onToggleSingleReveal}
                  onEditTranslation={onEditTranslation}
                  onOpenGloss={(seqId) => onRequestGloss([seqId])}
                  onCloseGloss={onCloseGloss}
                  onSaveGlossTokens={onSaveGlossTokens}
                  onRefreshGloss={onRefreshGloss}
                  onAddToNotes={onAddToNotes}
                  onOpenQuickNote={onOpenQuickNote}
                />
              ))}
            </figcaption>
          ) : block.source_text ? (
            <figcaption className="figure-caption-plain">
              {figure?.display_label || block.source_text}
            </figcaption>
          ) : null}
        </figure>
      );
    }

    if (block.id.startsWith('plx-formula-') || block.id.startsWith('plx-table-')) {
      const formula = block.id.startsWith('plx-formula-');
      return <section key={block.id} className="pl-supplement" data-reflow-block-id={block.id}
        data-seq-id={blockSentences[0]?.seq_id}>
        <small>补充解析 · {formula ? '公式' : '表格'} · P.{pageNum}</small>
        <React.Suspense fallback={<div className="pl-pre">{block.source_text}</div>}>
          <MathContent kind={formula ? 'formula' : 'table'} text={block.source_text}/>
        </React.Suspense>
        <details data-no-canvas-pointer="true"><summary>查看源文本</summary>
          <div className="pl-pre">{block.source_text}</div></details>
      </section>;
    }
    if (block.block_type === 'heading' && blockSentences.length === 0) {
      return (
        <h2
          key={block.id}
          className="paper-section-heading"
          data-reflow-block-id={block.id}
        >
          {block.source_text}
        </h2>
      );
    }

    if (blockSentences.length === 0 && block.source_text.trim()) {
      return (
        <div
          key={block.id}
          className={`paper-plain-block block-kind-${block.block_type}`}
          data-reflow-block-id={block.id}
        >
          {block.source_text}
        </div>
      );
    }

    return (
      <div
        key={block.id}
        className={`paper-paragraph-block block-kind-${block.block_type}${block.id.startsWith('plx-') ? ' pl-supplement' : ''}`}
        data-reflow-block-id={block.id}
      >
        {block.id.startsWith('plx-text-') && <small>补充解析 · 正文 · P.{pageNum}</small>}
        {blockSentences.map((sentence) => (
          <SentenceUnit
            key={sentence.seq_id}
            sentence={sentence}
            blockType={block.block_type}
            isDragSelected={dragSelectedSeqIds.has(sentence.seq_id)}
            isGlossOpen={expandedGlossSeqIds.has(sentence.seq_id)}
            isGlossLoading={loadingGlossSeqIds.has(sentence.seq_id)}
            references={references}
            onHoverReference={onHoverReference}
            onLeaveReference={onLeaveReference}
            onClickReference={onClickReference}
            registerUnitEl={registerUnitEl}
            registerCoverEl={registerCoverEl}
            onToggleReveal={onToggleSingleReveal}
            onEditTranslation={onEditTranslation}
            onOpenGloss={(seqId) => onRequestGloss([seqId])}
            onCloseGloss={onCloseGloss}
            onSaveGlossTokens={onSaveGlossTokens}
            onRefreshGloss={onRefreshGloss}
            onAddToNotes={onAddToNotes}
            onOpenQuickNote={onOpenQuickNote}
          />
        ))}
      </div>
    );
  };

  const untranslatedCount = Math.max(0, paper.total_sentences - paper.translated_sentences);

  return (
    <div
      ref={scrollContainerRef}
      className={[
        'reflow-scroll',
        `reading-mode-${mode}`,
        isDraggingGloss ? 'is-dragging-gloss' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      onPointerDown={handleCanvasPointerDown}
      onPointerMove={handleCanvasPointerMove}
      onPointerUp={handleCanvasPointerUp}
      onPointerCancel={handleCanvasPointerCancel}
      onPointerLeave={handleCanvasPointerLeave}
      onContextMenu={handleCanvasContextMenu}
    >
      {/* Borderless Annular Misty Veil Ring for Mode 1 Spotlight */}
      <div ref={veilRingRef} className="spotlight-veil-ring" aria-hidden="true" />

      {/* Floating Drag Selection Pill for Mode 3 */}
      {isDraggingGloss && dragSelectedSeqIds.size > 0 && (
        <div className="drag-selection-toast" role="status">
          <Languages size={14} />
          松开鼠标即为选中的 {dragSelectedSeqIds.size} 句展开逐词直注
        </div>
      )}

      <article className="paper-sheet">
        {/* Paper Editorial Header */}
        <header className="paper-sheet-header" data-no-canvas-pointer="true">
          <div className="paper-header-top">
            <span className="paper-badge">视图 B · 句句精读重排</span>
            <span className="paper-meta-chip">{paper.page_count} 页</span>
            <span className="paper-meta-chip">
              已译 {paper.translated_sentences}/{paper.total_sentences} 句
            </span>
            <span className="paper-meta-chip">
              已刮开 {paper.revealed_sentences} 句
            </span>
          </div>
          <h1 className="paper-sheet-title">{paper.title}</h1>
          <div className="paper-sheet-subtitle">
            <span>源文件：{paper.filename}</span>
            <span className="gesture-tip">
              点句子编号展开操作 · 单击聚光灯 · 双击持久刮开 · 拖选词注 · 右键提问或速记 · R 复位
            </span>
          </div>

          {untranslatedCount > 0 && (
            <div className="translation-callout-banner">
              <div>
                <strong>
                  {paper.translated_sentences === 0
                    ? '本文尚未导入中文译文'
                    : `还有 ${untranslatedCount} 句尚未翻译`}
                </strong>
                <span>
                  导入中文译文后，即可在当前页面使用「模式 1 聚光灯」与「模式 2 持久刮开」；模式 3 逐词直注已可随时离线使用。
                </span>
              </div>
              <button
                type="button"
                className="btn-primary-sm"
                onClick={onOpenTranslationModal}
              >
                打开翻译
              </button>
            </div>
          )}
        </header>

        {/* Rendered Paper Blocks grouped by page */}
        <div className={`paper-body ${mode !== 'spotlight' && mode !== 'scratch' ? 'pl-longpress-surface' : ''}`}>
          {pages.map(({ pageNum, entries }) => (
            <section
              key={`page-${pageNum}`}
              className="paper-page-section"
              data-reflow-page-num={pageNum}
            >
              <div className="page-divider" aria-label={`第 ${pageNum} 页`}>
                <span>PAGE {pageNum}</span>
              </div>

              {entries.map(renderEntry)}
            </section>
          ))}

          {orphanSentences.length > 0 && (
            <section className="paper-page-section">
              <div className="paper-paragraph-block block-kind-text">
                {orphanSentences.map((sentence) => (
                  <SentenceUnit
                    key={sentence.seq_id}
                    sentence={sentence}
                    blockType="text"
                    isDragSelected={dragSelectedSeqIds.has(sentence.seq_id)}
                    isGlossOpen={expandedGlossSeqIds.has(sentence.seq_id)}
                    isGlossLoading={loadingGlossSeqIds.has(sentence.seq_id)}
                    references={references}
                    onHoverReference={onHoverReference}
                    onLeaveReference={onLeaveReference}
                    onClickReference={onClickReference}
                    registerUnitEl={registerUnitEl}
                    registerCoverEl={registerCoverEl}
                    onToggleReveal={onToggleSingleReveal}
                    onEditTranslation={onEditTranslation}
                    onOpenGloss={(seqId) => onRequestGloss([seqId])}
                    onCloseGloss={onCloseGloss}
                    onSaveGlossTokens={onSaveGlossTokens}
                    onRefreshGloss={onRefreshGloss}
                    onAddToNotes={onAddToNotes}
                    onOpenQuickNote={onOpenQuickNote}
                  />
                ))}
              </div>
            </section>
          )}
        </div>
      </article>

      {/* Figure Zoom Lightbox */}
      {zoomedFigure && (
        <div
          className="modal-backdrop figure-lightbox-backdrop"
          data-no-canvas-pointer="true"
          onClick={() => setZoomedFigure(null)}
        >
          <div className="figure-lightbox-dialog" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="lightbox-close-btn"
              onClick={() => setZoomedFigure(null)}
              aria-label="关闭放大视图"
            >
              <X size={18} />
            </button>
            <img src={zoomedFigure.url} alt={zoomedFigure.caption} />
            {zoomedFigure.caption && <p>{zoomedFigure.caption}</p>}
          </div>
        </div>
      )}
      <LongPressRing state={longPress.ring} />
    </div>
  );
};
