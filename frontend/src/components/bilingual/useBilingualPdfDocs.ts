import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { getPaperSentenceRects } from '../../api/client';
import type {
  BilingualLayoutMode,
  BilingualPrefs,
  BlockItem,
  PageSize,
  SentenceRectItem,
} from '../../types/paper';
import { computePdfHorizontalCrop, type PageCropBox } from '../../utils/bilingualSync';
import { localPdfResources } from './bilingualLayoutPlan';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface UseBilingualPdfDocsParams {
  paperId: string;
  pageCount: number | undefined;
  pdfUrl: string;
  translatedPdfUrl: string | null;
  sentencesLength: number;
  blocks: BlockItem[];
  pageSizes: Record<string, PageSize>;
  prefs: BilingualPrefs;
  setPrefs: React.Dispatch<React.SetStateAction<BilingualPrefs>>;
  updatePrefs: (patch: Partial<BilingualPrefs>) => void;
  cropMargins: boolean | undefined;
  onToggleCropMargins?: () => void;
  zenMode: boolean;
  currentVisiblePage: number;
  pdfScrollRef: React.RefObject<HTMLDivElement | null>;
  transPdfScrollRef: React.RefObject<HTMLDivElement | null>;
}

export interface UseBilingualPdfDocsResult {
  originalPdf: PDFDocumentProxy | null;
  translatedPdf: PDFDocumentProxy | null;
  isLoadingPdf: boolean;
  pdfLoadError: string | null;
  hasMountedPdf: boolean;
  effectiveLayout: BilingualLayoutMode;
  fitWidth: boolean;
  setFitWidth: React.Dispatch<React.SetStateAction<boolean>>;
  manualZoom: number;
  setManualZoom: React.Dispatch<React.SetStateAction<number>>;
  sentenceRectsByPage: Record<number, SentenceRectItem[]>;
  requestPageSentenceRects: (pageNum: number) => void;
  clearSentenceRectsCache: () => void;
  docCrop: PageCropBox;
  pageCrops: ReturnType<typeof computePdfHorizontalCrop>['pageCrops'];
  effectiveCropMargins: boolean;
  isCropActive: boolean;
  computedScale: number;
  resolveOriginalPageScale: (pageSize: PageSize, cropBox?: PageCropBox) => number;
  translatedPdfScale: number;
  adjustZoom: (delta: number) => void;
  handleToggleCropMargins: () => void;
}

export function useBilingualPdfDocs({
  paperId,
  pageCount,
  pdfUrl,
  translatedPdfUrl,
  sentencesLength,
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
}: UseBilingualPdfDocsParams): UseBilingualPdfDocsResult {
  const [originalPdf, setOriginalPdf] = useState<PDFDocumentProxy | null>(null);
  const [translatedPdf, setTranslatedPdf] = useState<PDFDocumentProxy | null>(null);
  const [isLoadingPdf, setIsLoadingPdf] = useState(true);
  const [pdfLoadError, setPdfLoadError] = useState<string | null>(null);

  const [fitWidth, setFitWidth] = useState(true);
  const [manualZoom, setManualZoom] = useState(1.0);
  const [pdfPaneWidth, setPdfPaneWidth] = useState(520);
  const [transPdfPaneWidth, setTransPdfPaneWidth] = useState(520);
  const [sentenceRectsByPage, setSentenceRectsByPage] = useState<Record<number, SentenceRectItem[]>>(
    {},
  );

  const fetchingRectPagesRef = useRef<Set<number>>(new Set());
  const rectPaperIdRef = useRef<string>(paperId);
  rectPaperIdRef.current = paperId;

  const hasMountedPdf = Boolean(translatedPdfUrl && translatedPdf);
  const effectiveLayout: BilingualLayoutMode =
    prefs.layout === 'dual_pdf' && !hasMountedPdf ? 'pdf_split' : prefs.layout;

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

  const clearSentenceRectsCache = useCallback((): void => {
    setSentenceRectsByPage({});
    fetchingRectPagesRef.current.clear();
  }, []);

  // Clear sentence-rect cache if sentence count changes for the active paper
  useEffect(() => {
    setSentenceRectsByPage({});
    fetchingRectPagesRef.current.clear();
  }, [paperId, sentencesLength]);

  const requestPageSentenceRects = useCallback(
    (pageNum: number): void => {
      if (effectiveLayout !== 'pdf_split' || !pdfUrl || pageNum < 1) {
        return;
      }
      if (fetchingRectPagesRef.current.has(pageNum)) {
        return;
      }
      fetchingRectPagesRef.current.add(pageNum);
      const targetPaperId = paperId;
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
    [effectiveLayout, paperId, pdfUrl],
  );

  // Preload exact sentence rects for the currently visible page and its neighbors
  useEffect(() => {
    if (effectiveLayout !== 'pdf_split' || !pdfUrl) {
      return;
    }
    const maxPage = Math.max(1, originalPdf?.numPages ?? pageCount ?? 1);
    requestPageSentenceRects(currentVisiblePage);
    if (currentVisiblePage + 1 <= maxPage) {
      requestPageSentenceRects(currentVisiblePage + 1);
    }
    if (currentVisiblePage - 1 >= 1) {
      requestPageSentenceRects(currentVisiblePage - 1);
    }
  }, [effectiveLayout, pdfUrl, currentVisiblePage, originalPdf, pageCount, requestPageSentenceRects]);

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
  }, [effectiveLayout, prefs.splitRatio, prefs.swapSides, zenMode, pdfScrollRef]);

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
  }, [effectiveLayout, prefs.splitRatio, prefs.swapSides, zenMode, transPdfScrollRef]);

  const { docCrop, pageCrops } = useMemo(
    () => computePdfHorizontalCrop(blocks, pageSizes),
    [blocks, pageSizes],
  );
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
    setPrefs,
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

  const adjustZoom = useCallback(
    (delta: number): void => {
      const base = fitWidth ? computedScale : manualZoom;
      const next = Math.max(0.5, Math.min(2.8, Number((base + delta).toFixed(2))));
      setFitWidth(false);
      setManualZoom(next);
    },
    [fitWidth, computedScale, manualZoom],
  );

  const handleToggleCropMargins = useCallback((): void => {
    const nextCrop = !effectiveCropMargins;
    if (onToggleCropMargins) {
      onToggleCropMargins();
      updatePrefs({ cropMargins: nextCrop });
    } else {
      updatePrefs({ cropMargins: nextCrop });
    }
  }, [effectiveCropMargins, onToggleCropMargins, updatePrefs]);

  return {
    originalPdf,
    translatedPdf,
    isLoadingPdf,
    pdfLoadError,
    hasMountedPdf,
    effectiveLayout,
    fitWidth,
    setFitWidth,
    manualZoom,
    setManualZoom,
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
  };
}
