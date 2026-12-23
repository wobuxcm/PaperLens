import React, { useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  Eye,
  EyeOff,
  Languages,
  Pencil,
  X,
} from 'lucide-react';
import type {
  BlockType,
  PaperReferencesResponse,
  QuickNoteDraft,
  ReferenceHoverPayload,
  SentenceItem,
  WordGlossToken,
} from '../types/paper';
import { hasAnyReferences, tokenizeReferenceSegments } from '../utils/referenceLinks';
import { WordGlossBar } from './WordGlossBar';

function formatConfidencePercent(confidence: number | null | undefined): number | null {
  if (typeof confidence !== 'number' || !Number.isFinite(confidence)) {
    return null;
  }
  const normalized = confidence <= 1 ? confidence * 100 : confidence;
  return Math.max(0, Math.min(100, Math.round(normalized)));
}

export interface SentenceUnitProps {
  sentence: SentenceItem;
  blockType: BlockType;
  isDragSelected: boolean;
  isGlossOpen: boolean;
  isGlossLoading: boolean;
  registerUnitEl: (seqId: string, el: HTMLDivElement | null) => void;
  registerCoverEl: (seqId: string, el: HTMLDivElement | null) => void;
  onToggleReveal: (seqId: string, nextRevealed: boolean) => Promise<void>;
  onEditTranslation: (seqId: string, translatedText: string) => Promise<void>;
  onOpenGloss: (seqId: string) => Promise<void>;
  onCloseGloss: (seqId: string) => void;
  onSaveGlossTokens: (seqId: string, tokens: WordGlossToken[]) => Promise<void>;
  onRefreshGloss: (seqId: string) => Promise<void>;
  onAddToNotes: (sentence: SentenceItem, includeGloss: boolean) => void;
  onOpenQuickNote: (draft: QuickNoteDraft) => void;
  references?: PaperReferencesResponse | null;
  onHoverReference?: (payload: ReferenceHoverPayload) => void;
  onLeaveReference?: () => void;
  onClickReference?: (payload: ReferenceHoverPayload) => void;
}

export const SentenceUnit: React.FC<SentenceUnitProps> = ({
  sentence,
  blockType,
  isDragSelected,
  isGlossOpen,
  isGlossLoading,
  registerUnitEl,
  registerCoverEl,
  onToggleReveal,
  onEditTranslation,
  onOpenGloss,
  onCloseGloss,
  onSaveGlossTokens,
  onRefreshGloss,
  onAddToNotes,
  onOpenQuickNote,
  references = null,
  onHoverReference,
  onLeaveReference,
  onClickReference,
}) => {
  const [isEditingTranslation, setIsEditingTranslation] = useState(false);
  const [draftTranslation, setDraftTranslation] = useState('');
  const [isSavingTranslation, setIsSavingTranslation] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const trigger = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => {
    if (!toolsOpen) return;
    const closeOutside = (e: PointerEvent) => {
      if (!(e.target instanceof Node) || !trigger.current?.closest('.sentence-unit')?.contains(e.target)) {
        setToolsOpen(false);
      }
    };
    const closeOnEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setToolsOpen(false);
        trigger.current?.blur();
      }
    };
    document.addEventListener('pointerdown', closeOutside, true);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [toolsOpen]);

  const hasTranslation = Boolean(sentence.translated_text && sentence.translated_text.trim().length > 0);
  const isRevealed = hasTranslation && sentence.is_revealed;
  const isLowConfidence = Boolean(sentence.low_confidence);
  const confidencePercent = formatConfidencePercent(sentence.alignment_confidence);
  const lowConfidenceTitle =
    confidencePercent !== null
      ? `对齐置信度：${confidencePercent}% · 无编号自动对齐置信度偏低，点击编辑微调保存后自动消除`
      : '无编号自动对齐置信度偏低，点击编辑微调保存后自动消除';

  const isInInteractiveReadingMode = (el: HTMLElement): boolean =>
    Boolean(el.closest('.reading-mode-spotlight, .reading-mode-scratch, .reading-mode-gloss'));

  const isInPointerLensMode = (el: HTMLElement): boolean =>
    Boolean(el.closest('.reading-mode-spotlight, .reading-mode-scratch'));

  const renderTextWithRefs = (text: string): React.ReactNode => {
    if (!text || !hasAnyReferences(references)) {
      return text;
    }
    if (!onHoverReference && !onClickReference) {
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
          data-ref-kind={seg.kind}
          data-ref-label={seg.label}
          role="button"
          tabIndex={0}
          onMouseEnter={(e) => {
            if (!onHoverReference || isInPointerLensMode(e.currentTarget)) {
              return;
            }
            const rect = e.currentTarget.getBoundingClientRect();
            onHoverReference({
              kind: seg.kind,
              label: seg.label,
              anchorX: rect.left + rect.width / 2,
              anchorY: rect.bottom,
            });
          }}
          onMouseLeave={() => {
            onLeaveReference?.();
          }}
          onPointerDown={(e) => {
            if (!isInInteractiveReadingMode(e.currentTarget)) {
              e.stopPropagation();
            }
          }}
          onDoubleClick={(e) => {
            if (!isInInteractiveReadingMode(e.currentTarget)) {
              e.stopPropagation();
            }
          }}
          onClick={(e) => {
            if (!onClickReference) {
              return;
            }
            const hasModifier = e.metaKey || e.ctrlKey || e.altKey;
            if (!hasModifier && isInInteractiveReadingMode(e.currentTarget)) {
              return;
            }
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
            if (!onClickReference) {
              return;
            }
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
  };

  const startEditingTranslation = (): void => {
    setDraftTranslation(sentence.translated_text ?? '');
    setIsEditingTranslation(true);
  };

  const commitTranslation = async (): Promise<void> => {
    if (isSavingTranslation) {
      return;
    }
    setIsSavingTranslation(true);
    try {
      await onEditTranslation(sentence.seq_id, draftTranslation.trim());
      setIsEditingTranslation(false);
    } finally {
      setIsSavingTranslation(false);
    }
  };

  if (isGlossOpen) {
    return (
      <div
        ref={(el) => registerUnitEl(sentence.seq_id, el)}
        className={`sentence-unit block-kind-${blockType} is-gloss-open ${isLowConfidence ? 'is-low-confidence' : ''}`.trim()}
        data-seq-id={sentence.seq_id}
        data-has-translation={String(hasTranslation)}
        data-revealed={String(isRevealed)}
        data-low-confidence={String(isLowConfidence)}
        data-gloss-open="true"
      >
        <WordGlossBar
          sentence={sentence}
          isLoading={isGlossLoading}
          onSaveTokens={onSaveGlossTokens}
          onRefreshGloss={onRefreshGloss}
          onAddToNotes={onAddToNotes}
          onClose={onCloseGloss}
        />
      </div>
    );
  }

  if (isEditingTranslation) {
    return (
      <div
        ref={(el) => registerUnitEl(sentence.seq_id, el)}
        className={`sentence-unit block-kind-${blockType} is-editing`}
        data-seq-id={sentence.seq_id}
        data-no-canvas-pointer="true"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="inline-edit-box">
          <div className="inline-edit-header">
            <span className="sentence-seq-chip active">{sentence.seq_id}</span>
            <span className="inline-edit-label">人工精校中文译文</span>
            {isLowConfidence && (
              <span className="low-confidence-edit-hint">
                自动对齐置信度偏低{confidencePercent !== null ? `（${confidencePercent}%）` : ''} · 保存后自动消除标黄
              </span>
            )}
          </div>
          <p className="inline-edit-source">{sentence.source_text}</p>
          <textarea
            className="inline-edit-textarea"
            rows={3}
            value={draftTranslation}
            onChange={(e) => setDraftTranslation(e.target.value)}
            placeholder="输入或修订本句的高精度中文译文..."
            autoFocus
          />
          <div className="inline-edit-actions">
            <button
              type="button"
              className="btn-secondary-sm"
              onClick={() => setIsEditingTranslation(false)}
              disabled={isSavingTranslation}
            >
              <X size={13} />
              取消
            </button>
            <button
              type="button"
              className="btn-primary-sm"
              onClick={() => void commitTranslation()}
              disabled={isSavingTranslation}
            >
              <Check size={13} />
              {isSavingTranslation ? '保存中...' : '保存译文'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={(el) => registerUnitEl(sentence.seq_id, el)}
      className={[
        'sentence-unit',
        toolsOpen ? 'is-tools-open' : '',
        `block-kind-${blockType}`,
        hasTranslation ? 'has-translation' : 'no-translation',
        isRevealed ? 'is-revealed' : 'is-covered',
        isDragSelected ? 'is-drag-selected' : '',
        isLowConfidence ? 'is-low-confidence' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-seq-id={sentence.seq_id}
      data-has-translation={String(hasTranslation)}
      data-revealed={String(isRevealed)}
      data-drag-selected={String(isDragSelected)}
      data-low-confidence={String(isLowConfidence)}
      data-gloss-open="false"
    >
      <div className="sentence-gutter" data-no-canvas-pointer="true">
        <button type="button" ref={trigger} title="点击句子编号展开操作"
          aria-label={`${sentence.seq_id} 句子操作`} aria-expanded={toolsOpen}
          onPointerDown={e => e.stopPropagation()} onPointerUp={e => e.stopPropagation()}
          onClick={e => {
            e.stopPropagation();
            if (isInPointerLensMode(e.currentTarget)) return;
            if (toolsOpen) e.currentTarget.blur();
            setToolsOpen(!toolsOpen);
          }}
          className={`sentence-seq-chip ${isRevealed ? 'revealed' : ''} ${isLowConfidence ? 'low-confidence' : ''}`.trim()}
        >
          {sentence.seq_id}
        </button>
      </div>

      <div className="sentence-body-col">
        {isLowConfidence && (
          <div
            className="sentence-confidence-bar"
            data-no-canvas-pointer="true"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="low-confidence-badge"
              title={lowConfidenceTitle}
              onClick={startEditingTranslation}
            >
              <AlertTriangle size={11} />
              <span>低置信度 · 待校对</span>
              {confidencePercent !== null && (
                <span className="low-confidence-score">{confidencePercent}%</span>
              )}
              <Pencil size={10} className="low-confidence-edit-icon" />
            </button>
          </div>
        )}

        <div className="sentence-dual-grid">
          {/* Base / Under Layer: Chinese translation aligned 1-to-1 */}
          <div
            className={`sentence-layer sentence-layer-zh ${hasTranslation ? 'translated' : 'untranslated'}`}
            aria-hidden={!isRevealed}
            inert={!isRevealed}
          >
            {hasTranslation ? (
              <span className="sentence-text-zh">
                {isRevealed ? renderTextWithRefs(sentence.translated_text ?? '') : sentence.translated_text}
              </span>
            ) : (
              <span className="sentence-placeholder-zh">
                尚未导入译文 · 请点击顶部「翻译」生成/导入译文，或点击铅笔手动录入
              </span>
            )}
          </div>

          {/* Top / Cover Layer: Opaque warm-paper English covering Chinese until revealed or spotlighted */}
          <div
            ref={(el) => registerCoverEl(sentence.seq_id, el)}
            aria-hidden={isRevealed}
            inert={isRevealed}
            className={`sentence-layer sentence-layer-en ${isRevealed ? 'is-scratched' : ''}`}
          >
            <span className="sentence-text-en">{isRevealed ? sentence.source_text : renderTextWithRefs(sentence.source_text)}</span>
          </div>
        </div>
      </div>

      {/* Subtle hover actions - stopPropagation prevents accidental Mode 1/2 toggle */}
      <div
        className="sentence-actions"
        data-no-canvas-pointer="true"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => { e.stopPropagation(); setToolsOpen(false); }}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        {hasTranslation && (
          <button
            type="button"
            className="sentence-icon-btn"
            title={isRevealed ? '盖回英文原文' : '揭开中文译文'}
            onClick={() => void onToggleReveal(sentence.seq_id, !isRevealed)}
          >
            {isRevealed ? <EyeOff size={13} /> : <Eye size={13} />}
          </button>
        )}
        <button
          type="button"
          className="sentence-icon-btn"
          title="模式 3：逐词直注"
          onClick={() => void onOpenGloss(sentence.seq_id)}
        >
          <Languages size={13} />
        </button>
        <button
          type="button"
          className="sentence-icon-btn"
          title="编辑本句中文译文"
          onClick={startEditingTranslation}
        >
          <Pencil size={13} />
        </button>
        <button
          type="button"
          className="sentence-icon-btn"
          title="速记到笔记（支持标签与 AI 提炼）"
          onClick={(e) =>
            onOpenQuickNote({
              x: e.clientX,
              y: e.clientY,
              pageNum: sentence.page_num,
              sourceText: sentence.source_text,
              translatedText: sentence.translated_text ?? undefined,
              seqId: sentence.seq_id,
            })
          }
        >
          <BookmarkPlus size={13} />
        </button>
      </div>
    </div>
  );
};
