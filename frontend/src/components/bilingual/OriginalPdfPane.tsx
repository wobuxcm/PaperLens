import React from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { AlertCircle, Loader2 } from 'lucide-react';
import type {
  AskHistoryItem,
  HighlightItem,
  InkStrokeCreateInput,
  InkStrokeItem,
} from '../../research/api';
import type {
  BilingualLayoutMode,
  EquationRefItem,
  PageSize,
  PaperReferencesResponse,
  QuickNoteDraft,
  SentenceItem,
} from '../../types/paper';
import type { PageCropBox } from '../../utils/bilingualSync';
import type { ReferenceEvents } from '../PdfReferenceLayer';
import type {
  InkActiveTool,
  InkInputMode,
  InkLassoActionPayload,
  InkLassoActionType,
} from '../InkPageOverlay';
import { BilingualPdfPage } from './BilingualPdfPage';
import type {
  BilingualLongPressPayload,
  PdfBlockOverlay,
  PdfSentenceOverlay,
} from './bilingualTypes';

export interface OriginalPdfPaneProps {
  paperId: string;
  flexGrow: number;
  currentVisiblePage: number;
  pageNumbers: number[];
  pdfScrollRef: React.RefObject<HTMLDivElement | null>;
  onScroll: () => void;
  onClearOnBlankClick: (e: React.MouseEvent<HTMLDivElement>) => void;
  isLoadingPdf: boolean;
  pdfLoadError: string | null;
  originalPdf: PDFDocumentProxy | null;
  pageSizes: Record<string, PageSize>;
  isCropActive: boolean;
  pageCrops: Record<number, PageCropBox>;
  resolveOriginalPageScale: (pageSize: PageSize, cropBox?: PageCropBox) => number;
  effectiveLayout: BilingualLayoutMode;
  overlayBlocksByPage: Map<number, PdfBlockOverlay[]>;
  sentenceOverlaysByPage: Map<number, PdfSentenceOverlay[]>;
  hoveredBlockId: string | null;
  activeBlockId: string | null;
  pulsingBlockId: string | null;
  hoveredSeqId: string | null;
  activeSeqId: string | null;
  pulsingSeqId: string | null;
  references: PaperReferencesResponse | null;
  referenceEvents: ReferenceEvents;
  highlightsByPage: Map<number, HighlightItem[]>;
  pulsingHighlightId: string | null;
  selectedHighlightId: string | null;
  onSelectHighlight: (highlight: HighlightItem, anchorRect: DOMRect) => void;
  askHistoryByPage: Map<number, AskHistoryItem[]>;
  askInkActive: boolean;
  onOpenAskHistoryItem?: (item: AskHistoryItem) => void;
  onDeleteAskHistoryItem?: (item: AskHistoryItem) => void;
  pdfInkByPage: Map<number, InkStrokeItem[]>;
  inkTool: InkActiveTool;
  activeInkStyle: { color: string; width: number; opacity: number };
  inkInputMode: InkInputMode;
  penScrollHold: boolean;
  inkStraightenHighlighter: boolean;
  inkVisible: boolean;
  onCommitInkStroke?: (stroke: InkStrokeCreateInput) => void;
  onDeleteInkStroke?: (strokeId: string) => void;
  onLassoAction: (action: InkLassoActionType, payload: InkLassoActionPayload) => void;
  onInkTouchFallbackHint?: () => void;
  onPenScrollGesture?: () => void;
  pdfPageElsRef: React.MutableRefObject<Map<number, HTMLDivElement>>;
  pdfBlockElsRef: React.MutableRefObject<Map<string, HTMLDivElement>>;
  pdfSeqElsRef: React.MutableRefObject<Map<string, HTMLDivElement>>;
  requestPageSentenceRects: (pageNum: number) => void;
  onHoverBlock: (blockId: string | null) => void;
  onClickBlock: (blockId: string, pageNum: number) => void;
  onHoverSentence: (seqId: string | null) => void;
  onClickSentence: (seqId: string, blockId: string, pageNum: number) => void;
  findEquationAtStagePoint: (
    pageNum: number,
    stageEl: HTMLDivElement,
    clientX: number,
    clientY: number,
  ) => EquationRefItem | null;
  onOpenQuickNote: (draft: QuickNoteDraft) => void;
  openQuickNoteForBlock: (
    e: React.MouseEvent,
    pageNum: number,
    blockId: string,
    blockSentences: SentenceItem[],
    fallbackSource: string,
  ) => void;
  onStartLongPress: (
    e: React.PointerEvent<HTMLElement>,
    payload: BilingualLongPressPayload,
  ) => void;
}

export const OriginalPdfPane: React.FC<OriginalPdfPaneProps> = ({
  paperId,
  flexGrow,
  currentVisiblePage,
  pageNumbers,
  pdfScrollRef,
  onScroll,
  onClearOnBlankClick,
  isLoadingPdf,
  pdfLoadError,
  originalPdf,
  pageSizes,
  isCropActive,
  pageCrops,
  resolveOriginalPageScale,
  effectiveLayout,
  overlayBlocksByPage,
  sentenceOverlaysByPage,
  hoveredBlockId,
  activeBlockId,
  pulsingBlockId,
  hoveredSeqId,
  activeSeqId,
  pulsingSeqId,
  references,
  referenceEvents,
  highlightsByPage,
  pulsingHighlightId,
  selectedHighlightId,
  onSelectHighlight,
  askHistoryByPage,
  askInkActive,
  onOpenAskHistoryItem,
  onDeleteAskHistoryItem,
  pdfInkByPage,
  inkTool,
  activeInkStyle,
  inkInputMode,
  penScrollHold,
  inkStraightenHighlighter,
  inkVisible,
  onCommitInkStroke,
  onDeleteInkStroke,
  onLassoAction,
  onInkTouchFallbackHint,
  onPenScrollGesture,
  pdfPageElsRef,
  pdfBlockElsRef,
  pdfSeqElsRef,
  requestPageSentenceRects,
  onHoverBlock,
  onClickBlock,
  onHoverSentence,
  onClickSentence,
  findEquationAtStagePoint,
  onOpenQuickNote,
  openQuickNoteForBlock,
  onStartLongPress,
}) => (
  <div className="bi-pane bi-pane-pdf" style={{ flexGrow }}>
    <div className="bi-pane-header">
      <span className="bi-pane-lang-tag en">EN · 原版 PDF</span>
      <span className="bi-pane-meta">
        P.{currentVisiblePage} / {pageNumbers.length}
      </span>
    </div>
    <div
      ref={pdfScrollRef}
      className="bi-pane-scroll bi-pdf-scroll"
      onScroll={onScroll}
      onClick={onClearOnBlankClick}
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
                key={`bi-orig-${paperId}-${pageNum}`}
                paperId={paperId}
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
                pulsingHighlightId={pulsingHighlightId}
                selectedHighlightId={selectedHighlightId}
                onSelectHighlight={onSelectHighlight}
                pageAskHistory={askHistoryByPage.get(pageNum) ?? []}
                askInkActive={askInkActive}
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
                onLassoAction={onLassoAction}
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
                onHoverBlock={onHoverBlock}
                onClickBlock={onClickBlock}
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
                    onStartLongPress(e, {
                      kind: 'equation',
                      pageNum,
                      equation: eq,
                      blockId: item.block.id,
                    });
                    return;
                  }
                  onStartLongPress(e, {
                    kind: 'block',
                    pageNum,
                    blockId: item.block.id,
                    sentences: item.sentences,
                    fallbackSource: item.block.source_text,
                  });
                }}
                onHoverSentence={onHoverSentence}
                onClickSentence={onClickSentence}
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
                    onStartLongPress(e, {
                      kind: 'equation',
                      pageNum,
                      equation: eq,
                      blockId: item.blockId,
                    });
                    return;
                  }
                  onStartLongPress(e, {
                    kind: 'block',
                    pageNum,
                    blockId: item.blockId,
                    sentences: [item.sentence],
                    fallbackSource: item.sentence.source_text,
                  });
                }}
                onLongPressStage={(e, pNum, stageEl) => {
                  if (
                    e.target instanceof Element &&
                    e.target.closest('button, a, .pl-pdf-link')
                  ) {
                    return;
                  }
                  const eq = findEquationAtStagePoint(pNum, stageEl, e.clientX, e.clientY);
                  if (eq) {
                    onStartLongPress(e, {
                      kind: 'equation',
                      pageNum: pNum,
                      equation: eq,
                      blockId: eq.block_id ?? undefined,
                    });
                    return;
                  }
                  onStartLongPress(e, { kind: 'page', pageNum: pNum });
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
