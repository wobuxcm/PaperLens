import {
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from 'react';
import {
  FileText,
  Image as ImageIcon,
  Loader2,
  SendHorizontal,
  Square,
  X,
} from 'lucide-react';
import type { ChatAttachmentDraft, ChatLocalFileDraft, ModelConfig } from '../api';
import { ChatAttachMenu } from '../ChatAttachMenu';
import { VoiceInputButton } from '../../components/VoiceInputButton';
import { insertTextAtCursor } from '../../utils/voiceRecorder';
import {
  ATTACHMENT_QUICK_PROMPTS,
  MAX_ATTACHMENTS,
  SLASH_COMMANDS,
  type SlashCommandDef,
} from './chatHelpers';

interface ChatComposerProps {
  paperTitle: string;
  page: number;
  effectiveAuth: ModelConfig | null;
  streaming: boolean;
  compacting: boolean;
  inputText: string;
  pendingAttachments: ChatAttachmentDraft[];
  pendingLocalFiles: ChatLocalFileDraft[];
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  contextMeter: ReactNode;
  setInputText: Dispatch<SetStateAction<string>>;
  setPendingAttachments: Dispatch<SetStateAction<ChatAttachmentDraft[]>>;
  setPendingLocalFiles: Dispatch<SetStateAction<ChatLocalFileDraft[]>>;
  onBeforeOpenAttachMenu: () => void;
  onNotice: (message: string) => void;
  onError: (message: string) => void;
  onOpenLightbox: (url: string | null) => void;
  onExecuteSlashCommand: (cmdId: SlashCommandDef['id']) => Promise<void>;
  onSend: (overridePrompt?: string) => Promise<void>;
  onAbort: () => void;
}

export function ChatComposer({
  paperTitle,
  page,
  effectiveAuth,
  streaming,
  compacting,
  inputText,
  pendingAttachments,
  pendingLocalFiles,
  textareaRef,
  contextMeter,
  setInputText,
  setPendingAttachments,
  setPendingLocalFiles,
  onBeforeOpenAttachMenu,
  onNotice,
  onError,
  onOpenLightbox,
  onExecuteSlashCommand,
  onSend,
  onAbort,
}: ChatComposerProps) {
  const [slashActiveIdx, setSlashActiveIdx] = useState(0);

  // Slash menu state: trigger automatically when input starts with '/' and has no space
  const trimmedInput = inputText.trimStart();
  const isTypingSlash = /^\/[^\s]*$/.test(trimmedInput);
  const slashMenuOpen = !streaming && !compacting && isTypingSlash;
  const slashQuery = isTypingSlash ? trimmedInput.slice(1).toLowerCase() : '';

  const filteredSlashCommands = useMemo(() => {
    if (!slashQuery) return SLASH_COMMANDS;
    return SLASH_COMMANDS.filter(
      (item) =>
        item.id.includes(slashQuery) ||
        item.cmd.includes(slashQuery) ||
        item.label.includes(slashQuery),
    );
  }, [slashQuery]);

  useEffect(() => {
    setSlashActiveIdx(0);
  }, [slashQuery, slashMenuOpen]);

  // Auto-resize textarea height cleanly
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(140, Math.max(38, el.scrollHeight))}px`;
  }, [inputText, textareaRef]);

  const handleTextareaKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (slashMenuOpen && filteredSlashCommands.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSlashActiveIdx((idx) => (idx + 1) % filteredSlashCommands.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSlashActiveIdx(
          (idx) => (idx - 1 + filteredSlashCommands.length) % filteredSlashCommands.length,
        );
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (isTypingSlash) setInputText('');
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        const chosen = filteredSlashCommands[slashActiveIdx] ?? filteredSlashCommands[0];
        if (chosen) {
          void onExecuteSlashCommand(chosen.id);
        }
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      // Exact slash command match even if menu wasn't open
      const exact = SLASH_COMMANDS.find((c) => c.cmd === inputText.trim().toLowerCase());
      if (exact) {
        void onExecuteSlashCommand(exact.id);
      } else {
        void onSend();
      }
    }
  };

  return (
    <div className="pl-chat-composer">
      {/* Slash Command Palette */}
      {slashMenuOpen && (
        <div className="pl-slash-menu" role="listbox" aria-label="快捷斜杠命令">
          <div className="pl-slash-menu-head">
            <span>斜杠命令 · ↑↓ 选择，Enter 执行</span>
            <button
              type="button"
              className="pl-icon"
              aria-label="关闭命令面板"
              onClick={() => {
                if (isTypingSlash) setInputText('');
              }}
            >
              <X size={13} />
            </button>
          </div>
          {filteredSlashCommands.length === 0 ? (
            <div className="pl-slash-empty">没有匹配的命令</div>
          ) : (
            filteredSlashCommands.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={idx === slashActiveIdx}
                className={`pl-slash-item ${idx === slashActiveIdx ? 'is-selected' : ''}`}
                onMouseEnter={() => setSlashActiveIdx(idx)}
                onClick={() => void onExecuteSlashCommand(item.id)}
              >
                <span className="pl-slash-cmd">{item.cmd}</span>
                <span className="pl-slash-label">{item.label}</span>
                <span className="pl-slash-desc">{item.desc}</span>
              </button>
            ))
          )}
        </div>
      )}

      {/* Pending Attachments & Local Files Tray */}
      {(pendingAttachments.length > 0 || pendingLocalFiles.length > 0) && (
        <div className="pl-chat-att-tray">
          <div className="pl-chat-att-chips">
            {pendingAttachments.map((att) => (
              <div key={att.id} className="pl-chat-att-chip">
                {att.preview_url ? (
                  <button
                    type="button"
                    className="pl-chat-att-chip-thumb"
                    onClick={() => onOpenLightbox(att.preview_url ?? null)}
                    title="点击放大预览"
                  >
                    <img src={att.preview_url} alt={`P.${att.page_num} 圈选`} />
                  </button>
                ) : (
                  <span className="pl-chat-att-chip-icon">
                    <ImageIcon size={14} />
                  </span>
                )}
                <div className="pl-chat-att-chip-body">
                  <span className="pl-chat-att-chip-page">
                    {att.quote_text.startsWith('[本地图片]') ? '本地图片' : `P.${att.page_num} 圈选`}
                  </span>
                  <span className="pl-chat-att-chip-text">
                    {att.quote_text.replace(/^\[本地图片\]\s*/, '') || '含裁图/手写标注'}
                  </span>
                </div>
                <button
                  type="button"
                  className="pl-chat-att-chip-del"
                  aria-label="移除该图片附件"
                  onClick={() =>
                    setPendingAttachments((prev) => prev.filter((item) => item.id !== att.id))
                  }
                >
                  <X size={12} />
                </button>
              </div>
            ))}

            {pendingLocalFiles.map((lf) => (
              <div key={lf.id} className="pl-chat-att-chip is-context-chip">
                <span className="pl-chat-att-chip-icon is-file">
                  <FileText size={13} />
                </span>
                <div className="pl-chat-att-chip-body">
                  <span className="pl-chat-att-chip-page">
                    本地文件 · {lf.char_count.toLocaleString()} 字
                  </span>
                  <span className="pl-chat-att-chip-text">{lf.relative_path || lf.name}</span>
                </div>
                <button
                  type="button"
                  className="pl-chat-att-chip-del"
                  aria-label={`移除本地文件 ${lf.name}`}
                  onClick={() =>
                    setPendingLocalFiles((prev) => prev.filter((item) => item.id !== lf.id))
                  }
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>

          {pendingAttachments.length > 0 && (
            <div className="pl-chat-quick-pills">
              {ATTACHMENT_QUICK_PROMPTS.map((q) => (
                <button
                  key={q.label}
                  type="button"
                  className="pl-chat-quick-pill"
                  disabled={streaming || compacting}
                  onClick={() => void onSend(q.prompt)}
                >
                  {q.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Input Box Row */}
      <div className="pl-chat-input-box">
        <ChatAttachMenu
          currentPage={page}
          disabled={streaming || compacting}
          localFiles={pendingLocalFiles}
          imageAttachmentsCount={pendingAttachments.length}
          maxImageAttachments={MAX_ATTACHMENTS}
          onBeforeOpen={onBeforeOpenAttachMenu}
          onAddLocalFiles={(nextFiles) =>
            setPendingLocalFiles((prev) => [...prev, ...nextFiles])
          }
          onAddLocalImages={(nextImages) =>
            setPendingAttachments((prev) => [...prev, ...nextImages].slice(0, MAX_ATTACHMENTS))
          }
          onNotice={onNotice}
          onError={onError}
        />

        <textarea
          ref={textareaRef}
          data-initial-focus
          rows={1}
          className="pl-chat-textarea"
          value={inputText}
          disabled={streaming || compacting}
          maxLength={4000}
          onChange={(e) => setInputText(e.target.value)}
          onKeyDown={handleTextareaKeyDown}
          placeholder={
            pendingAttachments.length > 0 || pendingLocalFiles.length > 0
              ? '针对附带资料提问（留空直接回车亦可解读），输入 / 呼出命令…'
              : '向整篇论文提问，输入 / 呼出命令（Enter 发送）…'
          }
        />

        <div className="pl-chat-input-tools">
          {contextMeter}

          <VoiceInputButton
            size="sm"
            auth={effectiveAuth}
            contextHint={paperTitle}
            disabled={streaming || compacting}
            ariaLabel="语音输入论文对话问题"
            onTranscribed={(spoken) => {
              const { nextValue, nextCursor } = insertTextAtCursor(
                textareaRef.current,
                inputText,
                spoken,
              );
              setInputText(nextValue.slice(0, 4000));
              window.requestAnimationFrame(() => {
                const el = textareaRef.current;
                if (el) {
                  el.focus();
                  const pos = Math.min(nextCursor, 4000);
                  el.setSelectionRange(pos, pos);
                }
              });
            }}
          />

          {streaming ? (
            <button
              type="button"
              className="pl-chat-send-btn is-stop"
              aria-label="停止生成"
              title="停止生成"
              onClick={onAbort}
            >
              <Square size={14} />
            </button>
          ) : (
            <button
              type="button"
              className="pl-chat-send-btn"
              aria-label="发送消息"
              title="发送 (Enter)"
              disabled={
                compacting ||
                (!inputText.trim() &&
                  pendingAttachments.length === 0 &&
                  pendingLocalFiles.length === 0)
              }
              onClick={() => {
                const exact = SLASH_COMMANDS.find(
                  (c) => c.cmd === inputText.trim().toLowerCase(),
                );
                if (exact) {
                  void onExecuteSlashCommand(exact.id);
                } else {
                  void onSend();
                }
              }}
            >
              {compacting ? <Loader2 size={15} className="spin" /> : <SendHorizontal size={15} />}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
