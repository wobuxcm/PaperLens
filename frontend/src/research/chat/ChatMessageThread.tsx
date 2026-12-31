import { useEffect, useRef, type MutableRefObject } from 'react';
import {
  AlertCircle,
  BookmarkPlus,
  Brain,
  Check,
  ChevronDown,
  Copy,
  Loader2,
  Minimize2,
  Sparkles,
  X,
} from 'lucide-react';
import type { ChatMessageItem, Jump } from '../api';
import { renderMarkdownNodes } from '../../utils/markdown';
import { extractCitedPages, type ChatMarkdownOptions, type ChatToolStep } from './chatHelpers';

function renderCompletedThinking(trace: string) {
  const charCount = trace.length;
  return (
    <details className="pl-chat-thinking-details">
      <summary>
        <Brain size={12} />
        <span>已深度思考（约 {charCount} 字）· 点击展开</span>
        <ChevronDown size={12} className="pl-chat-thinking-caret" />
      </summary>
      <div className="pl-chat-thinking-body">{trace}</div>
    </details>
  );
}

function renderToolTrace(steps: ChatToolStep[], isOnly: boolean) {
  if (steps.length === 0) return null;
  return (
    <div
      className={`pl-chat-tool-trace${isOnly ? ' is-only' : ''}`}
      role="status"
      aria-label="跨库工具查阅进度"
    >
      {steps.map((step) => (
        <div key={step.id} className={`pl-chat-tool-step is-${step.status}`}>
          {step.status === 'running' ? (
            <Loader2 size={12} className="spin" />
          ) : step.status === 'done' ? (
            <Check size={12} />
          ) : (
            <AlertCircle size={12} />
          )}
          <span>{step.label}</span>
        </div>
      ))}
    </div>
  );
}

interface ChatMessageThreadProps {
  paperId: string;
  pageCount: number;
  messages: ChatMessageItem[];
  loadingSessions: boolean;
  loadingMessages: boolean;
  streaming: boolean;
  streamingText: string;
  streamingThinking: string;
  toolSteps: ChatToolStep[];
  completedToolTraces: Record<string, ChatToolStep[]>;
  completedThinkingTraces: Record<string, string>;
  copiedId: string | null;
  savedId: string | null;
  chatMdOptions: ChatMarkdownOptions;
  isNearBottomRef: MutableRefObject<boolean>;
  jump: Jump;
  onCopy: (msg: ChatMessageItem) => void;
  onSaveToNote: (msg: ChatMessageItem) => void;
  onOpenLightbox: (url: string | null) => void;
}

export function ChatMessageThread({
  paperId,
  pageCount,
  messages,
  loadingSessions,
  loadingMessages,
  streaming,
  streamingText,
  streamingThinking,
  toolSteps,
  completedToolTraces,
  completedThinkingTraces,
  copiedId,
  savedId,
  chatMdOptions,
  isNearBottomRef,
  jump,
  onCopy,
  onSaveToNote,
  onOpenLightbox,
}: ChatMessageThreadProps) {
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const messagesBoxRef = useRef<HTMLDivElement | null>(null);

  // Auto-scroll message viewport when near bottom
  useEffect(() => {
    if (isNearBottomRef.current) {
      messagesEndRef.current?.scrollIntoView({
        behavior: streaming ? 'auto' : 'smooth',
        block: 'end',
      });
    }
  }, [isNearBottomRef, messages.length, streamingText, streamingThinking.length, streaming, toolSteps.length]);

  const handleMessagesScroll = () => {
    const box = messagesBoxRef.current;
    if (!box) return;
    const distFromBottom = box.scrollHeight - box.scrollTop - box.clientHeight;
    isNearBottomRef.current = distFromBottom < 80;
  };

  return (
    <div
      className="pl-chat-messages"
      ref={messagesBoxRef}
      onScroll={handleMessagesScroll}
    >
      {(loadingSessions || loadingMessages) && (
        <div className="pl-chat-loading">
          <Loader2 size={16} className="spin" />
          <span>正在载入对话…</span>
        </div>
      )}

      {!loadingSessions && !loadingMessages && messages.length === 0 && !streaming && (
        <div className="pl-chat-empty">
          <Sparkles size={18} className="pl-chat-empty-icon" />
          <span className="pl-chat-empty-text">有什么想讨论的？</span>
        </div>
      )}

      {messages.map((msg) => {
        if (msg.role === 'summary') {
          return (
            <div key={msg.id} className="pl-chat-summary-card">
              <details>
                <summary>
                  <Minimize2 size={13} />
                  <span>已压缩此前上下文为摘要（点击展开详情 · 后续对话更省 Token）</span>
                  <ChevronDown size={13} className="pl-chat-summary-caret" />
                </summary>
                <div className="pl-chat-summary-body pl-md-body">
                  {renderMarkdownNodes(msg.content)}
                </div>
              </details>
            </div>
          );
        }

        if (msg.role === 'user') {
          return (
            <div key={msg.id} className="pl-chat-msg is-user">
              <div className="pl-chat-bubble is-user">
                {msg.attachments.length > 0 && (
                  <div className="pl-chat-msg-atts">
                    {msg.attachments.map((att, idx) => (
                      <div key={`${msg.id}-att-${idx}`} className="pl-chat-msg-att-card">
                        {att.image_thumb_data_url && (
                          <button
                            type="button"
                            className="pl-chat-att-thumb-btn"
                            onClick={() => onOpenLightbox(att.image_thumb_data_url)}
                            title="点击放大查看圈选截图"
                          >
                            <img
                              src={att.image_thumb_data_url}
                              alt={`第 ${att.page_num} 页圈选截图`}
                            />
                          </button>
                        )}
                        <div className="pl-chat-att-info">
                          <button
                            type="button"
                            className="pl-chat-page-pill"
                            onClick={() => jump(paperId, att.page_num, att.seq_id ?? undefined)}
                            title={`跳转到论文第 ${att.page_num} 页`}
                          >
                            P.{att.page_num}
                          </button>
                          {att.quote_text && (
                            <p className="pl-chat-att-quote">{att.quote_text}</p>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                <div className="pl-chat-user-text">
                  {msg.content || '（请结合全文解读以上圈选内容）'}
                </div>
              </div>
            </div>
          );
        }

        const citedPages = extractCitedPages(msg.content, pageCount);
        const msgToolTrace = completedToolTraces[msg.id] ?? [];
        const msgThinkingTrace = completedThinkingTraces[msg.id] ?? '';
        return (
          <div key={msg.id} className="pl-chat-msg is-assistant">
            <div className="pl-chat-bubble is-assistant">
              {renderToolTrace(msgToolTrace, false)}
              {msgThinkingTrace ? renderCompletedThinking(msgThinkingTrace) : null}
              <div className="pl-md-body">{renderMarkdownNodes(msg.content, chatMdOptions)}</div>
              <div className="pl-chat-msg-footer">
                <div className="pl-chat-msg-actions">
                  <button
                    type="button"
                    className="pl-chat-action-btn"
                    onClick={() => onCopy(msg)}
                  >
                    {copiedId === msg.id ? <Check size={12} /> : <Copy size={12} />}
                    <span>{copiedId === msg.id ? '已复制' : '复制'}</span>
                  </button>
                  <button
                    type="button"
                    className="pl-chat-action-btn"
                    onClick={() => onSaveToNote(msg)}
                  >
                    {savedId === msg.id ? <Check size={12} /> : <BookmarkPlus size={12} />}
                    <span>{savedId === msg.id ? '已记入笔记' : '记入笔记'}</span>
                  </button>
                  {citedPages.length > 0 && (
                    <div className="pl-chat-cite-pages" aria-label="回答引用页码">
                      {citedPages.map((pNum) => (
                        <button
                          key={`${msg.id}-p-${pNum}`}
                          type="button"
                          className="pl-chat-page-pill"
                          onClick={() => jump(paperId, pNum)}
                          title={`跳转到第 ${pNum} 页`}
                        >
                          P.{pNum}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {msg.model && <span className="pl-chat-msg-model">{msg.model}</span>}
              </div>
            </div>
          </div>
        );
      })}

      {streaming && (
        <div className="pl-chat-msg is-assistant is-streaming">
          <div className="pl-chat-bubble is-assistant">
            {renderToolTrace(toolSteps, !streamingText && !streamingThinking)}
            {streamingThinking ? (
              streamingText ? (
                renderCompletedThinking(streamingThinking)
              ) : (
                <div className="pl-chat-thinking-box" role="status" aria-label="正在深度思考">
                  <div className="pl-chat-thinking-head">
                    <Loader2 size={12} className="spin" />
                    <span>正在深度思考…</span>
                  </div>
                  <div className="pl-chat-thinking-body">{streamingThinking}</div>
                </div>
              )
            ) : null}
            {streamingText ? (
              <div className="pl-md-body">
                {renderMarkdownNodes(streamingText, chatMdOptions)}
                <span className="pl-chat-stream-cursor" aria-hidden="true" />
              </div>
            ) : !streamingThinking && toolSteps.length === 0 ? (
              <div className="pl-chat-thinking">
                <Loader2 size={14} className="spin" />
                <span>正在结合整篇论文思考…</span>
              </div>
            ) : null}
          </div>
        </div>
      )}

      <div ref={messagesEndRef} />
    </div>
  );
}

interface ChatLightboxProps {
  url: string;
  onClose: () => void;
}

export function ChatLightbox({ url, onClose }: ChatLightboxProps) {
  return (
    <div
      className="pl-chat-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label="放大查看圈选截图"
      onClick={onClose}
    >
      <img src={url} alt="圈选原图" onClick={(e) => e.stopPropagation()} />
      <button
        type="button"
        className="pl-chat-lightbox-close"
        aria-label="关闭预览"
        onClick={onClose}
      >
        <X size={18} />
      </button>
    </div>
  );
}
