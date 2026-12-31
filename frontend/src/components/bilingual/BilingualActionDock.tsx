import React from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  Languages,
  MessageCircleQuestion,
  Pencil,
  X,
} from 'lucide-react';
import type {
  BilingualLayoutMode,
  BlockItem,
  EquationRefItem,
  PageSize,
  PaperReferencesResponse,
  QuickNoteDraft,
  SentenceItem,
} from '../../types/paper';
import { computeBoxOverlapArea, formatConfidencePercent } from './bilingualLayoutPlan';

export interface BilingualActionDockProps {
  effectiveLayout: BilingualLayoutMode;
  editingSeqId: string | null;
  isInkActive: boolean;
  activeSeqId: string | null;
  activeBlockId: string | null;
  currentVisiblePage: number;
  sentenceBySeqId: Map<string, SentenceItem>;
  firstSeqIdByBlockId: Map<string, string>;
  blocks: BlockItem[];
  references: PaperReferencesResponse | null;
  pageSizes: Record<string, PageSize>;
  expandedGlossSeqIds: Set<string>;
  inkToolbarCollapsed: boolean;
  scratchpadOpen: boolean;
  onSetScratchpadOpen?: (open: boolean) => void;
  onRequestGloss: (seqIds: string[]) => Promise<void>;
  onCloseGloss: (seqId: string) => void;
  onStartEditSentence: (sentence: SentenceItem) => void;
  onOpenQuickNote: (draft: QuickNoteDraft) => void;
  onAskEquation: (equation: EquationRefItem) => void;
  onAskSentence?: (draft: QuickNoteDraft) => void;
  onClearActiveHighlight: () => void;
}

export const BilingualActionDock: React.FC<BilingualActionDockProps> = ({
  effectiveLayout,
  editingSeqId,
  isInkActive,
  activeSeqId,
  activeBlockId,
  currentVisiblePage,
  sentenceBySeqId,
  firstSeqIdByBlockId,
  blocks,
  references,
  pageSizes,
  expandedGlossSeqIds,
  inkToolbarCollapsed,
  scratchpadOpen,
  onSetScratchpadOpen,
  onRequestGloss,
  onCloseGloss,
  onStartEditSentence,
  onOpenQuickNote,
  onAskEquation,
  onAskSentence,
  onClearActiveHighlight,
}) => {
  if (effectiveLayout === 'dual_pdf' || editingSeqId !== null || isInkActive) {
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
  const isDockGlossOpen = dockSentence ? expandedGlossSeqIds.has(dockSentence.seq_id) : false;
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
          onClick={() => onStartEditSentence(dockSentence)}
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
            onStartEditSentence(dockSentence);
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
        title={
          matchedEq ? `向 AI 提问 ${matchedEq.display_label}` : '向 AI 提问本句公式、符号与推导'
        }
      >
        <MessageCircleQuestion size={13} />
        <span>问公式</span>
      </button>
      <span className="bi-dock-sep" aria-hidden="true" />
      <button
        type="button"
        className="bi-dock-btn bi-dock-close"
        onClick={onClearActiveHighlight}
        title="取消选中（Esc）"
        aria-label="取消选中"
      >
        <X size={13} />
      </button>
    </div>
  );
};
