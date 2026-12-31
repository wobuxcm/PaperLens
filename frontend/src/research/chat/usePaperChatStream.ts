import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import {
  createChatSession,
  errorText,
  streamChatMessage,
  type ChatAttachmentDraft,
  type ChatContextMode,
  type ChatLocalFileDraft,
  type ChatMessageItem,
  type ChatSessionSummary,
  type ChatTokenUsage,
  type ModelConfig,
  type ThinkingEffort,
} from '../api';
import type { ChatToolStep, SlashCommandDef } from './chatHelpers';

interface UsePaperChatStreamParams {
  paperId: string;
  page: number;
  effectiveAuth: ModelConfig | null;
  thinkingEffort: ThinkingEffort;
  activeSessionId: string | null;
  messages: ChatMessageItem[];
  compacting: boolean;
  inputText: string;
  pendingAttachments: ChatAttachmentDraft[];
  pendingLocalFiles: ChatLocalFileDraft[];
  isNearBottomRef: MutableRefObject<boolean>;
  setInputText: Dispatch<SetStateAction<string>>;
  setPendingAttachments: Dispatch<SetStateAction<ChatAttachmentDraft[]>>;
  setPendingLocalFiles: Dispatch<SetStateAction<ChatLocalFileDraft[]>>;
  setSessions: Dispatch<SetStateAction<ChatSessionSummary[]>>;
  setActiveSessionId: Dispatch<SetStateAction<string | null>>;
  setMessages: Dispatch<SetStateAction<ChatMessageItem[]>>;
  setContextMode: Dispatch<SetStateAction<ChatContextMode>>;
  setPaperCharCount: Dispatch<SetStateAction<number>>;
  setMeasuredUsage: Dispatch<SetStateAction<ChatTokenUsage | null>>;
  setNotice: (message: string) => void;
  setError: (message: string) => void;
  handleNewSession: () => Promise<string | null>;
  handleCompactSession: () => Promise<void>;
  handleDeleteSession: (sessionId: string) => Promise<void>;
  handleSaveMessageToNote: (assistantMsg: ChatMessageItem) => Promise<void>;
  onToggleProfileDrawer: () => void;
}

export function usePaperChatStream({
  paperId,
  page,
  effectiveAuth,
  thinkingEffort,
  activeSessionId,
  messages,
  compacting,
  inputText,
  pendingAttachments,
  pendingLocalFiles,
  isNearBottomRef,
  setInputText,
  setPendingAttachments,
  setPendingLocalFiles,
  setSessions,
  setActiveSessionId,
  setMessages,
  setContextMode,
  setPaperCharCount,
  setMeasuredUsage,
  setNotice,
  setError,
  handleNewSession,
  handleCompactSession,
  handleDeleteSession,
  handleSaveMessageToNote,
  onToggleProfileDrawer,
}: UsePaperChatStreamParams) {
  const [streaming, setStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [streamingThinking, setStreamingThinking] = useState('');
  const [toolSteps, setToolSteps] = useState<ChatToolStep[]>([]);
  const [completedToolTraces, setCompletedToolTraces] = useState<Record<string, ChatToolStep[]>>({});
  const [completedThinkingTraces, setCompletedThinkingTraces] = useState<Record<string, string>>({});

  const abortRef = useRef<AbortController | null>(null);

  // Cleanup abort on unmount
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const abortStream = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const resetStreamState = useCallback(() => {
    abortRef.current?.abort();
    setStreaming(false);
    setStreamingText('');
    setStreamingThinking('');
    setToolSteps([]);
    setCompletedToolTraces({});
    setCompletedThinkingTraces({});
  }, []);

  const handleSend = useCallback(
    async (overridePrompt?: string): Promise<void> => {
      if (streaming || compacting) return;
      const content = (overridePrompt !== undefined ? overridePrompt : inputText).trim();
      const attachmentsToSend = pendingAttachments;
      const localFilesToSend = pendingLocalFiles;

      if (!content && attachmentsToSend.length === 0 && localFilesToSend.length === 0) {
        return;
      }
      if (!effectiveAuth) {
        setError('尚未配置 AI 模型，请先点击下方「API 设置」完成配置。');
        return;
      }

      setError('');
      setNotice('');

      let sid = activeSessionId;
      if (!sid) {
        try {
          const created = await createChatSession(paperId);
          sid = created.id;
          setSessions((prev) => [created, ...prev]);
          setActiveSessionId(created.id);
        } catch (err: unknown) {
          setError(errorText(err));
          return;
        }
      }

      const prevInput = inputText;
      const prevAttachments = pendingAttachments;
      const prevLocalFiles = pendingLocalFiles;
      if (overridePrompt === undefined) {
        setInputText('');
      }
      setPendingAttachments([]);
      setPendingLocalFiles([]);

      const badgeParts: string[] = [];
      if (localFilesToSend.length > 0) {
        badgeParts.push(
          `本地文件：${localFilesToSend.map((f) => f.relative_path || f.name).join('、')}`,
        );
      }
      const optimisticContent =
        badgeParts.length > 0
          ? `> ${badgeParts.join(' | ')}${content ? `\n\n${content}` : ''}`
          : content;

      const tempUserId = `temp_user_${Date.now()}`;
      const optimisticUser: ChatMessageItem = {
        id: tempUserId,
        session_id: sid,
        paper_id: paperId,
        role: 'user',
        content: optimisticContent,
        attachments: attachmentsToSend.map((a) => ({
          page_num: a.page_num,
          quote_text: a.quote_text,
          bbox: a.bbox ?? null,
          seq_id: a.seq_id ?? null,
          image_thumb_data_url: a.preview_url ?? a.image_data_url ?? null,
        })),
        model: null,
        created_at: new Date().toISOString(),
      };

      setMessages((prev) => [...prev, optimisticUser]);
      setStreaming(true);
      setStreamingText('');
      setStreamingThinking('');
      setToolSteps([]);
      isNearBottomRef.current = true;

      const controller = new AbortController();
      abortRef.current = controller;
      let receivedMeta = false;
      let receivedDone = false;
      let accumulated = '';
      let accumulatedThinking = '';
      let turnToolSteps: ChatToolStep[] = [];

      try {
        await streamChatMessage(
          paperId,
          sid,
          {
            ...effectiveAuth,
            content,
            attachments: attachmentsToSend.map((a) => ({
              page_num: a.page_num,
              quote_text: a.quote_text,
              bbox: a.bbox ?? null,
              seq_id: a.seq_id ?? null,
              image_data_url: a.image_data_url ?? null,
            })),
            local_files: localFilesToSend.map((lf) => ({
              name: lf.name,
              relative_path: lf.relative_path || '',
              content_text: lf.content_text,
            })),
            current_page: page,
            thinking_effort: thinkingEffort,
          },
          (event) => {
            if (event.type === 'meta') {
              receivedMeta = true;
              setContextMode(event.context_mode);
              setPaperCharCount(event.paper_char_count);
              if (event.notice) {
                setNotice(event.notice);
              }
              setMessages((prev) =>
                prev.map((m) => (m.id === tempUserId ? event.user_message : m)),
              );
              setSessions((prev) => {
                const rest = prev.filter((s) => s.id !== event.session.id);
                return [event.session, ...rest];
              });
            } else if (event.type === 'notice') {
              setNotice(event.message);
            } else if (event.type === 'tool_status') {
              if (event.status === 'running') {
                turnToolSteps = [
                  ...turnToolSteps,
                  {
                    id: `${event.round}-${event.tool}-${turnToolSteps.length}`,
                    tool: event.tool,
                    label: event.label,
                    status: 'running',
                    round: event.round,
                  },
                ];
              } else {
                const next = turnToolSteps.slice();
                let updatedIdx = -1;
                for (let i = next.length - 1; i >= 0; i -= 1) {
                  const candidate = next[i];
                  if (
                    candidate &&
                    candidate.round === event.round &&
                    candidate.tool === event.tool &&
                    candidate.status === 'running'
                  ) {
                    updatedIdx = i;
                    break;
                  }
                }
                if (updatedIdx >= 0) {
                  const targetStep = next[updatedIdx];
                  if (targetStep) {
                    next[updatedIdx] = {
                      ...targetStep,
                      label: event.label,
                      status: event.status,
                    };
                  }
                } else {
                  next.push({
                    id: `${event.round}-${event.tool}-${next.length}`,
                    tool: event.tool,
                    label: event.label,
                    status: event.status,
                    round: event.round,
                  });
                }
                turnToolSteps = next;
              }
              setToolSteps(turnToolSteps);
            } else if (event.type === 'thinking') {
              accumulatedThinking += event.delta;
              setStreamingThinking(accumulatedThinking);
            } else if (event.type === 'delta') {
              accumulated += event.delta;
              setStreamingText(accumulated);
            } else if (event.type === 'done') {
              receivedDone = true;
              const finishedSteps = turnToolSteps.slice();
              if (finishedSteps.length > 0) {
                setCompletedToolTraces((prev) => ({
                  ...prev,
                  [event.assistant_message.id]: finishedSteps,
                }));
              }
              const trimmedThinking = accumulatedThinking.trim();
              if (trimmedThinking) {
                setCompletedThinkingTraces((prev) => ({
                  ...prev,
                  [event.assistant_message.id]: trimmedThinking,
                }));
              }
              setMessages((prev) => [...prev, event.assistant_message]);
              if (event.token_usage) {
                setMeasuredUsage(event.token_usage);
              }
              setStreamingText('');
              setStreamingThinking('');
              setToolSteps([]);
              setSessions((prev) => {
                const rest = prev.filter((s) => s.id !== event.session.id);
                return [event.session, ...rest];
              });
            } else if (event.type === 'error') {
              setError(event.message);
            }
          },
          controller.signal,
        );

        if (!receivedDone && accumulated.trim()) {
          const partialId = `partial_${Date.now()}`;
          const trimmedThinking = accumulatedThinking.trim();
          if (trimmedThinking) {
            setCompletedThinkingTraces((prev) => ({
              ...prev,
              [partialId]: trimmedThinking,
            }));
          }
          setMessages((prev) => [
            ...prev,
            {
              id: partialId,
              session_id: sid,
              paper_id: paperId,
              role: 'assistant',
              content: accumulated.trim(),
              attachments: [],
              model: effectiveAuth.model ?? null,
              created_at: new Date().toISOString(),
            },
          ]);
        }
      } catch (err: unknown) {
        if (controller.signal.aborted) {
          if (accumulated.trim()) {
            const abortedId = `aborted_${Date.now()}`;
            const trimmedThinking = accumulatedThinking.trim();
            if (trimmedThinking) {
              setCompletedThinkingTraces((prev) => ({
                ...prev,
                [abortedId]: trimmedThinking,
              }));
            }
            setMessages((prev) => [
              ...prev,
              {
                id: abortedId,
                session_id: sid,
                paper_id: paperId,
                role: 'assistant',
                content: `${accumulated.trim()}\n\n*(已手动停止生成)*`,
                attachments: [],
                model: effectiveAuth.model ?? null,
                created_at: new Date().toISOString(),
              },
            ]);
          }
          setNotice('已停止本次生成。');
        } else {
          if (!receivedMeta) {
            setMessages((prev) => prev.filter((m) => m.id !== tempUserId));
            if (overridePrompt === undefined) setInputText(prevInput);
            setPendingAttachments(prevAttachments);
            setPendingLocalFiles(prevLocalFiles);
          }
          setError(errorText(err));
        }
      } finally {
        abortRef.current = null;
        setStreaming(false);
        setStreamingText('');
        setStreamingThinking('');
        setToolSteps([]);
      }
    },
    [
      activeSessionId,
      compacting,
      effectiveAuth,
      inputText,
      isNearBottomRef,
      page,
      paperId,
      pendingAttachments,
      pendingLocalFiles,
      setActiveSessionId,
      setContextMode,
      setError,
      setInputText,
      setMeasuredUsage,
      setMessages,
      setNotice,
      setPaperCharCount,
      setPendingAttachments,
      setPendingLocalFiles,
      setSessions,
      streaming,
      thinkingEffort,
    ],
  );

  const executeSlashCommand = useCallback(
    async (cmdId: SlashCommandDef['id']): Promise<void> => {
      setInputText('');
      if (cmdId === 'new') {
        await handleNewSession();
        return;
      }
      if (cmdId === 'compact') {
        await handleCompactSession();
        return;
      }
      if (cmdId === 'summary') {
        await handleSend(
          '请基于整篇论文，按「研究痛点 / 核心方法与关键公式 / 实验指标与提升 / 局限性」四部分给出精炼总结，并标注页码。',
        );
        return;
      }
      if (cmdId === 'latex') {
        if (pendingAttachments.length > 0) {
          await handleSend(
            '请将我圈选的公式或表格精确提取为干净可复制的 LaTeX / Markdown，并简要说明其中符号含义。',
          );
        } else {
          setNotice('提示：先用左下角「圈问」套索圈出公式或表格，再运行 /latex 效果最佳。');
        }
        return;
      }
      if (cmdId === 'note') {
        const latestAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
        if (!latestAssistant) {
          setNotice('当前对话还没有可记入笔记的 AI 回答。');
          return;
        }
        await handleSaveMessageToNote(latestAssistant);
        return;
      }
      if (cmdId === 'profile') {
        onToggleProfileDrawer();
        return;
      }
      if (cmdId === 'clear') {
        if (activeSessionId) {
          await handleDeleteSession(activeSessionId);
          setNotice('已清空当前对话。');
        } else {
          setMessages([]);
          setPendingAttachments([]);
        }
      }
    },
    [
      activeSessionId,
      handleCompactSession,
      handleDeleteSession,
      handleNewSession,
      handleSaveMessageToNote,
      handleSend,
      messages,
      onToggleProfileDrawer,
      pendingAttachments.length,
      setInputText,
      setMessages,
      setNotice,
      setPendingAttachments,
    ],
  );

  return {
    streaming,
    streamingText,
    streamingThinking,
    toolSteps,
    completedToolTraces,
    completedThinkingTraces,
    abortStream,
    resetStreamState,
    handleSend,
    executeSlashCommand,
  };
}
