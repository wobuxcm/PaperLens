import { Loader2, Trash2 } from 'lucide-react';
import type { ChatSessionSummary } from '../api';
import { formatShortTime } from './chatHelpers';

interface ChatSessionsDrawerProps {
  sessions: ChatSessionSummary[];
  activeSessionId: string | null;
  deletingSessionId: string | null;
  disabled: boolean;
  onNewSession: () => void;
  onSelectSession: (sessionId: string) => void;
  onDeleteSession: (sessionId: string) => void;
}

export function ChatSessionsDrawer({
  sessions,
  activeSessionId,
  deletingSessionId,
  disabled,
  onNewSession,
  onSelectSession,
  onDeleteSession,
}: ChatSessionsDrawerProps) {
  return (
    <div className="pl-chat-sessions-drawer" role="region" aria-label="论文对话会话列表">
      <div className="pl-chat-sessions-head">
        <strong>本篇历史会话 ({sessions.length})</strong>
        <button
          type="button"
          className="pl-link"
          disabled={disabled}
          onClick={onNewSession}
        >
          + 新开对话
        </button>
      </div>
      {sessions.length === 0 ? (
        <p className="pl-chat-sessions-empty">暂无历史对话，发送首条问题自动保存。</p>
      ) : (
        <div className="pl-chat-sessions-list">
          {sessions.map((s) => {
            const isActive = s.id === activeSessionId;
            return (
              <div
                key={s.id}
                className={`pl-chat-session-row ${isActive ? 'is-active' : ''}`}
              >
                <button
                  type="button"
                  className="pl-chat-session-pick"
                  onClick={() => onSelectSession(s.id)}
                >
                  <span className="pl-chat-session-title">{s.title}</span>
                  <span className="pl-chat-session-meta">
                    {s.message_count} 条 · {formatShortTime(s.updated_at)}
                    {s.has_compaction ? ' · 已压缩' : ''}
                  </span>
                </button>
                <button
                  type="button"
                  className="pl-icon pl-chat-session-del"
                  aria-label={`删除会话 ${s.title}`}
                  title="删除会话"
                  disabled={deletingSessionId === s.id || disabled}
                  onClick={() => onDeleteSession(s.id)}
                >
                  {deletingSessionId === s.id ? (
                    <Loader2 size={13} className="spin" />
                  ) : (
                    <Trash2 size={13} />
                  )}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
