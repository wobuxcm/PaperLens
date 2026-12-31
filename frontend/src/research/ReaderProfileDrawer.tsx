import { useEffect, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Check, Loader2, Trash2, UserRound, X } from 'lucide-react';
import { READER_PROFILE_MAX_CHARS } from './api';

interface ReaderProfileDrawerProps {
  value: string;
  loading: boolean;
  saving: boolean;
  error: string;
  onSave: (nextContent: string) => Promise<boolean>;
  onClose: () => void;
}

const PROFILE_PLACEHOLDER =
  '例如：研二，方向为机器人控制与强化学习；熟悉线性代数与 PyTorch，对随机微分方程较陌生；解释公式时请先给物理直觉再分步推导，默认跳过 Transformer 等基础科普。';

export function ReaderProfileDrawer({
  value,
  loading,
  saving,
  error,
  onSave,
  onClose,
}: ReaderProfileDrawerProps) {
  const [draft, setDraft] = useState(value);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  const trimmedDraft = draft.trim();
  const trimmedSaved = value.trim();
  const charCount = draft.length;
  const overLimit = charCount > READER_PROFILE_MAX_CHARS;
  const isDirty = trimmedDraft !== trimmedSaved;
  const canClear = trimmedDraft.length > 0 || trimmedSaved.length > 0;

  const handleSave = async () => {
    if (saving || overLimit) return;
    await onSave(draft);
  };

  const handleClear = async () => {
    if (saving) return;
    setDraft('');
    if (trimmedSaved.length > 0) {
      await onSave('');
    }
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      void handleSave();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };

  return (
    <div className="pl-chat-profile-drawer" role="region" aria-label="个人阅读画像设置">
      <div className="pl-chat-profile-head">
        <div className="pl-chat-profile-title">
          <UserRound size={13} />
          <strong>个人阅读画像（全库跨论文生效）</strong>
        </div>
        <button
          type="button"
          className="pl-icon-btn pl-chat-profile-close"
          onClick={onClose}
          title="收起阅读画像"
          aria-label="收起阅读画像"
        >
          <X size={13} />
        </button>
      </div>

      <p className="pl-chat-profile-hint">
        仅由你手动编辑，AI 绝不会自动修改；保存后将固定带入每篇论文对话（建议 100–500 字）。
      </p>

      {loading ? (
        <div className="pl-chat-profile-loading">
          <Loader2 size={13} className="spin" />
          <span>正在加载个人阅读画像…</span>
        </div>
      ) : (
        <>
          <textarea
            className={`pl-chat-profile-textarea${overLimit ? ' is-over' : ''}`}
            rows={4}
            value={draft}
            disabled={saving}
            placeholder={PROFILE_PLACEHOLDER}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            aria-label="个人阅读画像内容"
          />

          {error && <p className="pl-chat-profile-error">{error}</p>}

          <div className="pl-chat-profile-foot">
            <span className={`pl-chat-profile-count${overLimit ? ' is-over' : ''}`}>
              {charCount} / {READER_PROFILE_MAX_CHARS}
              {overLimit ? '（已超出上限）' : ' · Ctrl+Enter 保存'}
            </span>
            <div className="pl-chat-profile-actions">
              {canClear && (
                <button
                  type="button"
                  className="pl-small pl-chat-profile-clear-btn"
                  disabled={saving}
                  onClick={() => void handleClear()}
                  title="清空个人阅读画像"
                >
                  <Trash2 size={12} />
                  <span>清空</span>
                </button>
              )}
              <button
                type="button"
                className="pl-small pl-primary pl-chat-profile-save-btn"
                disabled={saving || overLimit || !isDirty}
                onClick={() => void handleSave()}
              >
                {saving ? <Loader2 size={12} className="spin" /> : <Check size={12} />}
                <span>{saving ? '保存中…' : '保存画像'}</span>
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
