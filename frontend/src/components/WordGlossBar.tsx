import React, { useEffect, useRef, useState } from 'react';
import { BookmarkPlus, Check, RefreshCw, Sparkles, X } from 'lucide-react';
import type { SentenceItem, WordGlossToken } from '../types/paper';

function getTokenTooltip(token: WordGlossToken): string {
  if (token.source === 'glossary') {
    return `专业术语表 · 原形: ${token.lemma}`;
  }
  if (token.source === 'api') {
    return `AI 语境补全 · 原形: ${token.lemma}`;
  }
  if (token.source === 'manual') {
    return `人工修订 · 点击修改 · 原形: ${token.lemma}`;
  }
  return `点击修改释义 · 原形: ${token.lemma}`;
}

interface WordGlossBarProps {
  sentence: SentenceItem;
  isLoading: boolean;
  onSaveTokens: (seqId: string, tokens: WordGlossToken[]) => Promise<void>;
  onRefreshGloss: (seqId: string) => Promise<void>;
  onAddToNotes: (sentence: SentenceItem, includeGloss: boolean) => void;
  onClose: (seqId: string) => void;
}

export const WordGlossBar: React.FC<WordGlossBarProps> = ({
  sentence,
  isLoading,
  onSaveTokens,
  onRefreshGloss,
  onAddToNotes,
  onClose,
}) => {
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [draftZh, setDraftZh] = useState('');
  const [isSavingToken, setIsSavingToken] = useState(false);
  const [showFullTranslation, setShowFullTranslation] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (editingIndex !== null && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editingIndex]);

  const tokens = sentence.word_glosses ?? [];

  const handleOpenEdit = (index: number, token: WordGlossToken): void => {
    if (token.is_punctuation) {
      return;
    }
    setEditingIndex(index);
    setDraftZh(token.zh);
  };

  const handleCommitEdit = async (): Promise<void> => {
    if (editingIndex === null || isSavingToken) {
      return;
    }
    const target = tokens[editingIndex];
    if (!target) {
      setEditingIndex(null);
      return;
    }
    const trimmed = draftZh.trim();
    if (trimmed === target.zh) {
      setEditingIndex(null);
      return;
    }
    const nextTokens: WordGlossToken[] = tokens.map((tok, idx) =>
      idx === editingIndex ? { ...tok, zh: trimmed, source: 'manual' } : tok,
    );
    setIsSavingToken(true);
    try {
      await onSaveTokens(sentence.seq_id, nextTokens);
      setEditingIndex(null);
    } finally {
      setIsSavingToken(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void handleCommitEdit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setEditingIndex(null);
    }
  };

  return (
    <div
      className="word-gloss-card"
      data-no-canvas-pointer="true"
      data-gloss-card-seq={sentence.seq_id}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="word-gloss-header">
        <div className="word-gloss-title-group">
          <span className="sentence-seq-chip active">{sentence.seq_id}</span>
          <span className="gloss-mode-tag">
            <Sparkles size={12} />
            划句词注 · 逐词直注
          </span>
          <span className="gloss-hint-text">点击任意英文单词可修订中文释义</span>
        </div>

        <div className="word-gloss-actions">
          {sentence.translated_text && (
            <button
              type="button"
              className="mini-action-btn"
              onClick={() => setShowFullTranslation((prev) => !prev)}
            >
              {showFullTranslation ? '隐藏整句译文' : '对照整句译文'}
            </button>
          )}
          <button
            type="button"
            className="mini-action-btn"
            disabled={isLoading}
            onClick={() => void onRefreshGloss(sentence.seq_id)}
            title="重新生成逐词词注"
          >
            <RefreshCw size={12} className={isLoading ? 'spin' : ''} />
            重注
          </button>
          <button
            type="button"
            className="mini-action-btn accent"
            onClick={() => onAddToNotes(sentence, true)}
          >
            <BookmarkPlus size={12} />
            收录到笔记
          </button>
          <button
            type="button"
            className="mini-action-btn close"
            onClick={() => onClose(sentence.seq_id)}
          >
            <X size={13} />
            收起词注
          </button>
        </div>
      </div>

      {isLoading && tokens.length === 0 ? (
        <div className="word-gloss-loading" role="status">
          <span className="loading-dot" />
          正在匹配术语表并生成逐词释义...
        </div>
      ) : (
        <div className="word-gloss-flow" aria-label={`句子 ${sentence.seq_id} 逐词直注`}>
          {tokens.map((token, idx) => {
            if (token.is_punctuation) {
              return (
                <span key={`${sentence.seq_id}-p-${idx}`} className="word-punct">
                  {token.word}
                </span>
              );
            }

            const isEditing = editingIndex === idx;
            const sourceClass = `source-${token.source}`;

            return (
              <span key={`${sentence.seq_id}-w-${idx}`} className="word-token-wrapper">
                <button
                  type="button"
                  className={`word-token-btn ${sourceClass} ${isEditing ? 'editing' : ''}`}
                  onClick={() => handleOpenEdit(idx, token)}
                  title={getTokenTooltip(token)}
                >
                  <span className="word-token-en">{token.word}</span>
                  <span className={`word-token-zh ${token.zh ? '' : 'empty'}`}>
                    {token.zh || '—'}
                  </span>
                </button>

                {isEditing && (
                  <div
                    className="word-edit-popover"
                    role="dialog"
                    aria-label={`编辑 ${token.word} 词义`}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="word-edit-meta">
                      <strong>{token.word}</strong>
                      {token.lemma && token.lemma.toLowerCase() !== token.word.toLowerCase() && (
                        <span>原型: {token.lemma}</span>
                      )}
                    </div>
                    <div className="word-edit-row">
                      <input
                        ref={inputRef}
                        type="text"
                        value={draftZh}
                        onChange={(e) => setDraftZh(e.target.value)}
                        onKeyDown={handleKeyDown}
                        placeholder="输入中文释义..."
                        disabled={isSavingToken}
                      />
                      <button
                        type="button"
                        className="popover-save-btn"
                        disabled={isSavingToken}
                        onClick={() => void handleCommitEdit()}
                        title="保存词义"
                      >
                        <Check size={13} />
                      </button>
                      <button
                        type="button"
                        className="popover-cancel-btn"
                        onClick={() => setEditingIndex(null)}
                        title="取消"
                      >
                        <X size={13} />
                      </button>
                    </div>
                  </div>
                )}
              </span>
            );
          })}
        </div>
      )}

      <div className="word-gloss-footer">
        <div className="gloss-legend">
          <span className="legend-dot glossary" /> 术语表
          <span className="legend-dot api" /> AI 语境
          <span className="legend-dot dict" /> 学术词典
          <span className="legend-dot manual" /> 人工修订
        </div>
      </div>

      {showFullTranslation && sentence.translated_text && (
        <div className="word-gloss-full-zh">
          <span className="full-zh-label">整句参考译文</span>
          <p>{sentence.translated_text}</p>
        </div>
      )}
    </div>
  );
};
