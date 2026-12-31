import React from 'react';
import { Check, Filter, Loader2, Pin, Wand2, X } from 'lucide-react';
import type {
  EquationRefItem,
  PageSize,
  PaperReferencesResponse,
  PinnedReferenceItem,
  QuickNoteDraft,
  SentenceItem,
} from '../../types/paper';
import { toPinnedReferenceItem } from '../../utils/referenceLinks';
import type { FlowEntry } from '../../utils/reflowLayout';
import type { BilingualLongPressPayload, PageSentenceStats } from './bilingualTypes';

export interface InlineSentenceEditorProps {
  sentence: SentenceItem;
  draftTranslation: string;
  isSavingTranslation: boolean;
  onChangeDraft: (value: string) => void;
  onCancel: () => void;
  onCommit: (seqId: string) => void;
}

export const InlineSentenceEditor: React.FC<InlineSentenceEditorProps> = ({
  sentence,
  draftTranslation,
  isSavingTranslation,
  onChangeDraft,
  onCancel,
  onCommit,
}) => (
  <div className="bi-inline-editor" onClick={(e) => e.stopPropagation()}>
    <div className="bi-inline-editor-head">
      <span className="sentence-seq-chip active">{sentence.seq_id}</span>
      <span>修订中文译文</span>
    </div>
    <textarea
      className="inline-edit-textarea"
      rows={3}
      value={draftTranslation}
      onChange={(e) => onChangeDraft(e.target.value)}
      placeholder="输入本句中文译文..."
      autoFocus
    />
    <div className="inline-edit-actions">
      <button
        type="button"
        className="btn-secondary-sm"
        onClick={onCancel}
        disabled={isSavingTranslation}
      >
        <X size={13} />
        取消
      </button>
      <button
        type="button"
        className="btn-primary-sm"
        onClick={() => onCommit(sentence.seq_id)}
        disabled={isSavingTranslation}
      >
        <Check size={13} />
        {isSavingTranslation ? '保存中...' : '保存'}
      </button>
    </div>
  </div>
);

export interface FigureOrEquationCardProps {
  entry: FlowEntry;
  pageNum: number;
  fullWidthSpan?: boolean;
  pinnedIds?: Set<string>;
  pageSizes: Record<string, PageSize>;
  references: PaperReferencesResponse | null;
  onTogglePinReference?: (item: PinnedReferenceItem) => void;
  onAskEquation: (equation: EquationRefItem) => void;
  onOpenQuickNote: (draft: QuickNoteDraft) => void;
  onStartLongPress: (
    e: React.PointerEvent<HTMLElement>,
    payload: BilingualLongPressPayload,
  ) => void;
  registerBlockEl: (blockId: string, el: HTMLElement | null) => void;
}

export const FigureOrEquationCard: React.FC<FigureOrEquationCardProps> = ({
  entry,
  pageNum,
  fullWidthSpan = false,
  pinnedIds,
  pageSizes,
  references,
  onTogglePinReference,
  onAskEquation,
  onOpenQuickNote,
  onStartLongPress,
  registerBlockEl,
}) => {
  if (entry.figure) {
    const fig = entry.figure;
    const pinItem = toPinnedReferenceItem({ kind: fig.kind, item: fig });
    const isPinned = Boolean(pinnedIds?.has(pinItem.id));
    const imgSrc = fig.crop_url ?? fig.image_url;
    return (
      <div
        ref={(el) => registerBlockEl(entry.block.id, el)}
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
        {imgSrc && (
          <img src={imgSrc} alt={fig.display_label} className="bi-media-img" loading="lazy" />
        )}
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
        ref={(el) => registerBlockEl(entry.block.id, el)}
        className={`bi-media-card bi-equation-card pl-longpress-surface ${fullWidthSpan ? 'bi-row-fullspan' : ''}`}
        onPointerDown={(e) => {
          if (e.target instanceof Element && e.target.closest('button')) {
            return;
          }
          onStartLongPress(e, {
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
          <img
            src={eq.crop_url}
            alt={eq.display_label}
            className="bi-media-img bi-eq-img"
            loading="lazy"
          />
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
      <div className={`bi-media-card ${fullWidthSpan ? 'bi-row-fullspan' : ''}`}>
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

export interface NoiseToggleBtnProps {
  hasAnyNoise: boolean;
  foldNoise: boolean;
  totalNoiseCount: number;
  onToggle: () => void;
}

export const NoiseToggleBtn: React.FC<NoiseToggleBtnProps> = ({
  hasAnyNoise,
  foldNoise,
  totalNoiseCount,
  onToggle,
}) => {
  if (!hasAnyNoise) {
    return null;
  }
  return (
    <button
      type="button"
      className={`bi-noise-toggle-btn ${foldNoise ? 'is-active' : ''}`}
      aria-pressed={foldNoise}
      onClick={onToggle}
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

export function formatPageStatsLabel(
  pStats: PageSentenceStats,
  hfCount: number,
  refCount: number,
  foldNoise: boolean,
): string {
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
}

export interface TranslatePageActionProps {
  pageNum: number;
  missingCount: number;
  isTranslationBusy: boolean;
  hasApiAvailable: boolean;
  onTranslatePages: (pageNums: number[] | null) => Promise<void>;
  onOpenTranslationModal: () => void;
}

export const TranslatePageAction: React.FC<TranslatePageActionProps> = ({
  pageNum,
  missingCount,
  isTranslationBusy,
  hasApiAvailable,
  onTranslatePages,
  onOpenTranslationModal,
}) => {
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
