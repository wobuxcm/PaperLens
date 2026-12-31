import React, { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type {
  AskHistoryItem,
  HighlightItem,
  InkStrokeCreateInput,
  InkStrokeItem,
} from '../../research/api';
import { AskAnchorsLayer } from '../../research/AskAnchors';
import { PdfHighlightOverlay } from '../../research/Highlights';
import type { PageSize, PaperReferencesResponse } from '../../types/paper';
import type { PageCropBox } from '../../utils/bilingualSync';
import { PdfReferenceLayer, type ReferenceEvents } from '../PdfReferenceLayer';
import {
  InkPageOverlay,
  type InkActiveTool,
  type InkInputMode,
  type InkLassoActionPayload,
  type InkLassoActionType,
} from '../InkPageOverlay';
import { isRenderCancelledError } from './bilingualLayoutPlan';
import type { PdfBlockOverlay, PdfSentenceOverlay } from './bilingualTypes';

export interface BilingualPdfPageProps {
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
  pulsingHighlightId?: string | null;
  selectedHighlightId?: string | null;
  onSelectHighlight?: (highlight: HighlightItem, anchorRect: DOMRect) => void;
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

export const BilingualPdfPage: React.FC<BilingualPdfPageProps> = ({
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
  pulsingHighlightId = null,
  selectedHighlightId = null,
  onSelectHighlight,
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

  const isInkInteractive =
    paneKind === 'original' && inkVisible && inkTool !== 'off' && inkInputMode !== 'scroll_only';
  const suppressOverlayPointer = isInkInteractive;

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
            paneKind === 'original' && !suppressOverlayPointer ? 'pl-longpress-surface' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          style={{
            width: fullWidth,
            height: fullHeight,
            transform: cropOffsetX > 0 ? `translateX(-${cropOffsetX}px)` : undefined,
          }}
          onPointerDown={(e) => {
            if (paneKind === 'original' && !isInkInteractive && stageRef.current) {
              onLongPressStage?.(e, pageNum, stageRef.current);
            }
          }}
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

        {paneKind === 'original' && pageHighlights.length > 0 && (
          <PdfHighlightOverlay
            highlights={pageHighlights}
            pulsingHighlightId={pulsingHighlightId}
            selectedHighlightId={selectedHighlightId}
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
