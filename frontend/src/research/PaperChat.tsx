import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  AlertCircle,
  BookmarkPlus,
  BookOpenCheck,
  Brain,
  Check,
  ChevronDown,
  Copy,
  FileText,
  Folder,
  History,
  Image as ImageIcon,
  Loader2,
  Minimize2,
  Plus,
  SendHorizontal,
  Settings,
  Sparkles,
  Square,
  Trash2,
  UserRound,
  X,
} from 'lucide-react';
import {
  compactChatSession,
  createChatSession,
  deleteChatSession,
  errorText,
  getChatSession,
  getReaderProfile,
  listChatSessions,
  pageImage,
  saveReaderProfile,
  streamChatMessage,
  type ChatAttachmentDraft,
  type ChatContextMode,
  type ChatLocalFileDraft,
  type ChatMessageItem,
  type ChatSessionSummary,
  type ChatTokenUsage,
  type ModelConfig,
  type ThinkingEffort,
  type ToolTarget,
} from './api';
import type { PaperTools } from './ResearchTools';
import { ChatContextPickerModal } from './ChatContextPickerModal';
import { computeContextUsageSummary, formatTokenCount } from './chatContextUsage';
import { ReaderProfileDrawer } from './ReaderProfileDrawer';
import { Dialog, ErrorLine } from './Shared';
import { renderMarkdownNodes, type RenderMarkdownOptions } from '../utils/markdown';
import { VoiceInputButton } from '../components/VoiceInputButton';
import { insertTextAtCursor } from '../utils/voiceRecorder';

interface SlashCommandDef {
  id: 'compact' | 'new' | 'summary' | 'latex' | 'note' | 'profile' | 'clear';
  cmd: string;
  label: string;
  desc: string;
}

const SLASH_COMMANDS: readonly SlashCommandDef[] = [
  {
    id: 'compact',
    cmd: '/compact',
    label: '压缩上下文',
    desc: '将此前冗长问答与旧截图浓缩为摘要，省 Token 不断思路',
  },
  {
    id: 'new',
    cmd: '/new',
    label: '新开对话',
    desc: '开启空白新会话，清空历史轮次并保留整篇论文上下文',
  },
  {
    id: 'summary',
    cmd: '/summary',
    label: '总结全文',
    desc: '梳理核心痛点、方法框架、关键创新与实验结论',
  },
  {
    id: 'latex',
    cmd: '/latex',
    label: '提取 LaTeX / 表格',
    desc: '将当前圈选的公式或表格转为干净可复制的 LaTeX / Markdown',
  },
  {
    id: 'note',
    cmd: '/note',
    label: '存入精读笔记',
    desc: '将最近一条 AI 回答一键记入右侧精读笔记并带页码锚点',
  },
  {
    id: 'profile',
    cmd: '/profile',
    label: '个人阅读画像',
    desc: '编辑全库跨论文生效的个人研究背景与回答偏好',
  },
  {
    id: 'clear',
    cmd: '/clear',
    label: '清空当前对话',
    desc: '删除当前会话记录并重置为空白会话',
  },
];

const ATTACHMENT_QUICK_PROMPTS: ReadonlyArray<{ label: string; prompt: string }> = [
  { label: '解释这段', prompt: '请结合整篇论文，清晰解释我圈选的这段内容。' },
  { label: '推导公式', prompt: '请结合前文符号定义，逐步推导并解释圈选中的公式与物理含义。' },
  { label: '转 LaTeX', prompt: '请将圈选中的公式或表格准确提取为干净可复制的 LaTeX / Markdown。' },
  { label: '结合全文', prompt: '请说明圈选内容与本文核心方法、实验结论之间的联系。' },
];

const MAX_ATTACHMENTS = 3;
const THINKING_EFFORT_STORAGE_KEY = 'paperlens.chat.thinkingEffort';

interface ThinkingEffortOption {
  value: ThinkingEffort;
  shortLabel: string;
  label: string;
  desc: string;
}

const THINKING_EFFORT_OPTIONS: readonly ThinkingEffortOption[] = [
  { value: 'off', shortLabel: '关', label: '关 · 极速', desc: '关闭深度思考，直出答案最快' },
  { value: 'low', shortLabel: '轻', label: '轻', desc: '轻度推理，兼顾速度与条理' },
  { value: 'medium', shortLabel: '中', label: '中 · 推荐', desc: '均衡深度思考与响应耗时' },
  { value: 'high', shortLabel: '深', label: '深 · 推导', desc: '深入推导公式与多步论证' },
];

function isThinkingEffort(value: unknown): value is ThinkingEffort {
  return value === 'off' || value === 'low' || value === 'medium' || value === 'high';
}

function readStoredThinkingEffort(): ThinkingEffort {
  try {
    const raw = window.localStorage.getItem(THINKING_EFFORT_STORAGE_KEY);
    if (isThinkingEffort(raw)) {
      return raw;
    }
  } catch {
    // Ignore storage read errors
  }
  return 'medium';
}

type ChatMarkdownOptions = RenderMarkdownOptions & {
  onPageCiteClick?: (pageNum: number) => void;
  maxPageCount?: number;
};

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

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  if (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  ) {
    return `${hh}:${mm}`;
  }
  return `${date.getMonth() + 1}/${date.getDate()} ${hh}:${mm}`;
}

function extractCitedPages(markdown: string, pageCount: number): number[] {
  const found: number[] = [];
  const seen = new Set<number>();
  const re = /\bP\.(\d{1,4})\b/g;
  let match: RegExpExecArray | null = re.exec(markdown);
  while (match !== null) {
    const num = Number(match[1]);
    if (Number.isInteger(num) && num >= 1 && num <= pageCount && !seen.has(num)) {
      seen.add(num);
      found.push(num);
      if (found.length >= 8) break;
    }
    match = re.exec(markdown);
  }
  return found;
}

function buildAttachmentFromTarget(
  paperId: string,
  target: ToolTarget,
  fallbackPage: number,
): ChatAttachmentDraft | null {
  const pageNum = Math.max(1, target.draft?.pageNum ?? fallbackPage);
  const quoteText = (target.draft?.sourceText ?? '').trim();
  const hasImage = Boolean(target.annotatedImageUrl);
  const hasBox = Boolean(target.box);
  if (!hasImage && !hasBox && !quoteText) {
    return null;
  }
  const previewUrl =
    target.annotatedImageUrl ||
    (target.box ? pageImage(paperId, pageNum, target.box) : null);
  return {
    id: `att_${target.attachmentNonce ?? Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    page_num: pageNum,
    quote_text: quoteText.slice(0, 4000),
    bbox: target.box ?? null,
    seq_id: target.draft?.seqId ?? null,
    image_data_url: target.annotatedImageUrl ?? null,
    preview_url: previewUrl,
  };
}

interface ChatToolStep {
  id: string;
  tool: string;
  label: string;
  status: 'running' | 'done' | 'error';
  round: number;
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

export function PaperChat({
  paper,
  papers,
  page,
  target,
  auth,
  availableModels = [],
  onClose,
  onSettings,
  saveCard,
  jump,
}: PaperTools) {
  const [sessions, setSessions] = useState<ChatSessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [contextMode, setContextMode] = useState<ChatContextMode>('full');
  const [paperCharCount, setPaperCharCount] = useState(0);
  const [measuredUsage, setMeasuredUsage] = useState<ChatTokenUsage | null>(null);
  const [contextPopoverOpen, setContextPopoverOpen] = useState(false);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [sessionsDrawerOpen, setSessionsDrawerOpen] = useState(false);
  const [profileDrawerOpen, setProfileDrawerOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [readerProfile, setReaderProfile] = useState('');
  const [profileLoading, setProfileLoading] = useState(true);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileError, setProfileError] = useState('');

  const [inputText, setInputText] = useState(() => target.initialPrompt ?? '');
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachmentDraft[]>(() => {
    const initial = buildAttachmentFromTarget(paper.id, target, page);
    return initial ? [initial] : [];
  });
  const [selectedRefPaperIds, setSelectedRefPaperIds] = useState<string[]>([]);
  const [pendingLocalFiles, setPendingLocalFiles] = useState<ChatLocalFileDraft[]>([]);
  const [selectedModel, setSelectedModel] = useState<string>(() => auth?.model ?? '');
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [thinkingEffort, setThinkingEffort] = useState<ThinkingEffort>(readStoredThinkingEffort);
  const [effortMenuOpen, setEffortMenuOpen] = useState(false);

  const [streaming, setStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [streamingThinking, setStreamingThinking] = useState('');
  const [toolSteps, setToolSteps] = useState<ChatToolStep[]>([]);
  const [completedToolTraces, setCompletedToolTraces] = useState<Record<string, ChatToolStep[]>>({});
  const [completedThinkingTraces, setCompletedThinkingTraces] = useState<Record<string, string>>({});
  const [compacting, setCompacting] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const [slashActiveIdx, setSlashActiveIdx] = useState(0);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [deletingSessionId, setDeletingSessionId] = useState<string | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const messagesBoxRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const modelMenuRef = useRef<HTMLDivElement | null>(null);
  const effortMenuRef = useRef<HTMLDivElement | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const lastTargetNonceRef = useRef<number | undefined>(target.attachmentNonce);
  const prevPaperIdRef = useRef<string>(paper.id);
  const isNearBottomRef = useRef(true);

  useEffect(() => {
    if (auth?.model && !selectedModel) {
      setSelectedModel(auth.model);
    }
  }, [auth?.model, selectedModel]);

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
      .catch((err) => {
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

  const handleSaveReaderProfile = useCallback(async (nextContent: string): Promise<boolean> => {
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
    } catch (err) {
      setProfileError(errorText(err));
      return false;
    } finally {
      setProfileSaving(false);
    }
  }, []);

  const effectiveAuth: ModelConfig | null = useMemo(() => {
    if (!auth) return null;
    if (selectedModel && selectedModel !== auth.model) {
      return { ...auth, model: selectedModel };
    }
    return auth;
  }, [auth, selectedModel]);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId],
  );

  const currentEffortOption = useMemo(
    () =>
      THINKING_EFFORT_OPTIONS.find((opt) => opt.value === thinkingEffort) ??
      THINKING_EFFORT_OPTIONS[2]!,
    [thinkingEffort],
  );

  const { activeMsgCount } = useMemo(() => {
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
    return { activeMsgCount: count };
  }, [messages]);

  const contextUsage = useMemo(
    () =>
      computeContextUsageSummary({
        modelName: effectiveAuth?.model ?? '',
        paperCharCount,
        pageCount: paper.page_count,
        contextMode,
        readerProfile,
        messages,
        inputText,
        pendingAttachments,
        selectedRefPaperCount: selectedRefPaperIds.length,
        pendingLocalFiles,
        measuredUsage,
      }),
    [
      contextMode,
      effectiveAuth?.model,
      inputText,
      measuredUsage,
      messages,
      paper.page_count,
      paperCharCount,
      pendingAttachments,
      pendingLocalFiles,
      readerProfile,
      selectedRefPaperIds.length,
    ],
  );

  const selectedRefPapers = useMemo(() => {
    if (selectedRefPaperIds.length === 0) return [];
    const byId = new Map(papers.map((p) => [p.id, p]));
    return selectedRefPaperIds
      .map((id) => byId.get(id))
      .filter((item): item is NonNullable<typeof item> => Boolean(item));
  }, [papers, selectedRefPaperIds]);

  const attachedContextCount = selectedRefPaperIds.length + pendingLocalFiles.length;

  const chatMdOptions = useMemo<ChatMarkdownOptions>(
    () => ({
      onPageCiteClick: (pNum: number) => jump(paper.id, pNum),
      maxPageCount: paper.page_count,
    }),
    [jump, paper.id, paper.page_count],
  );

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

  // Load sessions whenever paper changes
  useEffect(() => {
    let alive = true;
    const switchedPaper = prevPaperIdRef.current !== paper.id;
    prevPaperIdRef.current = paper.id;
    if (switchedPaper) {
      abortRef.current?.abort();
      setStreaming(false);
      setStreamingText('');
      setStreamingThinking('');
      setToolSteps([]);
      setCompletedToolTraces({});
      setCompletedThinkingTraces({});
      setPendingAttachments([]);
      setSelectedRefPaperIds([]);
      setPendingLocalFiles([]);
      setPaperCharCount(0);
      setMeasuredUsage(null);
      setNotice('');
      setError('');
      setSessionsDrawerOpen(false);
      setContextPopoverOpen(false);
    }

    setLoadingSessions(true);
    void listChatSessions(paper.id)
      .then(async (list) => {
        if (!alive) return;
        setSessions(list);
        const latest = list[0];
        if (latest) {
          setActiveSessionId(latest.id);
          setLoadingMessages(true);
          try {
            const detail = await getChatSession(paper.id, latest.id);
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
  }, [paper.id]);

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

  // Auto-resize textarea height cleanly
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(140, Math.max(38, el.scrollHeight))}px`;
  }, [inputText]);

  useEffect(() => {
    try {
      window.localStorage.setItem(THINKING_EFFORT_STORAGE_KEY, thinkingEffort);
    } catch {
      // Ignore storage write errors
    }
  }, [thinkingEffort]);

  useEffect(() => {
    if (!modelMenuOpen && !effortMenuOpen && !contextPopoverOpen) return;
    const onPointerDown = (ev: MouseEvent) => {
      const targetNode = ev.target as Node;
      if (modelMenuOpen && modelMenuRef.current && !modelMenuRef.current.contains(targetNode)) {
        setModelMenuOpen(false);
      }
      if (effortMenuOpen && effortMenuRef.current && !effortMenuRef.current.contains(targetNode)) {
        setEffortMenuOpen(false);
      }
      if (
        contextPopoverOpen &&
        contextMenuRef.current &&
        !contextMenuRef.current.contains(targetNode)
      ) {
        setContextPopoverOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setModelMenuOpen(false);
        setEffortMenuOpen(false);
        setContextPopoverOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [modelMenuOpen, effortMenuOpen, contextPopoverOpen]);

  // Auto-scroll message viewport when near bottom
  useEffect(() => {
    if (isNearBottomRef.current) {
      messagesEndRef.current?.scrollIntoView({ behavior: streaming ? 'auto' : 'smooth', block: 'end' });
    }
  }, [messages.length, streamingText, streamingThinking.length, streaming, toolSteps.length]);

  // Cleanup abort on unmount
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleMessagesScroll = () => {
    const box = messagesBoxRef.current;
    if (!box) return;
    const distFromBottom = box.scrollHeight - box.scrollTop - box.clientHeight;
    isNearBottomRef.current = distFromBottom < 80;
  };

  const handleSelectSession = async (sessionId: string) => {
    if (streaming || compacting) return;
    setSessionsDrawerOpen(false);
    if (sessionId === activeSessionId) return;
    setError('');
    setNotice('');
    setActiveSessionId(sessionId);
    setLoadingMessages(true);
    try {
      const detail = await getChatSession(paper.id, sessionId);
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
  };

  const handleNewSession = useCallback(async (): Promise<string | null> => {
    if (streaming || compacting) return null;
    setError('');
    setNotice('');
    setSessionsDrawerOpen(false);
    setProfileDrawerOpen(false);
    setContextPopoverOpen(false);
    try {
      const created = await createChatSession(paper.id);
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
  }, [compacting, paper.id, streaming]);

  const handleDeleteSession = async (sessionId: string) => {
    if (streaming || compacting) return;
    setDeletingSessionId(sessionId);
    setError('');
    try {
      await deleteChatSession(paper.id, sessionId);
      const remaining = sessions.filter((s) => s.id !== sessionId);
      setSessions(remaining);
      if (activeSessionId === sessionId) {
        const nextSession = remaining[0];
        if (nextSession) {
          setActiveSessionId(nextSession.id);
          const detail = await getChatSession(paper.id, nextSession.id);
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
  };

  const handleCompactSession = useCallback(async (): Promise<void> => {
    if (streaming || compacting) return;
    setContextPopoverOpen(false);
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
      const res = await compactChatSession(paper.id, activeSessionId, effectiveAuth);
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
  }, [activeSessionId, compacting, effectiveAuth, paper.id, streaming]);

  const handleSaveMessageToNote = useCallback(
    async (assistantMsg: ChatMessageItem): Promise<void> => {
      const msgIdx = messages.findIndex((m) => m.id === assistantMsg.id);
      const prevUserMsg =
        msgIdx > 0
          ? [...messages.slice(0, msgIdx)].reverse().find((m) => m.role === 'user')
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
    [messages, page, paper.page_count, saveCard],
  );

  const handleSend = useCallback(
    async (overridePrompt?: string): Promise<void> => {
      if (streaming || compacting) return;
      const content = (overridePrompt !== undefined ? overridePrompt : inputText).trim();
      const attachmentsToSend = pendingAttachments;
      const refPaperIdsToSend = selectedRefPaperIds;
      const localFilesToSend = pendingLocalFiles;

      if (
        !content &&
        attachmentsToSend.length === 0 &&
        refPaperIdsToSend.length === 0 &&
        localFilesToSend.length === 0
      ) {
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
          const created = await createChatSession(paper.id);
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
      const prevRefPaperIds = selectedRefPaperIds;
      const prevLocalFiles = pendingLocalFiles;
      if (overridePrompt === undefined) {
        setInputText('');
      }
      setPendingAttachments([]);
      setSelectedRefPaperIds([]);
      setPendingLocalFiles([]);

      const badgeParts: string[] = [];
      if (refPaperIdsToSend.length > 0) {
        const titles = refPaperIdsToSend
          .map((id) => papers.find((p) => p.id === id)?.title ?? id)
          .map((t) => `《${t}》`)
          .join('、');
        badgeParts.push(`参考论文：${titles}`);
      }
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
        paper_id: paper.id,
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
          paper.id,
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
            context_paper_ids: refPaperIdsToSend,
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
              paper_id: paper.id,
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
                paper_id: paper.id,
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
            setSelectedRefPaperIds(prevRefPaperIds);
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
      page,
      paper.id,
      papers,
      pendingAttachments,
      pendingLocalFiles,
      selectedRefPaperIds,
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
        setSessionsDrawerOpen(false);
        setProfileDrawerOpen((prev) => !prev);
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
      handleNewSession,
      handleSaveMessageToNote,
      handleSend,
      messages,
      pendingAttachments.length,
    ],
  );

  const handleTextareaKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (slashMenuOpen && filteredSlashCommands.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSlashActiveIdx((idx) => (idx + 1) % filteredSlashCommands.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSlashActiveIdx((idx) => (idx - 1 + filteredSlashCommands.length) % filteredSlashCommands.length);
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
          void executeSlashCommand(chosen.id);
        }
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      // Exact slash command match even if menu wasn't open
      const exact = SLASH_COMMANDS.find((c) => c.cmd === inputText.trim().toLowerCase());
      if (exact) {
        void executeSlashCommand(exact.id);
      } else {
        void handleSend();
      }
    }
  };

  const handleCopy = async (msg: ChatMessageItem) => {
    try {
      await navigator.clipboard.writeText(msg.content);
      setCopiedId(msg.id);
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === msg.id ? null : cur));
      }, 1800);
    } catch {
      setError('复制失败，请手动选中复制。');
    }
  };

  const headerActions = (
    <div className="pl-chat-header-actions">
      <button
        type="button"
        className="pl-small pl-chat-head-btn"
        disabled={streaming || compacting}
        onClick={() => void handleNewSession()}
        title="开启空白新对话（/new）"
      >
        <Plus size={14} />
        <span>新对话</span>
      </button>
      <button
        type="button"
        className={`pl-small pl-chat-head-btn ${profileDrawerOpen ? 'chosen' : ''}`}
        aria-pressed={profileDrawerOpen}
        onClick={() => {
          setSessionsDrawerOpen(false);
          setProfileDrawerOpen((prev) => !prev);
        }}
        title={
          readerProfile.trim()
            ? '编辑个人阅读画像（已启用，跨论文生效 · /profile）'
            : '设置个人阅读画像（跨论文生效 · /profile）'
        }
      >
        <UserRound size={14} />
        <span>画像</span>
        {readerProfile.trim().length > 0 && (
          <span className="pl-chat-profile-dot" aria-label="已填写阅读画像" />
        )}
      </button>
      <button
        type="button"
        className={`pl-small pl-chat-head-btn ${sessionsDrawerOpen ? 'chosen' : ''}`}
        aria-pressed={sessionsDrawerOpen}
        onClick={() => {
          setProfileDrawerOpen(false);
          setSessionsDrawerOpen((prev) => !prev);
        }}
        title="切换或管理本篇论文的历史会话"
      >
        <History size={14} />
        <span>会话{sessions.length > 0 ? ` (${sessions.length})` : ''}</span>
      </button>
    </div>
  );

  return (
    <Dialog
      title="论文 AI 对话"
      icon={<Sparkles size={18} />}
      description={activeSession ? activeSession.title : paper.title}
      onClose={onClose}
      preventClose={streaming || compacting}
      size="ask pl-chat-dialog"
      actions={headerActions}
      floatable
      defaultFloating
    >
      <div className="pl-chat-shell">
        {/* Compact Full-Paper Context & Model Ribbon */}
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
                ? `全文已载入 · ${paper.page_count} 页`
                : `长文智能聚焦 · ${paper.page_count} 页`}
            </span>
            {activeSession?.has_compaction && (
              <span className="pl-chat-compact-pill" title="已执行 /compact 上下文压缩">
                <Minimize2 size={11} />
                已压缩
              </span>
            )}
            <div className="pl-chat-ctx-meter-wrap" ref={contextMenuRef}>
              <button
                type="button"
                className={`pl-chat-ctx-usage-btn is-${contextUsage.level}`}
                aria-label="查看上下文用量详情"
                aria-expanded={contextPopoverOpen}
                onClick={() => {
                  setEffortMenuOpen(false);
                  setModelMenuOpen(false);
                  setContextPopoverOpen((v) => !v);
                }}
                title={`上下文已用约 ${formatTokenCount(contextUsage.usedTokens)} / ${formatTokenCount(contextUsage.windowTokens)} tokens (${contextUsage.percent}%)${contextUsage.isMeasured ? ' · 含实测值' : ' · 估算值'}，点击查看明细`}
              >
                <span className="pl-chat-ctx-bar" aria-hidden="true">
                  <span
                    className="pl-chat-ctx-bar-fill"
                    style={{ width: `${Math.max(4, contextUsage.percent)}%` }}
                  />
                </span>
                <span className="pl-chat-ctx-usage-text">
                  {contextUsage.percent}% · {formatTokenCount(contextUsage.usedTokens)}/
                  {formatTokenCount(contextUsage.windowTokens)}
                </span>
              </button>
              {contextPopoverOpen && (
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
                    <strong>{contextUsage.percent}%</strong>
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
                  {activeSessionId && activeMsgCount >= 2 && (
                    <button
                      type="button"
                      className="pl-small pl-chat-ctx-compact-btn"
                      disabled={streaming || compacting}
                      onClick={() => void handleCompactSession()}
                    >
                      <Minimize2 size={12} />
                      <span>立即压缩上下文（/compact）</span>
                    </button>
                  )}
                </div>
              )}
            </div>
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
                  disabled={streaming || compacting}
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
                            setThinkingEffort(opt.value);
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
                  disabled={streaming || compacting}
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
                            setSelectedModel(m);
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

        {/* Collapsible Reader Profile Drawer */}
        {profileDrawerOpen && (
          <ReaderProfileDrawer
            value={readerProfile}
            loading={profileLoading}
            saving={profileSaving}
            error={profileError}
            onSave={handleSaveReaderProfile}
            onClose={() => setProfileDrawerOpen(false)}
          />
        )}

        {/* Collapsible Session Switcher Drawer */}
        {sessionsDrawerOpen && (
          <div className="pl-chat-sessions-drawer" role="region" aria-label="论文对话会话列表">
            <div className="pl-chat-sessions-head">
              <strong>本篇历史会话 ({sessions.length})</strong>
              <button
                type="button"
                className="pl-link"
                disabled={streaming || compacting}
                onClick={() => void handleNewSession()}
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
                        onClick={() => void handleSelectSession(s.id)}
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
                        disabled={deletingSessionId === s.id || streaming || compacting}
                        onClick={() => void handleDeleteSession(s.id)}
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
        )}

        {/* Messages Thread */}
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
                                onClick={() => setLightboxUrl(att.image_thumb_data_url)}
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
                                onClick={() => jump(paper.id, att.page_num, att.seq_id ?? undefined)}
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

            const citedPages = extractCitedPages(msg.content, paper.page_count);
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
                        onClick={() => void handleCopy(msg)}
                      >
                        {copiedId === msg.id ? <Check size={12} /> : <Copy size={12} />}
                        <span>{copiedId === msg.id ? '已复制' : '复制'}</span>
                      </button>
                      <button
                        type="button"
                        className="pl-chat-action-btn"
                        onClick={() => void handleSaveMessageToNote(msg)}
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
                              onClick={() => jump(paper.id, pNum)}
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

        {/* Inline Notice / Error */}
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

        {/* Composer */}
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
                    onClick={() => void executeSlashCommand(item.id)}
                  >
                    <span className="pl-slash-cmd">{item.cmd}</span>
                    <span className="pl-slash-label">{item.label}</span>
                    <span className="pl-slash-desc">{item.desc}</span>
                  </button>
                ))
              )}
            </div>
          )}

          {/* Pending Attachments, Reference Papers & Local Files Tray */}
          {(pendingAttachments.length > 0 ||
            selectedRefPapers.length > 0 ||
            pendingLocalFiles.length > 0) && (
            <div className="pl-chat-att-tray">
              <div className="pl-chat-att-chips">
                {pendingAttachments.map((att) => (
                  <div key={att.id} className="pl-chat-att-chip">
                    {att.preview_url ? (
                      <button
                        type="button"
                        className="pl-chat-att-chip-thumb"
                        onClick={() => setLightboxUrl(att.preview_url ?? null)}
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

                {selectedRefPapers.map((rp) => (
                  <div key={rp.id} className="pl-chat-att-chip is-context-chip">
                    <span className="pl-chat-att-chip-icon is-ref">
                      <Folder size={13} />
                    </span>
                    <div className="pl-chat-att-chip-body">
                      <span className="pl-chat-att-chip-page">
                        文库参考{rp.group_name ? ` · ${rp.group_name}` : ''}
                      </span>
                      <span className="pl-chat-att-chip-text">{rp.title}</span>
                    </div>
                    <button
                      type="button"
                      className="pl-chat-att-chip-del"
                      aria-label={`移除参考论文 ${rp.title}`}
                      onClick={() =>
                        setSelectedRefPaperIds((prev) => prev.filter((id) => id !== rp.id))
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
                      onClick={() => void handleSend(q.prompt)}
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
            <button
              type="button"
              className={`pl-chat-attach-trigger${attachedContextCount > 0 ? ' has-items' : ''}`}
              disabled={streaming || compacting}
              title="添加文库论文/分组或本地文件/文件夹"
              aria-label="添加参考文件或文件夹"
              onClick={() => {
                setContextPopoverOpen(false);
                setEffortMenuOpen(false);
                setModelMenuOpen(false);
                setPickerOpen(true);
              }}
            >
              <Plus size={15} />
              {attachedContextCount > 0 && (
                <span className="pl-chat-attach-count">{attachedContextCount}</span>
              )}
            </button>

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
                pendingAttachments.length > 0 || attachedContextCount > 0
                  ? '针对附带资料提问（留空直接回车亦可解读），输入 / 呼出命令…'
                  : '向整篇论文提问，输入 / 呼出命令（Enter 发送）…'
              }
            />

            <div className="pl-chat-input-tools">
              <VoiceInputButton
                size="sm"
                auth={effectiveAuth}
                contextHint={paper.title}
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
                  onClick={() => abortRef.current?.abort()}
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
                      selectedRefPaperIds.length === 0 &&
                      pendingLocalFiles.length === 0)
                  }
                  onClick={() => {
                    const exact = SLASH_COMMANDS.find(
                      (c) => c.cmd === inputText.trim().toLowerCase(),
                    );
                    if (exact) {
                      void executeSlashCommand(exact.id);
                    } else {
                      void handleSend();
                    }
                  }}
                >
                  {compacting ? <Loader2 size={15} className="spin" /> : <SendHorizontal size={15} />}
                </button>
              )}
            </div>
          </div>
        </div>

        {pickerOpen && (
          <ChatContextPickerModal
            currentPaperId={paper.id}
            currentPage={page}
            papers={papers}
            selectedPaperIds={selectedRefPaperIds}
            localFiles={pendingLocalFiles}
            imageAttachmentsCount={pendingAttachments.length}
            maxImageAttachments={MAX_ATTACHMENTS}
            onChangeSelectedPaperIds={setSelectedRefPaperIds}
            onAddLocalFiles={(nextFiles) =>
              setPendingLocalFiles((prev) => [...prev, ...nextFiles])
            }
            onRemoveLocalFile={(id) =>
              setPendingLocalFiles((prev) => prev.filter((item) => item.id !== id))
            }
            onAddLocalImages={(nextImages) =>
              setPendingAttachments((prev) => [...prev, ...nextImages].slice(0, MAX_ATTACHMENTS))
            }
            onClose={() => setPickerOpen(false)}
          />
        )}
      </div>

      {lightboxUrl && (
        <div
          className="pl-chat-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="放大查看圈选截图"
          onClick={() => setLightboxUrl(null)}
        >
          <img src={lightboxUrl} alt="圈选原图" onClick={(e) => e.stopPropagation()} />
          <button
            type="button"
            className="pl-chat-lightbox-close"
            aria-label="关闭预览"
            onClick={() => setLightboxUrl(null)}
          >
            <X size={18} />
          </button>
        </div>
      )}
    </Dialog>
  );
}
