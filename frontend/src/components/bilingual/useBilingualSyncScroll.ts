import { useCallback, useEffect, useRef } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type {
  BilingualLayoutMode,
  BilingualPrefs,
  PageJumpRequest,
  SentenceItem,
} from '../../types/paper';
import {
  buildDirectionalAnchors,
  buildMonotonicAnchors,
  getElementScrollTopOffset,
  mapScrollByAnchors,
  type RawBlockAnchor,
  type ScrollAnchor,
} from '../../utils/bilingualSync';
import type { FlowEntry } from '../../utils/reflowLayout';
import { scrollTarget } from '../../utils/scrollTarget';
import { isTypingTarget } from './bilingualLayoutPlan';

export interface BilingualScrollDomRefs {
  pdfScrollRef: React.RefObject<HTMLDivElement | null>;
  zhScrollRef: React.RefObject<HTMLDivElement | null>;
  transPdfScrollRef: React.RefObject<HTMLDivElement | null>;
  rowScrollRef: React.RefObject<HTMLDivElement | null>;
  pdfPageElsRef: React.MutableRefObject<Map<number, HTMLDivElement>>;
  transPdfPageElsRef: React.MutableRefObject<Map<number, HTMLDivElement>>;
  zhPageElsRef: React.MutableRefObject<Map<number, HTMLDivElement>>;
  rowPageElsRef: React.MutableRefObject<Map<number, HTMLDivElement>>;
  pdfBlockElsRef: React.MutableRefObject<Map<string, HTMLDivElement>>;
  zhBlockElsRef: React.MutableRefObject<Map<string, HTMLElement>>;
  pdfSeqElsRef: React.MutableRefObject<Map<string, HTMLDivElement>>;
  zhSeqElsRef: React.MutableRefObject<Map<string, HTMLElement>>;
  rowBlockElsRef: React.MutableRefObject<Map<string, HTMLElement>>;
  rowSeqElsRef: React.MutableRefObject<Map<string, HTMLElement>>;
}

export interface UseBilingualSyncScrollParams {
  paperId: string;
  pdfUrl: string;
  initialPageNum?: number;
  jumpToPageRequest?: PageJumpRequest | null;
  focusedHighlight?: { id: string; pageNum: number; nonce: number } | null;
  effectiveLayout: BilingualLayoutMode;
  isLoadingPdf: boolean;
  originalPdf: PDFDocumentProxy | null;
  syncScroll: boolean;
  scratchpadOpen: boolean;
  pageNumbers: number[];
  pagesData: Array<{ pageNum: number; entries: FlowEntry[] }>;
  sentenceToBlockId: Map<string, string>;
  firstSeqIdByBlockId: Map<string, string>;
  orderedSentences: Array<{ sentence: SentenceItem; blockId: string; pageNum: number }>;
  foldNoise: boolean;
  expandedNoisePages: Set<number>;
  setExpandedNoisePages: React.Dispatch<React.SetStateAction<Set<number>>>;
  referencesExpanded: boolean;
  setReferencesExpanded: React.Dispatch<React.SetStateAction<boolean>>;
  isHeaderFooterSeq: (seqId: string) => boolean;
  isReferenceSeq: (seqId: string) => boolean;
  currentVisiblePage: number;
  setCurrentVisiblePage: React.Dispatch<React.SetStateAction<number>>;
  activeBlockId: string | null;
  setActiveBlockId: React.Dispatch<React.SetStateAction<string | null>>;
  setPulsingBlockId: React.Dispatch<React.SetStateAction<string | null>>;
  activeSeqId: string | null;
  setActiveSeqId: React.Dispatch<React.SetStateAction<string | null>>;
  setPulsingSeqId: React.Dispatch<React.SetStateAction<string | null>>;
  setPulsingHighlightId: React.Dispatch<React.SetStateAction<string | null>>;
  editingSeqId: string | null;
  hasSelectedHighlight: boolean;
  onCurrentPageChange?: (pageNum: number) => void;
  updatePrefs: (patch: Partial<BilingualPrefs>) => void;
  requestPageSentenceRects: (pageNum: number) => void;
  domRefs: BilingualScrollDomRefs;
}

export interface UseBilingualSyncScrollResult {
  reportVisiblePage: (pageNum: number) => void;
  triggerPulseBlock: (blockId: string) => void;
  triggerPulseSentence: (seqId: string, blockId?: string) => void;
  handlePaneScroll: (source: 'pdf' | 'zh' | 'trans_pdf') => void;
  handleRowScroll: () => void;
  clearActiveHighlight: () => void;
  handleClearOnBlankClick: (e: React.MouseEvent<HTMLDivElement>) => void;
  handleClickPdfBlock: (blockId: string, pageNum: number) => void;
  handleClickPdfSentence: (seqId: string, blockId: string, pageNum: number) => void;
  handleClickZhSentence: (seqId: string, blockId: string, pageNum: number, clickDetail?: number) => void;
  handleClickZhBlock: (blockId: string, pageNum: number) => void;
  resetLastReportedPage: (pageNum: number) => void;
}

export function useBilingualSyncScroll({
  paperId,
  pdfUrl,
  initialPageNum,
  jumpToPageRequest,
  focusedHighlight,
  effectiveLayout,
  isLoadingPdf,
  originalPdf,
  syncScroll,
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
  hasSelectedHighlight,
  onCurrentPageChange,
  updatePrefs,
  requestPageSentenceRects,
  domRefs,
}: UseBilingualSyncScrollParams): UseBilingualSyncScrollResult {
  const {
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
  } = domRefs;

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
  const syncScrollRef = useRef(syncScroll);
  syncScrollRef.current = syncScroll;
  const scratchpadOpenRef = useRef(scratchpadOpen);
  scratchpadOpenRef.current = scratchpadOpen;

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
  }, [paperId]);

  const resetLastReportedPage = useCallback((pageNum: number): void => {
    lastReportedPageRef.current = pageNum;
  }, []);

  const triggerPulseBlock = useCallback(
    (blockId: string): void => {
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
    },
    [setActiveBlockId, setActiveSeqId, setPulsingBlockId, setPulsingSeqId],
  );

  const triggerPulseSentence = useCallback(
    (seqId: string, blockId?: string): void => {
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
    },
    [setActiveBlockId, setActiveSeqId, setPulsingBlockId, setPulsingSeqId],
  );

  const reportVisiblePage = useCallback(
    (pageNum: number): void => {
      setCurrentVisiblePage((prev) => (prev === pageNum ? prev : pageNum));
      if (lastReportedPageRef.current !== pageNum) {
        lastReportedPageRef.current = pageNum;
        onCurrentPageChangeRef.current?.(pageNum);
      }
    },
    [setCurrentVisiblePage],
  );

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
  }, [
    pageNumbers,
    pagesData,
    pdfScrollRef,
    zhScrollRef,
    pdfPageElsRef,
    zhPageElsRef,
    pdfSeqElsRef,
    zhSeqElsRef,
    pdfBlockElsRef,
    zhBlockElsRef,
  ]);

  // Synchronized scroll handler for pdf_split and dual_pdf modes
  const handlePaneScroll = useCallback(
    (source: 'pdf' | 'zh' | 'trans_pdf'): void => {
      const now = performance.now();
      const lock = syncLockRef.current;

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
    [
      collectSplitAnchors,
      detectVisiblePageInContainer,
      effectiveLayout,
      pageNumbers,
      reportVisiblePage,
      pdfScrollRef,
      zhScrollRef,
      transPdfScrollRef,
      pdfPageElsRef,
      zhPageElsRef,
      transPdfPageElsRef,
    ],
  );

  // Track visible page in row_aligned mode
  const handleRowScroll = useCallback((): void => {
    const p = detectVisiblePageInContainer(rowScrollRef.current, rowPageElsRef.current);
    if (p !== null) {
      reportVisiblePage(p);
    }
  }, [detectVisiblePageInContainer, reportVisiblePage, rowScrollRef, rowPageElsRef]);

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
  }, [setActiveBlockId, setActiveSeqId, setPulsingBlockId, setPulsingSeqId]);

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
      setExpandedNoisePages,
      referencesExpanded,
      setReferencesExpanded,
      reportVisiblePage,
      scrollContainerToElement,
      triggerPulseBlock,
      triggerPulseSentence,
      zhSeqElsRef,
      zhBlockElsRef,
      zhPageElsRef,
      zhScrollRef,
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
      setExpandedNoisePages,
      referencesExpanded,
      setReferencesExpanded,
      reportVisiblePage,
      scrollContainerToElement,
      triggerPulseSentence,
      zhSeqElsRef,
      zhBlockElsRef,
      zhPageElsRef,
      zhScrollRef,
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
    [
      activeSeqId,
      clearActiveHighlight,
      reportVisiblePage,
      scrollContainerToElement,
      triggerPulseSentence,
      pdfSeqElsRef,
      pdfBlockElsRef,
      pdfPageElsRef,
      pdfScrollRef,
    ],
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
    [
      activeBlockId,
      activeSeqId,
      clearActiveHighlight,
      reportVisiblePage,
      scrollContainerToElement,
      triggerPulseBlock,
      pdfBlockElsRef,
      pdfPageElsRef,
      pdfScrollRef,
    ],
  );

  // Restore initial page once per paper
  useEffect(() => {
    if (restoredPaperIdRef.current === paperId || jumpToPageRequest) {
      return;
    }
    if (effectiveLayout !== 'row_aligned' && isLoadingPdf) {
      return;
    }
    restoredPaperIdRef.current = paperId;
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
    paperId,
    jumpToPageRequest,
    effectiveLayout,
    isLoadingPdf,
    initialPageNum,
    pageNumbers.length,
    reportVisiblePage,
    scrollContainerToElement,
    rowPageElsRef,
    pdfPageElsRef,
    zhPageElsRef,
    transPdfPageElsRef,
    pdfScrollRef,
    zhScrollRef,
    transPdfScrollRef,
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
  }, [
    effectiveLayout,
    pageNumbers.length,
    scrollContainerToElement,
    rowPageElsRef,
    pdfPageElsRef,
    zhPageElsRef,
    transPdfPageElsRef,
    pdfScrollRef,
    zhScrollRef,
    transPdfScrollRef,
  ]);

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
    setExpandedNoisePages,
    referencesExpanded,
    setReferencesExpanded,
    isHeaderFooterSeq,
    isReferenceSeq,
    rowSeqElsRef,
    rowBlockElsRef,
    rowPageElsRef,
    pdfSeqElsRef,
    pdfBlockElsRef,
    pdfPageElsRef,
    zhSeqElsRef,
    zhBlockElsRef,
    zhPageElsRef,
    transPdfPageElsRef,
    pdfScrollRef,
    zhScrollRef,
    transPdfScrollRef,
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
      if (editingSeqId !== null || hasSelectedHighlight) {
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
    hasSelectedHighlight,
    effectiveLayout,
    orderedSentences,
    triggerPulseSentence,
    reportVisiblePage,
    requestPageSentenceRects,
    scrollContainerToElement,
    pdfSeqElsRef,
    pdfBlockElsRef,
    pdfPageElsRef,
    zhSeqElsRef,
    zhBlockElsRef,
    zhPageElsRef,
    rowSeqElsRef,
    rowBlockElsRef,
    rowPageElsRef,
    pdfScrollRef,
    zhScrollRef,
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
    setPulsingHighlightId,
    pdfScrollRef,
    zhScrollRef,
    transPdfScrollRef,
    pdfPageElsRef,
    zhPageElsRef,
    transPdfPageElsRef,
  ]);

  return {
    reportVisiblePage,
    triggerPulseBlock,
    triggerPulseSentence,
    handlePaneScroll,
    handleRowScroll,
    clearActiveHighlight,
    handleClearOnBlankClick,
    handleClickPdfBlock,
    handleClickPdfSentence,
    handleClickZhSentence,
    handleClickZhBlock,
    resetLastReportedPage,
  };
}
