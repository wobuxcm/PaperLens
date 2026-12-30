import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  Edit3,
  Loader2,
  MessageCircleQuestion,
  ScanLine,
  Search,
  Sigma,
  Sparkles,
  X,
} from 'lucide-react';
import type { ModelConfig } from '../research/api';
import type { NoteCategory, QuickNoteDraft } from '../types/paper';
import { detectGarbledFormulaText, normalizeRecognizedLatex } from '../utils/formulaDetect';
import { AcademicMarkdown, InlineRichText } from '../utils/markdown';
import { NOTE_CATEGORIES } from '../utils/noteCards';
import { insertTextAtCursor } from '../utils/voiceRecorder';
import { VoiceInputButton } from './VoiceInputButton';

export interface QuickNoteSaveOptions {
  includeSourceText: boolean;
  formulaLatex: string;
}

interface QuickNotePopoverProps {
  draft: QuickNoteDraft;
  hasApiAvailable: boolean;
  isAiSummarizing: boolean;
  auth?: ModelConfig | null;
  paperTitle?: string;
  onRecognizeFormula?: (useAnnotatedImage: boolean) => Promise<string>;
  onSaveManual: (
    category: NoteCategory,
    thought: string,
    includeCrop: boolean,
    options?: QuickNoteSaveOptions,
  ) => Promise<void>;
  onSaveAiDigest: (
    category: NoteCategory,
    thought: string,
    includeCrop: boolean,
    options?: QuickNoteSaveOptions,
  ) => Promise<void>;
  onClose: () => void;
  onResearch: (type: 'ask' | 'definition' | 'recognition') => void;
}

const POPOVER_EST_WIDTH = 388;
const POPOVER_EST_HEIGHT = 380;

export const QuickNotePopover: React.FC<QuickNotePopoverProps> = ({
  draft,
  hasApiAvailable,
  isAiSummarizing,
  auth = null,
  paperTitle,
  onRecognizeFormula,
  onSaveManual,
  onSaveAiDigest,
  onClose,
  onResearch,
}) => {
  const cleanSource = draft.sourceText.replace(/\s+/g, ' ').trim();
  const cleanTrans = (draft.translatedText ?? '').replace(/\s+/g, ' ').trim();
  const garbleCheck = useMemo(() => detectGarbledFormulaText(draft.sourceText), [draft.sourceText]);
  const isSuspectedFormulaGarble = garbleCheck.isLikelyGarbled || Boolean(draft.equation);
  const hasCrop = Boolean(draft.cropUrl);

  const [category, setCategory] = useState<NoteCategory>(() =>
    draft.equation || garbleCheck.isLikelyGarbled ? 'method' : 'quote',
  );
  const [thought, setThought] = useState('');
  const [includeCrop, setIncludeCrop] = useState(() => Boolean(draft.cropUrl));
  const [includeSourceText, setIncludeSourceText] = useState(() =>
    !(hasCrop && isSuspectedFormulaGarble),
  );
  const [formulaLatex, setFormulaLatex] = useState('');
  const [editingFormulaRaw, setEditingFormulaRaw] = useState(false);
  const [isRecognizingFormula, setIsRecognizingFormula] = useState(false);
  const [formulaError, setFormulaError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const popoverRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const check = detectGarbledFormulaText(draft.sourceText);
    const likelyGarbled = check.isLikelyGarbled || Boolean(draft.equation);
    setCategory(likelyGarbled ? 'method' : 'quote');
    setThought('');
    setIncludeCrop(Boolean(draft.cropUrl));
    setIncludeSourceText(!(Boolean(draft.cropUrl) && likelyGarbled));
    setFormulaLatex('');
    setEditingFormulaRaw(false);
    setIsRecognizingFormula(false);
    setFormulaError(null);
    setIsSaving(false);
    const focusTimer = window.setTimeout(() => {
      textareaRef.current?.focus();
    }, 10);
    return () => window.clearTimeout(focusTimer);
  }, [draft]);

  const busy = isSaving || isAiSummarizing || isRecognizingFormula;

  useEffect(() => {
    const handleOutsidePointerDown = (e: PointerEvent): void => {
      if (busy) {
        return;
      }
      if (popoverRef.current && e.target instanceof Node && !popoverRef.current.contains(e.target)) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !busy) {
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
  }, [busy, onClose]);

  const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const viewportH = typeof window !== 'undefined' ? window.innerHeight : 800;
  const estHeight = draft.cropUrl ? 470 : POPOVER_EST_HEIGHT;
  const left = Math.max(12, Math.min(draft.x + 8, viewportW - POPOVER_EST_WIDTH - 12));
  const top = Math.max(12, Math.min(draft.y + 8, viewportH - estHeight - 12));

  const showResearchTools = draft.source !== 'lasso';
  const canRecognizeFormula = Boolean(
    hasApiAvailable && onRecognizeFormula && (draft.box || draft.annotatedImageUrl),
  );
  const trimmedFormula = formulaLatex.trim();
  const effectiveHasSource = Boolean(includeSourceText && cleanSource);
  const canManualSave = Boolean(
    thought.trim() || trimmedFormula || effectiveHasSource || (hasCrop && includeCrop),
  );
  const canAiDigest = Boolean(hasApiAvailable && (trimmedFormula || cleanSource));

  const handleRecognizeFormulaClick = async (): Promise<void> => {
    if (!onRecognizeFormula || busy) {
      return;
    }
    setFormulaError(null);
    setIsRecognizingFormula(true);
    try {
      const rawLatex = await onRecognizeFormula(Boolean(draft.annotatedImageUrl));
      const normalized = normalizeRecognizedLatex(rawLatex);
      if (!normalized) {
        setFormulaError('未识别出有效公式，请重新圈选或手动输入 LaTeX');
        return;
      }
      setFormulaLatex(normalized);
      setEditingFormulaRaw(false);
      if (isSuspectedFormulaGarble) {
        setIncludeSourceText(false);
      }
      if (category === 'quote') {
        setCategory('method');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error && err.message.trim() ? err.message : '公式视觉识别失败，请检查模型是否支持图片输入';
      setFormulaError(msg);
    } finally {
      setIsRecognizingFormula(false);
    }
  };

  const triggerManualSave = async (): Promise<void> => {
    if (busy || !canManualSave) {
      return;
    }
    setIsSaving(true);
    try {
      await onSaveManual(category, thought.trim(), hasCrop && includeCrop, {
        includeSourceText,
        formulaLatex: trimmedFormula,
      });
    } finally {
      setIsSaving(false);
    }
  };

  const triggerAiDigest = async (): Promise<void> => {
    if (busy || !canAiDigest) {
      return;
    }
    await onSaveAiDigest(category, thought.trim(), hasCrop && includeCrop, {
      includeSourceText,
      formulaLatex: trimmedFormula,
    });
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
          <button type="button" disabled={busy} onClick={() => onResearch('ask')}>
            <MessageCircleQuestion size={14} />
            问论文
          </button>
          <button type="button" disabled={busy} onClick={() => onResearch('definition')}>
            <Search size={14} />
            符号溯源
          </button>
          <button type="button" disabled={busy} onClick={() => onResearch('recognition')}>
            <ScanLine size={14} />
            框选解析
          </button>
        </div>
      )}

      {hasCrop && draft.cropUrl && (
        <div className="quick-note-crop-section">
          <div className="quick-note-crop-bar">
            <label className="quick-note-crop-toggle">
              <input
                type="checkbox"
                checked={includeCrop}
                disabled={busy}
                onChange={(e) => setIncludeCrop(e.target.checked)}
              />
              <span>附带选区裁图（P.{draft.pageNum}）</span>
            </label>
            {canRecognizeFormula && (
              <button
                type="button"
                className="quick-note-formula-btn"
                disabled={busy}
                onClick={() => void handleRecognizeFormulaClick()}
                title="调用视觉模型将圈选公式转为标准 LaTeX 并实时排版，彻底告别 PDF 乱码"
              >
                {isRecognizingFormula ? (
                  <Loader2 size={12} className="spin" />
                ) : (
                  <Sigma size={12} />
                )}
                <span>{isRecognizingFormula ? '识别公式中…' : trimmedFormula ? '重识公式' : 'AI 识别公式为 LaTeX'}</span>
              </button>
            )}
          </div>
          {includeCrop && (
            <img
              className="quick-note-crop-thumb"
              src={draft.annotatedImageUrl || draft.cropUrl}
              alt={`第 ${draft.pageNum} 页圈选裁图预览`}
            />
          )}
        </div>
      )}

      {!hasCrop && canRecognizeFormula && (
        <div className="quick-note-formula-standalone">
          <button
            type="button"
            className="quick-note-formula-btn"
            disabled={busy}
            onClick={() => void handleRecognizeFormulaClick()}
          >
            {isRecognizingFormula ? <Loader2 size={12} className="spin" /> : <Sigma size={12} />}
            <span>{isRecognizingFormula ? '识别公式中…' : 'AI 识别公式为 LaTeX'}</span>
          </button>
        </div>
      )}

      {formulaError && (
        <div className="quick-note-formula-error" role="alert">
          <AlertTriangle size={12} />
          <span>{formulaError}</span>
        </div>
      )}

      {trimmedFormula && (
        <div className="quick-note-latex-card">
          <div className="quick-note-latex-head">
            <span>
              <Sigma size={12} /> 已识别公式（LaTeX 预览）
            </span>
            <div className="quick-note-latex-ops">
              <button
                type="button"
                className="quick-note-mini-link"
                disabled={busy}
                onClick={() => setEditingFormulaRaw((prev) => !prev)}
              >
                <Edit3 size={11} />
                {editingFormulaRaw ? '完成' : '微调源码'}
              </button>
              <button
                type="button"
                className="quick-note-mini-link is-danger"
                disabled={busy}
                onClick={() => {
                  setFormulaLatex('');
                  setEditingFormulaRaw(false);
                }}
              >
                清除
              </button>
            </div>
          </div>
          <div className="quick-note-latex-render">
            <AcademicMarkdown content={trimmedFormula} />
          </div>
          {editingFormulaRaw && (
            <textarea
              className="quick-note-latex-editor"
              rows={3}
              value={formulaLatex}
              disabled={busy}
              onChange={(e) => setFormulaLatex(e.target.value)}
              aria-label="编辑 LaTeX 公式源码"
            />
          )}
        </div>
      )}

      {cleanSource && isSuspectedFormulaGarble && (
        <div className="quick-note-garble-banner">
          <div className="quick-note-garble-msg">
            <AlertTriangle size={12} />
            <span>
              检测到选区抽取文本疑似公式乱码
              {canRecognizeFormula ? '，建议点上方「AI 识别公式为 LaTeX」或直接保留高清裁图' : '，已默认不写入乱码原文，保留高清裁图'}
            </span>
          </div>
          <label className="quick-note-source-toggle">
            <input
              type="checkbox"
              checked={includeSourceText}
              disabled={busy}
              onChange={(e) => setIncludeSourceText(e.target.checked)}
            />
            <span>仍附带抽取原文</span>
          </label>
        </div>
      )}

      {cleanSource && includeSourceText ? (
        <div className="quick-note-preview">
          <div className="quick-note-preview-en" title={cleanSource}>
            <InlineRichText text={cleanSource} />
          </div>
          {cleanTrans && (
            <p className="quick-note-preview-zh" title={cleanTrans}>
              {cleanTrans}
            </p>
          )}
        </div>
      ) : !trimmedFormula && !(hasCrop && includeCrop) ? (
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

      <div className="quick-note-input-wrap">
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
          placeholder="写一句想法或结论（选填，支持右侧语音输入，Enter 直接保存）..."
        />
        <VoiceInputButton
          size="sm"
          auth={auth}
          contextHint={paperTitle}
          disabled={busy}
          ariaLabel="语音输入速记想法"
          className="quick-note-voice-btn"
          onTranscribed={(spoken) => {
            const { nextValue, nextCursor } = insertTextAtCursor(
              textareaRef.current,
              thought,
              spoken,
            );
            setThought(nextValue);
            window.requestAnimationFrame(() => {
              const el = textareaRef.current;
              if (el) {
                el.focus();
                el.setSelectionRange(nextCursor, nextCursor);
              }
            });
          }}
        />
      </div>

      <div className="quick-note-actions">
        {canAiDigest && (
          <button
            type="button"
            className="btn-quick-ai"
            disabled={busy}
            onClick={() => void triggerAiDigest()}
            title="调用 AI 将选中内容/公式提炼为 1-3 条精简中文要点并自动归档"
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
