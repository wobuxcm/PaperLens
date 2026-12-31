import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpenCheck,
  Brain,
  Check,
  ChevronDown,
  Minimize2,
  Settings,
} from 'lucide-react';
import type { ChatContextMode, ChatSessionSummary, ModelConfig, ThinkingEffort } from '../api';
import { formatTokenCount, type ContextUsageSummary } from '../chatContextUsage';
import { THINKING_EFFORT_OPTIONS } from './chatHelpers';

interface ChatContextRibbonProps {
  pageCount: number;
  contextMode: ChatContextMode;
  activeSession: ChatSessionSummary | null;
  effectiveAuth: ModelConfig | null;
  selectedModel: string;
  modelChoices: string[];
  thinkingEffort: ThinkingEffort;
  disabled: boolean;
  dismissSignal: number;
  onSelectModel: (model: string) => void;
  onSelectThinkingEffort: (effort: ThinkingEffort) => void;
  onSettings: () => void;
}

export function ChatContextRibbon({
  pageCount,
  contextMode,
  activeSession,
  effectiveAuth,
  selectedModel,
  modelChoices,
  thinkingEffort,
  disabled,
  dismissSignal,
  onSelectModel,
  onSelectThinkingEffort,
  onSettings,
}: ChatContextRibbonProps) {
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [effortMenuOpen, setEffortMenuOpen] = useState(false);

  const modelMenuRef = useRef<HTMLDivElement | null>(null);
  const effortMenuRef = useRef<HTMLDivElement | null>(null);

  const currentEffortOption = useMemo(
    () =>
      THINKING_EFFORT_OPTIONS.find((opt) => opt.value === thinkingEffort) ??
      THINKING_EFFORT_OPTIONS[2]!,
    [thinkingEffort],
  );

  useEffect(() => {
    setModelMenuOpen(false);
    setEffortMenuOpen(false);
  }, [dismissSignal]);

  useEffect(() => {
    if (!modelMenuOpen && !effortMenuOpen) return;
    const onPointerDown = (ev: MouseEvent) => {
      const targetNode = ev.target as Node;
      if (modelMenuOpen && modelMenuRef.current && !modelMenuRef.current.contains(targetNode)) {
        setModelMenuOpen(false);
      }
      if (effortMenuOpen && effortMenuRef.current && !effortMenuRef.current.contains(targetNode)) {
        setEffortMenuOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setModelMenuOpen(false);
        setEffortMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [modelMenuOpen, effortMenuOpen]);

  return (
    <div className="pl-chat-ribbon">
      <div className="pl-chat-ribbon-left">
        <span
          className={`pl-chat-ctx-pill ${contextMode === 'full' ? 'is-full' : 'is-focused'}`}
          title={
            contextMode === 'full'
              ? '整篇论文正文已作为对话上下文，支持跨页符号、公式与结论问答'
              : '超长论文已按摘要、当前页邻域与关键词智能聚焦'
          }
        >
          <BookOpenCheck size={12} />
          {contextMode === 'full'
            ? `全文已载入 · ${pageCount} 页`
            : `长文智能聚焦 · ${pageCount} 页`}
        </span>
        {activeSession?.has_compaction && (
          <span className="pl-chat-compact-pill" title="已执行 /compact 上下文压缩">
            <Minimize2 size={11} />
            已压缩
          </span>
        )}
      </div>
      <div className="pl-chat-ribbon-right">
        {effectiveAuth && (
          <div className="pl-chat-effort-picker" ref={effortMenuRef}>
            <button
              type="button"
              className="pl-chat-effort-btn"
              aria-label="选择思考强度"
              aria-haspopup="listbox"
              aria-expanded={effortMenuOpen}
              disabled={disabled}
              onClick={() => {
                setModelMenuOpen(false);
                setEffortMenuOpen((v) => !v);
              }}
              title={`思考强度：${currentEffortOption.label}（${currentEffortOption.desc}）`}
            >
              <Brain size={12} />
              <span>思考: {currentEffortOption.shortLabel}</span>
              <ChevronDown size={11} className={effortMenuOpen ? 'is-open' : ''} />
            </button>
            {effortMenuOpen && (
              <div className="pl-chat-effort-menu" role="listbox" aria-label="思考强度选项">
                {THINKING_EFFORT_OPTIONS.map((opt) => {
                  const isCurrent = opt.value === thinkingEffort;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="option"
                      aria-selected={isCurrent}
                      className={`pl-chat-effort-option${isCurrent ? ' is-active' : ''}`}
                      onClick={() => {
                        onSelectThinkingEffort(opt.value);
                        setEffortMenuOpen(false);
                      }}
                    >
                      <div className="pl-chat-effort-option-text">
                        <span className="pl-chat-effort-option-label">{opt.label}</span>
                        <span className="pl-chat-effort-option-desc">{opt.desc}</span>
                      </div>
                      {isCurrent && <Check size={12} />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
        {effectiveAuth && modelChoices.length > 1 ? (
          <div className="pl-chat-model-picker" ref={modelMenuRef}>
            <button
              type="button"
              className="pl-chat-model-btn"
              aria-label="选择对话模型"
              aria-haspopup="listbox"
              aria-expanded={modelMenuOpen}
              disabled={disabled}
              onClick={() => {
                setEffortMenuOpen(false);
                setModelMenuOpen((v) => !v);
              }}
              title={`当前模型：${selectedModel || effectiveAuth.model || ''}`}
            >
              <span className="pl-chat-model-btn-label">
                {selectedModel || effectiveAuth.model || ''}
              </span>
              <ChevronDown size={12} className={modelMenuOpen ? 'is-open' : ''} />
            </button>
            {modelMenuOpen && (
              <div className="pl-chat-model-menu" role="listbox" aria-label="可用模型列表">
                {modelChoices.map((m) => {
                  const isCurrent = m === (selectedModel || effectiveAuth.model || '');
                  return (
                    <button
                      key={m}
                      type="button"
                      role="option"
                      aria-selected={isCurrent}
                      className={`pl-chat-model-option${isCurrent ? ' is-active' : ''}`}
                      onClick={() => {
                        onSelectModel(m);
                        setModelMenuOpen(false);
                      }}
                    >
                      <span>{m}</span>
                      {isCurrent && <Check size={12} />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ) : effectiveAuth?.model ? (
          <span className="pl-chat-model-tag" title="当前对话模型">
            {effectiveAuth.model}
          </span>
        ) : (
          <button type="button" className="pl-link pl-chat-cfg-link" onClick={onSettings}>
            <Settings size={12} />
            配置 API
          </button>
        )}
      </div>
    </div>
  );
}

interface ChatContextMeterProps {
  contextUsage: ContextUsageSummary;
  open: boolean;
  activeSessionId: string | null;
  activeMsgCount: number;
  disabled: boolean;
  onToggleOpen: () => void;
  onClose: () => void;
  onCompact: () => void;
}

export function ChatContextMeter({
  contextUsage,
  open,
  activeSessionId,
  activeMsgCount,
  disabled,
  onToggleOpen,
  onClose,
  onCompact,
}: ChatContextMeterProps) {
  const contextMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (ev: MouseEvent) => {
      const targetNode = ev.target as Node;
      if (contextMenuRef.current && !contextMenuRef.current.contains(targetNode)) {
        onClose();
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        onClose();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  const ringCircumference = 2 * Math.PI * 7;
  const ringRatio =
    contextUsage.usedTokens > 0 && contextUsage.windowTokens > 0
      ? Math.max(0.06, Math.min(1, contextUsage.usedTokens / contextUsage.windowTokens))
      : 0;
  const ringOffset = ringCircumference * (1 - ringRatio);

  return (
    <div className="pl-chat-ctx-meter-wrap" ref={contextMenuRef}>
      <button
        type="button"
        className={`pl-chat-ctx-usage-btn is-${contextUsage.level}${open ? ' is-open' : ''}`}
        aria-label={`查看上下文用量详情（已用 ${contextUsage.percentText}）`}
        aria-expanded={open}
        onClick={onToggleOpen}
        title={`上下文已用 ${contextUsage.percentText}（${formatTokenCount(contextUsage.usedTokens)} / ${formatTokenCount(contextUsage.windowTokens)} tokens${contextUsage.isMeasured ? ' · 含实测值' : ' · 估算值'}），点击查看明细`}
      >
        <svg
          className="pl-chat-ctx-ring"
          viewBox="0 0 20 20"
          width="18"
          height="18"
          aria-hidden="true"
        >
          <circle className="pl-chat-ctx-ring-track" cx="10" cy="10" r="7" />
          <circle
            className="pl-chat-ctx-ring-fill"
            cx="10"
            cy="10"
            r="7"
            strokeDasharray={ringCircumference}
            strokeDashoffset={ringOffset}
          />
        </svg>
      </button>
      {open && (
        <div className="pl-chat-ctx-popover" role="region" aria-label="上下文用量明细">
          <div className="pl-chat-ctx-pop-head">
            <strong>上下文用量</strong>
            <span className="pl-chat-ctx-pop-tag">
              {contextUsage.isMeasured ? '模型实测 + 草稿' : '实时估算'}
            </span>
          </div>
          <div className="pl-chat-ctx-pop-bar">
            <span
              className={`pl-chat-ctx-pop-bar-fill is-${contextUsage.level}`}
              style={{ width: `${Math.max(3, contextUsage.percent)}%` }}
            />
          </div>
          <div className="pl-chat-ctx-pop-total">
            <span>
              {formatTokenCount(contextUsage.usedTokens)} /{' '}
              {formatTokenCount(contextUsage.windowTokens)} tokens
            </span>
            <strong>{contextUsage.percentText}</strong>
          </div>
          <div className="pl-chat-ctx-pop-rows">
            <div>
              <span>当前论文正文</span>
              <span>~{formatTokenCount(contextUsage.breakdown.paperBody)}</span>
            </div>
            {contextUsage.breakdown.readerProfile > 0 && (
              <div>
                <span>个人阅读画像</span>
                <span>~{formatTokenCount(contextUsage.breakdown.readerProfile)}</span>
              </div>
            )}
            {contextUsage.breakdown.summary > 0 && (
              <div>
                <span>此前压缩摘要</span>
                <span>~{formatTokenCount(contextUsage.breakdown.summary)}</span>
              </div>
            )}
            <div>
              <span>活跃对话历史</span>
              <span>~{formatTokenCount(contextUsage.breakdown.activeHistory)}</span>
            </div>
            {contextUsage.breakdown.pendingDraft > 0 && (
              <div>
                <span>待发草稿与附件</span>
                <span>~{formatTokenCount(contextUsage.breakdown.pendingDraft)}</span>
              </div>
            )}
            <div>
              <span>系统指令与工具</span>
              <span>~{formatTokenCount(contextUsage.breakdown.systemAndTools)}</span>
            </div>
          </div>
          {contextUsage.isMeasured &&
            contextUsage.measuredPromptTokens !== null &&
            contextUsage.measuredCompletionTokens !== null && (
              <p className="pl-chat-ctx-pop-foot-note">
                上轮实测：输入 {formatTokenCount(contextUsage.measuredPromptTokens)} · 输出{' '}
                {formatTokenCount(contextUsage.measuredCompletionTokens)}
              </p>
            )}
          {contextUsage.levelHint && (
            <p className={`pl-chat-ctx-pop-foot-note is-${contextUsage.level}`}>
              {contextUsage.levelHint}
            </p>
          )}
          {activeSessionId && activeMsgCount >= 2 && (
            <button
              type="button"
              className="pl-small pl-chat-ctx-compact-btn"
              disabled={disabled}
              onClick={onCompact}
            >
              <Minimize2 size={12} />
              <span>立即压缩上下文（/compact）</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
