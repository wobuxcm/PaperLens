import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type RefObject,
} from 'react';
import {
  compactChatSession,
  createChatSession,
  deleteChatSession,
  errorText,
  getChatSession,
  getReaderProfile,
  listChatSessions,
  saveReaderProfile,
  type ChatAttachmentDraft,
  type ChatContextMode,
  type ChatLocalFileDraft,
  type ChatMessageItem,
  type ChatSessionSummary,
  type ChatTokenUsage,
  type ModelConfig,
} from '../api';
import { computeContextUsageSummary } from '../chatContextUsage';

interface UsePaperChatSessionsParams {
  paperId: string;
  pageCount: number;
  effectiveAuth: ModelConfig | null;
  inputText: string;
  pendingAttachments: ChatAttachmentDraft[];
  pendingLocalFiles: ChatLocalFileDraft[];
  streamingRef: RefObject<boolean>;
  isNearBottomRef: MutableRefObject<boolean>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  setNotice: (message: string) => void;
  setError: (message: string) => void;
  onPaperSwitch?: () => void;
  onCloseContextPopover?: () => void;
}

export function usePaperChatSessions({
  paperId,
  pageCount,
  effectiveAuth,
  inputText,
  pendingAttachments,
  pendingLocalFiles,
  streamingRef,
  isNearBottomRef,
  textareaRef,
  setNotice,
  setError,
  onPaperSwitch,
  onCloseContextPopover,
}: UsePaperChatSessionsParams) {
  const [sessions, setSessions] = useState<ChatSessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [contextMode, setContextMode] = useState<ChatContextMode>('full');
  const [paperCharCount, setPaperCharCount] = useState(0);
  const [measuredUsage, setMeasuredUsage] = useState<ChatTokenUsage | null>(null);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [sessionsDrawerOpen, setSessionsDrawerOpen] = useState(false);
  const [profileDrawerOpen, setProfileDrawerOpen] = useState(false);
  const [readerProfile, setReaderProfile] = useState('');
  const [profileLoading, setProfileLoading] = useState(true);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileError, setProfileError] = useState('');
  const [compacting, setCompacting] = useState(false);
  const [deletingSessionId, setDeletingSessionId] = useState<string | null>(null);

  const prevPaperIdRef = useRef<string>(paperId);
  const onPaperSwitchRef = useRef(onPaperSwitch);
  const onCloseContextPopoverRef = useRef(onCloseContextPopover);
  onPaperSwitchRef.current = onPaperSwitch;
  onCloseContextPopoverRef.current = onCloseContextPopover;

  useEffect(() => {
    let cancelled = false;
    setProfileLoading(true);
    setProfileError('');
    void getReaderProfile()
      .then((res) => {
        if (!cancelled) {
          setReaderProfile(res.content ?? '');
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setProfileError(errorText(err));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setProfileLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSaveReaderProfile = useCallback(
    async (nextContent: string): Promise<boolean> => {
      setProfileSaving(true);
      setProfileError('');
      try {
        const saved = await saveReaderProfile(nextContent);
        setReaderProfile(saved.content ?? '');
        setNotice(
          saved.content.trim()
            ? '已保存个人阅读画像，将自动带入所有论文的下一轮对话。'
            : '已清空个人阅读画像。',
        );
        return true;
      } catch (err: unknown) {
        setProfileError(errorText(err));
        return false;
      } finally {
        setProfileSaving(false);
      }
    },
    [setNotice],
  );

  // Load sessions whenever paper changes
  useEffect(() => {
    let alive = true;
    const switchedPaper = prevPaperIdRef.current !== paperId;
    prevPaperIdRef.current = paperId;
    if (switchedPaper) {
      onPaperSwitchRef.current?.();
      setPaperCharCount(0);
      setMeasuredUsage(null);
      setNotice('');
      setError('');
      setSessionsDrawerOpen(false);
      onCloseContextPopoverRef.current?.();
    }

    setLoadingSessions(true);
    void listChatSessions(paperId)
      .then(async (list) => {
        if (!alive) return;
        setSessions(list);
        const latest = list[0];
        if (latest) {
          setActiveSessionId(latest.id);
          setLoadingMessages(true);
          try {
            const detail = await getChatSession(paperId, latest.id);
            if (!alive) return;
            setMessages(detail.messages);
            setContextMode(detail.context_mode);
            setPaperCharCount(detail.paper_char_count);
            setMeasuredUsage(null);
          } finally {
            if (alive) setLoadingMessages(false);
          }
        } else {
          setActiveSessionId(null);
          setMessages([]);
          setContextMode('full');
          setPaperCharCount(0);
          setMeasuredUsage(null);
        }
      })
      .catch((err: unknown) => {
        if (alive) setError(errorText(err));
      })
      .finally(() => {
        if (alive) setLoadingSessions(false);
      });

    return () => {
      alive = false;
    };
  }, [paperId, setError, setNotice]);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId],
  );

  const activeMsgCount = useMemo(() => {
    let lastSummaryIdx = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]?.role === 'summary') {
        lastSummaryIdx = i;
        break;
      }
    }
    let count = 0;
    for (let i = lastSummaryIdx + 1; i < messages.length; i += 1) {
      const m = messages[i];
      if (!m) continue;
      if (m.role === 'user' || m.role === 'assistant') {
        count += 1;
      }
    }
    return count;
  }, [messages]);

  const contextUsage = useMemo(
    () =>
      computeContextUsageSummary({
        modelName: effectiveAuth?.model ?? '',
        paperCharCount,
        pageCount,
        contextMode,
        readerProfile,
        messages,
        inputText,
        pendingAttachments,
        pendingLocalFiles,
        measuredUsage,
      }),
    [
      contextMode,
      effectiveAuth?.model,
      inputText,
      measuredUsage,
      messages,
      pageCount,
      paperCharCount,
      pendingAttachments,
      pendingLocalFiles,
      readerProfile,
    ],
  );

  const handleSelectSession = useCallback(
    async (sessionId: string) => {
      if (streamingRef.current || compacting) return;
      setSessionsDrawerOpen(false);
      if (sessionId === activeSessionId) return;
      setError('');
      setNotice('');
      setActiveSessionId(sessionId);
      setLoadingMessages(true);
      try {
        const detail = await getChatSession(paperId, sessionId);
        setMessages(detail.messages);
        setContextMode(detail.context_mode);
        setPaperCharCount(detail.paper_char_count);
        setMeasuredUsage(null);
        isNearBottomRef.current = true;
      } catch (err: unknown) {
        setError(errorText(err));
      } finally {
        setLoadingMessages(false);
      }
    },
    [activeSessionId, compacting, isNearBottomRef, paperId, setError, setNotice, streamingRef],
  );

  const handleNewSession = useCallback(async (): Promise<string | null> => {
    if (streamingRef.current || compacting) return null;
    setError('');
    setNotice('');
    setSessionsDrawerOpen(false);
    setProfileDrawerOpen(false);
    onCloseContextPopoverRef.current?.();
    try {
      const created = await createChatSession(paperId);
      setSessions((prev) => [created, ...prev]);
      setActiveSessionId(created.id);
      setMessages([]);
      setMeasuredUsage(null);
      isNearBottomRef.current = true;
      window.requestAnimationFrame(() => textareaRef.current?.focus({ preventScroll: true }));
      return created.id;
    } catch (err: unknown) {
      setError(errorText(err));
      return null;
    }
  }, [compacting, isNearBottomRef, paperId, setError, setNotice, streamingRef, textareaRef]);

  const handleDeleteSession = useCallback(
    async (sessionId: string) => {
      if (streamingRef.current || compacting) return;
      setDeletingSessionId(sessionId);
      setError('');
      try {
        await deleteChatSession(paperId, sessionId);
        const remaining = sessions.filter((s) => s.id !== sessionId);
        setSessions(remaining);
        if (activeSessionId === sessionId) {
          const nextSession = remaining[0];
          if (nextSession) {
            setActiveSessionId(nextSession.id);
            const detail = await getChatSession(paperId, nextSession.id);
            setMessages(detail.messages);
            setContextMode(detail.context_mode);
            setPaperCharCount(detail.paper_char_count);
            setMeasuredUsage(null);
          } else {
            setActiveSessionId(null);
            setMessages([]);
            setMeasuredUsage(null);
          }
        }
      } catch (err: unknown) {
        setError(errorText(err));
      } finally {
        setDeletingSessionId(null);
      }
    },
    [activeSessionId, compacting, paperId, sessions, setError, streamingRef],
  );

  const handleCompactSession = useCallback(async (): Promise<void> => {
    if (streamingRef.current || compacting) return;
    onCloseContextPopoverRef.current?.();
    if (!effectiveAuth) {
      setError('尚未配置 AI 模型，请先点击右上角或下方「API 设置」完成配置。');
      return;
    }
    if (!activeSessionId) {
      setNotice('当前会话暂无可压缩的消息记录。');
      return;
    }
    setCompacting(true);
    setError('');
    setNotice('正在压缩当前对话上下文…');
    try {
      const res = await compactChatSession(paperId, activeSessionId, effectiveAuth);
      setMessages((prev) => [...prev, res.summary_message]);
      setMeasuredUsage(null);
      setSessions((prev) =>
        prev.map((s) => (s.id === res.session.id ? res.session : s)),
      );
      setNotice(`已将前 ${res.compacted_count} 条对话浓缩为摘要，后续提问更省 Token 且不断思路。`);
      isNearBottomRef.current = true;
    } catch (err: unknown) {
      setNotice('');
      setError(errorText(err));
    } finally {
      setCompacting(false);
    }
  }, [activeSessionId, compacting, effectiveAuth, isNearBottomRef, paperId, setError, setNotice, streamingRef]);

  return {
    sessions,
    setSessions,
    activeSessionId,
    setActiveSessionId,
    activeSession,
    messages,
    setMessages,
    contextMode,
    setContextMode,
    setPaperCharCount,
    setMeasuredUsage,
    loadingSessions,
    loadingMessages,
    sessionsDrawerOpen,
    setSessionsDrawerOpen,
    profileDrawerOpen,
    setProfileDrawerOpen,
    readerProfile,
    profileLoading,
    profileSaving,
    profileError,
    handleSaveReaderProfile,
    compacting,
    deletingSessionId,
    activeMsgCount,
    contextUsage,
    handleSelectSession,
    handleNewSession,
    handleDeleteSession,
    handleCompactSession,
  };
}
