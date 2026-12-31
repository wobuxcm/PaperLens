import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  History,
  Plus,
  Sparkles,
  UserRound,
  X,
} from 'lucide-react';
import type {
  ChatAttachmentDraft,
  ChatLocalFileDraft,
  ChatMessageItem,
  ModelConfig,
  ThinkingEffort,
} from './api';
import type { PaperTools } from './ResearchTools';
import { ReaderProfileDrawer } from './ReaderProfileDrawer';
import { Dialog, ErrorLine } from './Shared';
import {
  buildAttachmentFromTarget,
  extractCitedPages,
  MAX_ATTACHMENTS,
  readStoredThinkingEffort,
  THINKING_EFFORT_STORAGE_KEY,
  type ChatMarkdownOptions,
} from './chat/chatHelpers';
import { usePaperChatSessions } from './chat/usePaperChatSessions';
import { usePaperChatStream } from './chat/usePaperChatStream';
import { ChatContextMeter, ChatContextRibbon } from './chat/ChatContextRibbon';
import { ChatSessionsDrawer } from './chat/ChatSessionsDrawer';
import { ChatLightbox, ChatMessageThread } from './chat/ChatMessageThread';
import { ChatComposer } from './chat/ChatComposer';

export function PaperChat({
  paper,
  page,
  target,
  auth,
  availableModels = [],
  onClose,
  onSettings,
  saveCard,
  jump,
}: PaperTools) {
  const [inputText, setInputText] = useState(() => target.initialPrompt ?? '');
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachmentDraft[]>(() => {
    const initial = buildAttachmentFromTarget(paper.id, target, page);
    return initial ? [initial] : [];
  });
  const [pendingLocalFiles, setPendingLocalFiles] = useState<ChatLocalFileDraft[]>([]);
  const [selectedModel, setSelectedModel] = useState<string>(() => auth?.model ?? '');
  const [thinkingEffort, setThinkingEffort] = useState<ThinkingEffort>(readStoredThinkingEffort);
  const [contextPopoverOpen, setContextPopoverOpen] = useState(false);
  const [ribbonDismissSignal, setRibbonDismissSignal] = useState(0);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const lastTargetNonceRef = useRef<number | undefined>(target.attachmentNonce);
  const isNearBottomRef = useRef(true);
  const resetStreamStateRef = useRef<(() => void) | null>(null);
  const streamingFlagRef = useRef(false);

  useEffect(() => {
    if (auth?.model && !selectedModel) {
      setSelectedModel(auth.model);
    }
  }, [auth?.model, selectedModel]);

  useEffect(() => {
    try {
      window.localStorage.setItem(THINKING_EFFORT_STORAGE_KEY, thinkingEffort);
    } catch {
      // Ignore storage write errors
    }
  }, [thinkingEffort]);

  const effectiveAuth: ModelConfig | null = useMemo(() => {
    if (!auth) return null;
    if (selectedModel && selectedModel !== auth.model) {
      return { ...auth, model: selectedModel };
    }
    return auth;
  }, [auth, selectedModel]);

  const modelChoices = useMemo(() => {
    const list: string[] = [];
    for (const m of availableModels) {
      const clean = m.trim();
      if (clean && !list.includes(clean)) list.push(clean);
    }
    if (auth?.model && !list.includes(auth.model)) {
      list.unshift(auth.model);
    }
    return list;
  }, [availableModels, auth?.model]);

  const chatMdOptions = useMemo<ChatMarkdownOptions>(
    () => ({
      onPageCiteClick: (pNum: number) => jump(paper.id, pNum),
      maxPageCount: paper.page_count,
    }),
    [jump, paper.id, paper.page_count],
  );

  const handlePaperSwitch = useCallback(() => {
    resetStreamStateRef.current?.();
    setPendingAttachments([]);
    setPendingLocalFiles([]);
  }, []);

  const handleCloseContextPopover = useCallback(() => {
    setContextPopoverOpen(false);
  }, []);

  const sessionState = usePaperChatSessions({
    paperId: paper.id,
    pageCount: paper.page_count,
    effectiveAuth,
    inputText,
    pendingAttachments,
    pendingLocalFiles,
    streamingRef: streamingFlagRef,
    isNearBottomRef,
    textareaRef,
    setNotice,
    setError,
    onPaperSwitch: handlePaperSwitch,
    onCloseContextPopover: handleCloseContextPopover,
  });

  const handleSaveMessageToNote = useCallback(
    async (assistantMsg: ChatMessageItem): Promise<void> => {
      const msgIdx = sessionState.messages.findIndex((m) => m.id === assistantMsg.id);
      const prevUserMsg =
        msgIdx > 0
          ? [...sessionState.messages.slice(0, msgIdx)].reverse().find((m) => m.role === 'user')
          : undefined;
      const firstAtt = prevUserMsg?.attachments[0];
      const citedPages = extractCitedPages(assistantMsg.content, paper.page_count);
      const targetPage = firstAtt?.page_num ?? citedPages[0] ?? page;
      const sourceText = firstAtt?.quote_text || prevUserMsg?.content || '';
      const ok = await saveCard(targetPage, assistantMsg.content, sourceText, false);
      if (ok) {
        setSavedId(assistantMsg.id);
        window.setTimeout(() => {
          setSavedId((cur) => (cur === assistantMsg.id ? null : cur));
        }, 2000);
      }
    },
    [page, paper.page_count, saveCard, sessionState.messages],
  );

  const handleToggleProfileDrawer = useCallback(() => {
    sessionState.setSessionsDrawerOpen(false);
    sessionState.setProfileDrawerOpen((prev) => !prev);
  }, [sessionState.setProfileDrawerOpen, sessionState.setSessionsDrawerOpen]);

  const streamState = usePaperChatStream({
    paperId: paper.id,
    page,
    effectiveAuth,
    thinkingEffort,
    activeSessionId: sessionState.activeSessionId,
    messages: sessionState.messages,
    compacting: sessionState.compacting,
    inputText,
    pendingAttachments,
    pendingLocalFiles,
    isNearBottomRef,
    setInputText,
    setPendingAttachments,
    setPendingLocalFiles,
    setSessions: sessionState.setSessions,
    setActiveSessionId: sessionState.setActiveSessionId,
    setMessages: sessionState.setMessages,
    setContextMode: sessionState.setContextMode,
    setPaperCharCount: sessionState.setPaperCharCount,
    setMeasuredUsage: sessionState.setMeasuredUsage,
    setNotice,
    setError,
    handleNewSession: sessionState.handleNewSession,
    handleCompactSession: sessionState.handleCompactSession,
    handleDeleteSession: sessionState.handleDeleteSession,
    handleSaveMessageToNote,
    onToggleProfileDrawer: handleToggleProfileDrawer,
  });

  resetStreamStateRef.current = streamState.resetStreamState;
  streamingFlagRef.current = streamState.streaming;

  // Append incoming circled attachment when user triggers lasso/equation/scratchpad while chat is open
  useEffect(() => {
    if (target.attachmentNonce === undefined || target.attachmentNonce === lastTargetNonceRef.current) {
      return;
    }
    lastTargetNonceRef.current = target.attachmentNonce;
    const nextAtt = buildAttachmentFromTarget(paper.id, target, page);
    if (nextAtt) {
      setPendingAttachments((prev) => {
        const trimmed = prev.length >= MAX_ATTACHMENTS ? prev.slice(1) : prev;
        return [...trimmed, nextAtt];
      });
      setError('');
      window.requestAnimationFrame(() => textareaRef.current?.focus({ preventScroll: true }));
    }
    if (target.initialPrompt) {
      setInputText(target.initialPrompt);
    }
  }, [paper.id, page, target]);

  const handleCopy = useCallback(async (msg: ChatMessageItem) => {
    try {
      await navigator.clipboard.writeText(msg.content);
      setCopiedId(msg.id);
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === msg.id ? null : cur));
      }, 1800);
    } catch {
      setError('复制失败，请手动选中复制。');
    }
  }, []);

  const isBusy = streamState.streaming || sessionState.compacting;

  const handleBeforeOpenAttachMenu = useCallback(() => {
    setContextPopoverOpen(false);
    setRibbonDismissSignal((n) => n + 1);
  }, []);

  const handleToggleContextPopover = useCallback(() => {
    setRibbonDismissSignal((n) => n + 1);
    setContextPopoverOpen((v) => !v);
  }, []);

  const headerActions = (
    <div className="pl-chat-header-actions">
      <button
        type="button"
        className="pl-small pl-chat-head-btn"
        disabled={isBusy}
        onClick={() => void sessionState.handleNewSession()}
        title="开启空白新对话（/new）"
      >
        <Plus size={14} />
        <span>新对话</span>
      </button>
      <button
        type="button"
        className={`pl-small pl-chat-head-btn ${sessionState.profileDrawerOpen ? 'chosen' : ''}`}
        aria-pressed={sessionState.profileDrawerOpen}
        onClick={handleToggleProfileDrawer}
        title={
          sessionState.readerProfile.trim()
            ? '编辑个人阅读画像（已启用，跨论文生效 · /profile）'
            : '设置个人阅读画像（跨论文生效 · /profile）'
        }
      >
        <UserRound size={14} />
        <span>画像</span>
        {sessionState.readerProfile.trim().length > 0 && (
          <span className="pl-chat-profile-dot" aria-label="已填写阅读画像" />
        )}
      </button>
      <button
        type="button"
        className={`pl-small pl-chat-head-btn ${sessionState.sessionsDrawerOpen ? 'chosen' : ''}`}
        aria-pressed={sessionState.sessionsDrawerOpen}
        onClick={() => {
          sessionState.setProfileDrawerOpen(false);
          sessionState.setSessionsDrawerOpen((prev) => !prev);
        }}
        title="切换或管理本篇论文的历史会话"
      >
        <History size={14} />
        <span>会话{sessionState.sessions.length > 0 ? ` (${sessionState.sessions.length})` : ''}</span>
      </button>
    </div>
  );

  const contextMeter = (
    <ChatContextMeter
      contextUsage={sessionState.contextUsage}
      open={contextPopoverOpen}
      activeSessionId={sessionState.activeSessionId}
      activeMsgCount={sessionState.activeMsgCount}
      disabled={isBusy}
      onToggleOpen={handleToggleContextPopover}
      onClose={handleCloseContextPopover}
      onCompact={() => void sessionState.handleCompactSession()}
    />
  );

  return (
    <Dialog
      title="论文 AI 对话"
      icon={<Sparkles size={18} />}
      description={sessionState.activeSession ? sessionState.activeSession.title : paper.title}
      onClose={onClose}
      preventClose={isBusy}
      size="ask pl-chat-dialog"
      actions={headerActions}
      floatable
      defaultFloating
    >
      <div className="pl-chat-shell">
        <ChatContextRibbon
          pageCount={paper.page_count}
          contextMode={sessionState.contextMode}
          activeSession={sessionState.activeSession}
          effectiveAuth={effectiveAuth}
          selectedModel={selectedModel}
          modelChoices={modelChoices}
          thinkingEffort={thinkingEffort}
          disabled={isBusy}
          dismissSignal={ribbonDismissSignal}
          onSelectModel={setSelectedModel}
          onSelectThinkingEffort={setThinkingEffort}
          onSettings={onSettings}
        />

        {sessionState.profileDrawerOpen && (
          <ReaderProfileDrawer
            value={sessionState.readerProfile}
            loading={sessionState.profileLoading}
            saving={sessionState.profileSaving}
            error={sessionState.profileError}
            onSave={sessionState.handleSaveReaderProfile}
            onClose={() => sessionState.setProfileDrawerOpen(false)}
          />
        )}

        {sessionState.sessionsDrawerOpen && (
          <ChatSessionsDrawer
            sessions={sessionState.sessions}
            activeSessionId={sessionState.activeSessionId}
            deletingSessionId={sessionState.deletingSessionId}
            disabled={isBusy}
            onNewSession={() => void sessionState.handleNewSession()}
            onSelectSession={(sid) => void sessionState.handleSelectSession(sid)}
            onDeleteSession={(sid) => void sessionState.handleDeleteSession(sid)}
          />
        )}

        <ChatMessageThread
          paperId={paper.id}
          pageCount={paper.page_count}
          messages={sessionState.messages}
          loadingSessions={sessionState.loadingSessions}
          loadingMessages={sessionState.loadingMessages}
          streaming={streamState.streaming}
          streamingText={streamState.streamingText}
          streamingThinking={streamState.streamingThinking}
          toolSteps={streamState.toolSteps}
          completedToolTraces={streamState.completedToolTraces}
          completedThinkingTraces={streamState.completedThinkingTraces}
          copiedId={copiedId}
          savedId={savedId}
          chatMdOptions={chatMdOptions}
          isNearBottomRef={isNearBottomRef}
          jump={jump}
          onCopy={(msg) => void handleCopy(msg)}
          onSaveToNote={(msg) => void handleSaveMessageToNote(msg)}
          onOpenLightbox={setLightboxUrl}
        />

        {notice && (
          <div className="pl-chat-notice" role="status">
            <span>{notice}</span>
            <button
              type="button"
              className="pl-icon pl-chat-notice-close"
              aria-label="关闭提示"
              onClick={() => setNotice('')}
            >
              <X size={13} />
            </button>
          </div>
        )}
        {error && (
          <div className="pl-chat-error-wrap">
            <ErrorLine message={error} />
          </div>
        )}

        <ChatComposer
          paperTitle={paper.title}
          page={page}
          effectiveAuth={effectiveAuth}
          streaming={streamState.streaming}
          compacting={sessionState.compacting}
          inputText={inputText}
          pendingAttachments={pendingAttachments}
          pendingLocalFiles={pendingLocalFiles}
          textareaRef={textareaRef}
          contextMeter={contextMeter}
          setInputText={setInputText}
          setPendingAttachments={setPendingAttachments}
          setPendingLocalFiles={setPendingLocalFiles}
          onBeforeOpenAttachMenu={handleBeforeOpenAttachMenu}
          onNotice={setNotice}
          onError={setError}
          onOpenLightbox={setLightboxUrl}
          onExecuteSlashCommand={streamState.executeSlashCommand}
          onSend={streamState.handleSend}
          onAbort={streamState.abortStream}
        />
      </div>

      {lightboxUrl && (
        <ChatLightbox url={lightboxUrl} onClose={() => setLightboxUrl(null)} />
      )}
    </Dialog>
  );
}
