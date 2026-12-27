import React, { useEffect, useRef, useState } from 'react';
import { BookmarkPlus, Loader2, MessageCircleQuestion, ScanLine, Search, Sparkles, X } from 'lucide-react';
import type { NoteCategory, QuickNoteDraft } from '../types/paper';
import { NOTE_CATEGORIES } from '../utils/noteCards';

interface QuickNotePopoverProps {
  draft: QuickNoteDraft;
  hasApiAvailable: boolean;
  isAiSummarizing: boolean;
  onSaveManual: (category: NoteCategory, thought: string, includeCrop: boolean) => Promise<void>;
  onSaveAiDigest: (category: NoteCategory, thought: string, includeCrop: boolean) => Promise<void>;
  onClose: () => void;
  onResearch: (type: 'ask' | 'definition' | 'recognition') => void;
}

const POPOVER_EST_WIDTH = 368;
const POPOVER_EST_HEIGHT = 362;

export const QuickNotePopover: React.FC<QuickNotePopoverProps> = ({
  draft,
  hasApiAvailable,
  isAiSummarizing,
  onSaveManual,
  onSaveAiDigest,
  onClose,
  onResearch,
}) => {
  const [category, setCategory] = useState<NoteCategory>('quote');
  const [thought, setThought] = useState('');
  const [includeCrop, setIncludeCrop] = useState(() => Boolean(draft.cropUrl));
  const [isSaving, setIsSaving] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setCategory('quote');
    setThought('');
    setIncludeCrop(Boolean(draft.cropUrl));
    setIsSaving(false);
    const focusTimer = window.setTimeout(() => {
      textareaRef.current?.focus();
    }, 10);
    return () => window.clearTimeout(focusTimer);
  }, [draft]);

  useEffect(() => {
    const handleOutsidePointerDown = (e: PointerEvent): void => {
      if (isAiSummarizing || isSaving) {
        return;
      }
      if (popoverRef.current && e.target instanceof Node && !popoverRef.current.contains(e.target)) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !isAiSummarizing && !isSaving) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('pointerdown', handleOutsidePointerDown, true);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', handleOutsidePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [isAiSummarizing, isSaving, onClose]);

  const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const viewportH = typeof window !== 'undefined' ? window.innerHeight : 800;
  const estHeight = draft.cropUrl ? 430 : POPOVER_EST_HEIGHT;
  const left = Math.max(12, Math.min(draft.x + 8, viewportW - POPOVER_EST_WIDTH - 12));
  const top = Math.max(12, Math.min(draft.y + 8, viewportH - estHeight - 12));

  const cleanSource = draft.sourceText.replace(/\s+/g, ' ').trim();
  const cleanTrans = (draft.translatedText ?? '').replace(/\s+/g, ' ').trim();
  const hasCrop = Boolean(draft.cropUrl);
  const showResearchTools = draft.source !== 'lasso';
  const busy = isSaving || isAiSummarizing;
  const canManualSave = Boolean(thought.trim() || cleanSource || (hasCrop && includeCrop));

  const triggerManualSave = async (): Promise<void> => {
    if (busy || !canManualSave) {
      return;
    }
    setIsSaving(true);
    try {
      await onSaveManual(category, thought.trim(), hasCrop && includeCrop);
    } finally {
      setIsSaving(false);
    }
  };

  const triggerAiDigest = async (): Promise<void> => {
    if (busy || !hasApiAvailable || !cleanSource) {
      return;
    }
    await onSaveAiDigest(category, thought.trim(), hasCrop && includeCrop);
  };

  return (
    <div
      ref={popoverRef}
      className="quick-note-popover"
      role="dialog"
      aria-label={`速记 · P.${draft.pageNum}`}
      data-no-canvas-pointer="true"
      style={{ left, top }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      <div className="quick-note-head">
        <div className="quick-note-title">
          <BookmarkPlus size={14} />
          <span>速记 · P.{draft.pageNum}</span>
          {draft.seqId && <span className="quick-note-seq">{draft.seqId}</span>}
        </div>
        <button
          type="button"
          className="icon-close-sm"
          onClick={onClose}
          disabled={busy}
          aria-label="关闭速记弹窗"
          title="关闭 (Esc)"
        >
          <X size={14} />
        </button>
      </div>

      {showResearchTools && (
        <div className="pl-note-tools">
          <button type="button" disabled={busy} onClick={() => onResearch('ask')}><MessageCircleQuestion size={14}/>问论文</button>
          <button type="button" disabled={busy} onClick={() => onResearch('definition')}><Search size={14}/>符号溯源</button>
          <button type="button" disabled={busy} onClick={() => onResearch('recognition')}><ScanLine size={14}/>框选解析</button>
        </div>
      )}
      {hasCrop && draft.cropUrl && (
        <div className="quick-note-crop-section">
          <label className="quick-note-crop-toggle">
            <input
              type="checkbox"
              checked={includeCrop}
              disabled={busy}
              onChange={(e) => setIncludeCrop(e.target.checked)}
            />
            <span>附带选区裁图（P.{draft.pageNum}）</span>
          </label>
          {includeCrop && (
            <img
              className="quick-note-crop-thumb"
              src={draft.cropUrl}
              alt={`第 ${draft.pageNum} 页圈选裁图预览`}
            />
          )}
        </div>
      )}
      {cleanSource ? (
        <div className="quick-note-preview">
          <p className="quick-note-preview-en" title={cleanSource}>
            {cleanSource}
          </p>
          {cleanTrans && (
            <p className="quick-note-preview-zh" title={cleanTrans}>
              {cleanTrans}
            </p>
          )}
        </div>
      ) : !(hasCrop && includeCrop) ? (
        <div className="quick-note-preview empty">
          <span>记录一条关联到第 {draft.pageNum} 页的灵感或批注</span>
        </div>
      ) : null}

      <div className="note-tag-row" role="radiogroup" aria-label="选择笔记标签">
        {NOTE_CATEGORIES.map((item) => (
          <button
            key={item.key}
            type="button"
            role="radio"
            aria-checked={category === item.key}
            className={`note-tag-pill cat-${item.key} ${category === item.key ? 'active' : ''}`}
            disabled={busy}
            onClick={() => setCategory(item.key)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <textarea
        ref={textareaRef}
        className="quick-note-input"
        rows={2}
        value={thought}
        disabled={busy}
        onChange={(e) => setThought(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void triggerManualSave();
          }
        }}
        placeholder="写一句想法或结论（选填，Enter 直接保存）..."
      />

      <div className="quick-note-actions">
        {hasApiAvailable && cleanSource && (
          <button
            type="button"
            className="btn-quick-ai"
            disabled={busy}
            onClick={() => void triggerAiDigest()}
            title="调用 AI 将选中段落提炼为 1-3 条精简中文要点并自动归档"
          >
            {isAiSummarizing ? (
              <Loader2 size={13} className="spin" />
            ) : (
              <Sparkles size={13} />
            )}
            {isAiSummarizing ? 'AI 提炼中...' : 'AI 提炼并记入'}
          </button>
        )}

        <button
          type="button"
          className="btn-primary-sm quick-note-save-btn"
          disabled={busy || !canManualSave}
          onClick={() => void triggerManualSave()}
        >
          {isSaving ? <Loader2 size={13} className="spin" /> : <BookmarkPlus size={13} />}
          记入笔记
        </button>
      </div>
    </div>
  );
};
