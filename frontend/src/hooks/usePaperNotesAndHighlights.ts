import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import {
  exportPaperArchive,
  generateAiNoteSummary,
  generatePaperDigest,
  getPaperDigest,
  getPaperSymbols,
} from '../api/client';
import {
  deleteHighlight,
  patchHighlight,
  recognize,
  type HighlightItem,
  type HighlightPatchInput,
} from '../research/api';
import type { QuickNoteSaveOptions } from '../components/QuickNotePopover';
import type {
  AiNoteSummaryRequest,
  NoteCategory,
  NoteItem,
  PageJumpRequest,
  PaperDigestResponse,
  PaperSummary,
  PaperSymbolItem,
  QuickNoteDraft,
  SentenceItem,
  ToastKind,
} from '../types/paper';
import { formatQuickNoteMarkdown, getNoteCategoryLabel } from '../utils/noteCards';
import { NoteSync } from '../utils/noteSync';
import { copyTextToClipboard, type NotesPanelTab } from './appHelpers';

export interface UsePaperNotesAndHighlightsOptions {
  activePaper: PaperSummary | null;
  sentencesRef: MutableRefObject<SentenceItem[]>;
  buildAiNoteAuthPayload: () => Pick<
    AiNoteSummaryRequest,
    'use_server_default' | 'base_url' | 'api_key' | 'model'
  > | null;
  currentPageNumRef: MutableRefObject<number>;
  setCurrentPageNum: Dispatch<SetStateAction<number>>;
  setJumpToPageRequest: Dispatch<SetStateAction<PageJumpRequest | null>>;
  notify: (kind: ToastKind, title: string, detail?: string) => void;
}

export function usePaperNotesAndHighlights(opts: UsePaperNotesAndHighlightsOptions) {
  const {
    activePaper,
    sentencesRef,
    buildAiNoteAuthPayload,
    currentPageNumRef,
    setCurrentPageNum,
    setJumpToPageRequest,
    notify,
  } = opts;

  // Notes state
  const [noteContent, setNoteContent] = useState('');
  const [noteUpdatedAt, setNoteUpdatedAt] = useState<string | null>(null);
  const [noteSaveState, setNoteSaveState] = useState<'saved' | 'saving' | 'dirty' | 'error'>('saved');
  const [notesOpen, setNotesOpen] = useState(false);
  const [noteConflict, setNoteConflict] = useState<NoteItem | undefined>();
  const activeNoteId = useRef<string | null>(null);

  // Quick note & AI summary state
  const [quickNoteDraft, setQuickNoteDraft] = useState<QuickNoteDraft | null>(null);
  const [isAiNoteSummarizing, setIsAiNoteSummarizing] = useState(false);
  const [isGeneratingPaperSummary, setIsGeneratingPaperSummary] = useState(false);

  // Symbols drawer state
  const [symbolsOpen, setSymbolsOpen] = useState(false);
  const [symbolItems, setSymbolItems] = useState<PaperSymbolItem[]>([]);
  const [symbolsLoading, setSymbolsLoading] = useState(false);
  const [symbolsError, setSymbolsError] = useState<string | null>(null);
  const loadedSymbolsPaperIdRef = useRef<string | null>(null);
  const symbolsRequestTokenRef = useRef(0);

  // Digest & Archive export state
  const [digest, setDigest] = useState<PaperDigestResponse | null>(null);
  const [isDigestLoading, setIsDigestLoading] = useState(false);
  const [isDigestRefiningAi, setIsDigestRefiningAi] = useState(false);
  const [digestError, setDigestError] = useState<string | null>(null);
  const [requestedNotesTab, setRequestedNotesTab] = useState<NotesPanelTab | null>(null);
  const [requestedNotesTabNonce, setRequestedNotesTabNonce] = useState(0);
  const [isExportingArchive, setIsExportingArchive] = useState(false);
  const digestRequestTokenRef = useRef(0);
  const digestRef = useRef<PaperDigestResponse | null>(null);
  digestRef.current = digest;
  const isDigestLoadingRef = useRef(false);
  isDigestLoadingRef.current = isDigestLoading;
  const isDigestRefiningAiRef = useRef(false);
  isDigestRefiningAiRef.current = isDigestRefiningAi;
  const isExportingArchiveRef = useRef(false);
  isExportingArchiveRef.current = isExportingArchive;

  // Persistent PDF highlights
  const [highlights, setHighlights] = useState<HighlightItem[]>([]);
  const [focusedHighlight, setFocusedHighlight] = useState<{
    id: string;
    pageNum: number;
    nonce: number;
  } | null>(null);

  const noteSync = useMemo(
    () =>
      new NoteSync(
        (id, snapshot) => {
          if (activeNoteId.current !== id) return;
          setNoteContent(snapshot.content);
          setNoteUpdatedAt(snapshot.updatedAt);
          setNoteSaveState(snapshot.status);
          setNoteConflict(snapshot.conflict);
          if (snapshot.status === 'error') setNotesOpen(true);
        },
        (id, reason) => {
          notify(
            'error',
            activeNoteId.current === id ? '笔记未同步' : '其他论文的笔记未同步',
            reason,
          );
        },
      ),
    [notify],
  );

  useEffect(() => {
    const hide = () => {
      if (document.hidden) noteSync.flushAll();
    };
    window.addEventListener('pagehide', noteSync.flushAll);
    window.addEventListener('online', noteSync.flushAll);
    document.addEventListener('visibilitychange', hide);
    return () => {
      noteSync.flushAll();
      window.removeEventListener('pagehide', noteSync.flushAll);
      window.removeEventListener('online', noteSync.flushAll);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [noteSync]);

  const resetNotesDomainForPaperChange = useCallback(
    (hasNextPaper: boolean): void => {
      noteSync.flushAll();
      setQuickNoteDraft(null);
      setHighlights([]);
      setFocusedHighlight(null);
      symbolsRequestTokenRef.current += 1;
      loadedSymbolsPaperIdRef.current = null;
      setSymbolItems([]);
      setSymbolsError(null);
      setSymbolsLoading(false);
      digestRequestTokenRef.current += 1;
      digestRef.current = null;
      isDigestLoadingRef.current = false;
      isDigestRefiningAiRef.current = false;
      setDigest(null);
      setIsDigestLoading(false);
      setIsDigestRefiningAi(false);
      setDigestError(null);
      setRequestedNotesTab(null);
      if (!hasNextPaper) {
        setSymbolsOpen(false);
        activeNoteId.current = null;
        setNoteConflict(undefined);
        setNoteContent('');
        setNoteSaveState('saved');
        setNoteUpdatedAt(null);
      }
    },
    [noteSync],
  );

  const handleSaveNoteNow = useCallback(async (): Promise<void> => {
    if (activePaper) await noteSync.flush(activePaper.id);
  }, [activePaper, noteSync]);

  const handleNoteContentChange = useCallback(
    (next: string): void => {
      if (activePaper) noteSync.edit(activePaper.id, next);
    },
    [activePaper, noteSync],
  );

  const appendNoteMarkdown = useCallback(
    async (entryMarkdown: string, toastTitle: string, toastDetail?: string): Promise<void> => {
      if (!activePaper) {
        return;
      }
      const ok = await noteSync.append(activePaper.id, entryMarkdown.trim());
      if (ok) notify('success', toastTitle, toastDetail);
    },
    [activePaper, noteSync, notify],
  );

  const handleAddToNotes = useCallback(
    (sentence: SentenceItem, includeGloss: boolean): void => {
      if (!activePaper) {
        return;
      }
      const glossItems: string[] = [];
      if (includeGloss && sentence.word_glosses && sentence.word_glosses.length > 0) {
        const glossaryWords = sentence.word_glosses
          .filter((t) => !t.is_punctuation && t.zh)
          .filter((t) => t.source === 'glossary' || t.source === 'manual' || t.word.length >= 6)
          .slice(0, 10)
          .map((t) => `${t.word}(${t.zh})`);
        if (glossaryWords.length > 0) {
          glossItems.push(`关键词注：${glossaryWords.join(' · ')}`);
        }
      }

      const cardMd = formatQuickNoteMarkdown({
        category: 'quote',
        pageNum: sentence.page_num,
        sourceText: sentence.source_text,
        translatedText: sentence.translated_text ?? undefined,
        bullets:
          glossItems.length > 0
            ? [sentence.translated_text?.trim() || sentence.source_text.trim(), ...glossItems]
            : undefined,
      });

      setNotesOpen(true);
      void appendNoteMarkdown(cardMd, `已将 [${sentence.seq_id}] 收录到精读笔记`);
    },
    [activePaper, appendNoteMarkdown],
  );

  const handleRecognizeQuickNoteFormula = useCallback(
    async (useAnnotatedImage: boolean): Promise<string> => {
      if (!activePaper || !quickNoteDraft) {
        throw new Error('当前没有可识别的选区');
      }
      const auth = buildAiNoteAuthPayload();
      if (!auth) {
        throw new Error('请先在 API 设置中配置支持图片输入的模型');
      }
      const res = await recognize(activePaper.id, {
        page_num: quickNoteDraft.pageNum,
        bbox: quickNoteDraft.box ?? [0, 0, 1, 1],
        kind: 'formula',
        language: 'en-US',
        method: 'vision',
        ...auth,
        ...(useAnnotatedImage && quickNoteDraft.annotatedImageUrl
          ? { image_data_url: quickNoteDraft.annotatedImageUrl }
          : {}),
      });
      return res.content;
    },
    [activePaper, quickNoteDraft, buildAiNoteAuthPayload],
  );

  const handleQuickNoteSaveManual = useCallback(
    async (
      category: NoteCategory,
      thought: string,
      includeCrop = false,
      options?: QuickNoteSaveOptions,
    ): Promise<void> => {
      if (!activePaper || !quickNoteDraft) {
        return;
      }
      const includeSourceText = options?.includeSourceText ?? true;
      const formulaLatex = (options?.formulaLatex ?? '').trim();
      const cropMarkdown =
        includeCrop && quickNoteDraft.cropUrl
          ? `![P.${quickNoteDraft.pageNum} 圈选截图](${quickNoteDraft.cropUrl})`
          : '';
      const thoughtParts: string[] = [];
      if (thought.trim()) {
        thoughtParts.push(thought.trim());
      } else if (formulaLatex) {
        thoughtParts.push(`公式笔记（P.${quickNoteDraft.pageNum}）`);
      } else if (cropMarkdown && !includeSourceText) {
        thoughtParts.push('圈选区域截图笔记');
      }
      if (formulaLatex) {
        thoughtParts.push(formulaLatex);
      }
      if (cropMarkdown) {
        thoughtParts.push(cropMarkdown);
      }
      const resolvedThought = thoughtParts.join('\n');
      const cardMd = formatQuickNoteMarkdown({
        category,
        thought: resolvedThought,
        pageNum: quickNoteDraft.pageNum,
        sourceText: includeSourceText ? quickNoteDraft.sourceText : '',
        translatedText: includeSourceText ? quickNoteDraft.translatedText : undefined,
      });
      const label = getNoteCategoryLabel(category);
      const pageNum = quickNoteDraft.pageNum;
      setQuickNoteDraft(null);
      await appendNoteMarkdown(
        cardMd,
        `已记入笔记 [${label} · P.${pageNum}]`,
        formulaLatex
          ? '已保存标准 LaTeX 公式与页码锚点，可在右侧「笔记 → 速记卡片」查看排版效果'
          : cropMarkdown
            ? '已附轻量化原页裁图链接与页码锚点，可在右侧「笔记 → 速记卡片」查看'
            : '已自动同步到本地 SQLite，可在右侧「笔记 → 速记卡片」查看',
      );
    },
    [activePaper, quickNoteDraft, appendNoteMarkdown],
  );

  const handleQuickNoteSaveAiDigest = useCallback(
    async (
      category: NoteCategory,
      thought: string,
      includeCrop = false,
      options?: QuickNoteSaveOptions,
    ): Promise<void> => {
      if (!activePaper || !quickNoteDraft) {
        return;
      }
      const auth = buildAiNoteAuthPayload();
      if (!auth) {
        notify('warning', '请先配置大模型 API 后使用 AI 提炼');
        return;
      }
      const includeSourceText = options?.includeSourceText ?? true;
      const formulaLatex = (options?.formulaLatex ?? '').trim();
      const textForSummary = formulaLatex || quickNoteDraft.sourceText;
      setIsAiNoteSummarizing(true);
      try {
        const res = await generateAiNoteSummary(activePaper.id, {
          scope: 'excerpt',
          text: textForSummary,
          translated_text: includeSourceText ? quickNoteDraft.translatedText : undefined,
          page_num: quickNoteDraft.pageNum,
          ...auth,
        });
        const bullets =
          res.bullets.length > 0
            ? res.bullets
            : res.markdown
                .split(/\r?\n/)
                .map((l) => l.replace(/^[-*•]\s*/, '').trim())
                .filter((l) => l.length > 0);
        const thoughtWithFormula = formulaLatex
          ? thought.trim()
            ? `${thought.trim()}\n${formulaLatex}`
            : formulaLatex
          : thought;
        const baseCardMd = formatQuickNoteMarkdown({
          category,
          thought: thoughtWithFormula,
          bullets,
          pageNum: quickNoteDraft.pageNum,
          sourceText: includeSourceText ? quickNoteDraft.sourceText : '',
        });
        const cardMd =
          includeCrop && quickNoteDraft.cropUrl
            ? `${baseCardMd}\n  ![P.${quickNoteDraft.pageNum} 圈选截图](${quickNoteDraft.cropUrl})`
            : baseCardMd;
        const label = getNoteCategoryLabel(category);
        const pageNum = quickNoteDraft.pageNum;
        setQuickNoteDraft((prev) => (prev === quickNoteDraft ? null : prev));
        await appendNoteMarkdown(
          cardMd,
          `AI 已提炼并记入 [${label} · P.${pageNum}]`,
          `模型：${res.model}`,
        );
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'AI 提炼失败';
        notify('error', 'AI 段落提炼失败', msg);
      } finally {
        setIsAiNoteSummarizing(false);
      }
    },
    [activePaper, quickNoteDraft, buildAiNoteAuthPayload, appendNoteMarkdown, notify],
  );

  const handleGeneratePaperSummary = useCallback(async (): Promise<void> => {
    if (!activePaper || isGeneratingPaperSummary) {
      return;
    }
    const auth = buildAiNoteAuthPayload();
    if (!auth) {
      notify('warning', '请先配置大模型 API 后使用 AI 全文提炼');
      return;
    }
    setIsGeneratingPaperSummary(true);
    try {
      const res = await generateAiNoteSummary(activePaper.id, {
        scope: 'paper',
        ...auth,
      });
      await appendNoteMarkdown(
        res.markdown,
        'AI 全文精读笔记已生成并保存',
        `已自动解析为结构化卡片（模型：${res.model}）`,
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '生成全文精读笔记失败';
      notify('error', 'AI 提炼全文失败', msg);
    } finally {
      setIsGeneratingPaperSummary(false);
    }
  }, [activePaper, isGeneratingPaperSummary, buildAiNoteAuthPayload, appendNoteMarkdown, notify]);

  const fetchSymbolsForPaper = useCallback(async (paperId: string, force = false): Promise<void> => {
    if (!force && loadedSymbolsPaperIdRef.current === paperId) {
      return;
    }
    const token = ++symbolsRequestTokenRef.current;
    setSymbolsLoading(true);
    setSymbolsError(null);
    try {
      const res = await getPaperSymbols(paperId);
      if (token !== symbolsRequestTokenRef.current) {
        return;
      }
      setSymbolItems(res.items);
      loadedSymbolsPaperIdRef.current = paperId;
    } catch (err: unknown) {
      if (token !== symbolsRequestTokenRef.current) {
        return;
      }
      const msg = err instanceof Error ? err.message : '提取符号与缩写失败';
      setSymbolsError(msg);
    } finally {
      if (token === symbolsRequestTokenRef.current) {
        setSymbolsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!symbolsOpen || !activePaper) {
      return;
    }
    void fetchSymbolsForPaper(activePaper.id, false);
  }, [symbolsOpen, activePaper, fetchSymbolsForPaper]);

  const handleRefreshSymbols = useCallback((): void => {
    if (!activePaper) {
      return;
    }
    void fetchSymbolsForPaper(activePaper.id, true);
  }, [activePaper, fetchSymbolsForPaper]);

  const handleJumpToSymbolSentence = useCallback(
    (pageNum: number, seqId: string, blockId?: string | null): void => {
      if (pageNum < 1) {
        return;
      }
      setJumpToPageRequest({
        pageNum,
        seqId,
        blockId: blockId ?? undefined,
        nonce: Date.now(),
      });
    },
    [setJumpToPageRequest],
  );

  const handleEnsureDigestLoaded = useCallback((): void => {
    if (!activePaper) {
      return;
    }
    const paperId = activePaper.id;
    if (digestRef.current?.paper_id === paperId || isDigestLoadingRef.current) {
      return;
    }
    const token = ++digestRequestTokenRef.current;
    isDigestLoadingRef.current = true;
    setIsDigestLoading(true);
    setDigestError(null);
    void (async () => {
      try {
        const res = await getPaperDigest(paperId);
        if (token !== digestRequestTokenRef.current) {
          return;
        }
        digestRef.current = res;
        setDigest(res);
      } catch (err: unknown) {
        if (token !== digestRequestTokenRef.current) {
          return;
        }
        const msg = err instanceof Error ? err.message : '加载 30 秒速览卡失败';
        setDigestError(msg);
      } finally {
        if (token === digestRequestTokenRef.current) {
          isDigestLoadingRef.current = false;
          setIsDigestLoading(false);
        }
      }
    })();
  }, [activePaper]);

  const handleRefreshLocalDigest = useCallback((): void => {
    if (!activePaper || isDigestLoadingRef.current || isDigestRefiningAiRef.current) {
      return;
    }
    const paperId = activePaper.id;
    const token = ++digestRequestTokenRef.current;
    isDigestLoadingRef.current = true;
    setIsDigestLoading(true);
    setDigestError(null);
    void (async () => {
      try {
        const res = await generatePaperDigest(paperId, {
          use_ai: false,
          force_refresh: true,
        });
        if (token !== digestRequestTokenRef.current) {
          return;
        }
        digestRef.current = res;
        setDigest(res);
        notify('success', '已刷新本地 30 秒速览卡', '0 Token 本地提取并已写入 SQLite 缓存');
      } catch (err: unknown) {
        if (token !== digestRequestTokenRef.current) {
          return;
        }
        const msg = err instanceof Error ? err.message : '刷新本地速览卡失败';
        setDigestError(msg);
        notify('error', '刷新本地速览卡失败', msg);
      } finally {
        if (token === digestRequestTokenRef.current) {
          isDigestLoadingRef.current = false;
          setIsDigestLoading(false);
        }
      }
    })();
  }, [activePaper, notify]);

  const handleRefineDigestWithAi = useCallback((): void => {
    if (!activePaper || isDigestRefiningAiRef.current || isDigestLoadingRef.current) {
      return;
    }
    const auth = buildAiNoteAuthPayload();
    if (!auth) {
      notify('warning', '请先配置大模型 API 后使用 AI 精炼速览');
      return;
    }
    const paperId = activePaper.id;
    const token = ++digestRequestTokenRef.current;
    isDigestRefiningAiRef.current = true;
    setIsDigestRefiningAi(true);
    setDigestError(null);
    void (async () => {
      try {
        const res = await generatePaperDigest(paperId, {
          use_ai: true,
          force_refresh: true,
          ...auth,
        });
        if (token !== digestRequestTokenRef.current) {
          return;
        }
        digestRef.current = res;
        setDigest(res);
        notify(
          'success',
          'AI 精炼速览已更新并缓存',
          res.model ? `模型：${res.model} · 后续打开 0 Token 复用` : '后续打开将 0 Token 复用',
        );
      } catch (err: unknown) {
        if (token !== digestRequestTokenRef.current) {
          return;
        }
        const msg = err instanceof Error ? err.message : 'AI 精炼速览失败';
        setDigestError(msg);
        notify('error', 'AI 精炼速览失败', msg);
      } finally {
        if (token === digestRequestTokenRef.current) {
          isDigestRefiningAiRef.current = false;
          setIsDigestRefiningAi(false);
        }
      }
    })();
  }, [activePaper, buildAiNoteAuthPayload, notify]);

  const handleOpenDigestCard = useCallback((): void => {
    if (!activePaper) {
      return;
    }
    setNotesOpen(true);
    setRequestedNotesTab('digest');
    setRequestedNotesTabNonce((prev) => Math.max(Date.now(), prev + 1));
    handleEnsureDigestLoaded();
  }, [activePaper, handleEnsureDigestLoaded]);

  const handleJumpToDigestAnchor = useCallback(
    (pageNum: number, seqId?: string | null, blockId?: string | null): void => {
      if (pageNum < 1) {
        return;
      }
      const clampedPage = activePaper?.page_count
        ? Math.min(activePaper.page_count, pageNum)
        : pageNum;
      const resolvedBlockId =
        blockId ??
        (seqId ? sentencesRef.current.find((s) => s.seq_id === seqId)?.block_id : undefined) ??
        undefined;
      setCurrentPageNum(clampedPage);
      currentPageNumRef.current = clampedPage;
      setJumpToPageRequest({
        pageNum: clampedPage,
        seqId: seqId ?? undefined,
        blockId: resolvedBlockId,
        nonce: Date.now(),
      });
    },
    [activePaper?.page_count, sentencesRef, setCurrentPageNum, currentPageNumRef, setJumpToPageRequest],
  );

  const handleExportArchive = useCallback(
    (mode: 'download' | 'copy'): void => {
      if (!activePaper || isExportingArchiveRef.current) {
        return;
      }
      const paperId = activePaper.id;
      isExportingArchiveRef.current = true;
      setIsExportingArchive(true);
      void (async () => {
        try {
          await noteSync.flush(paperId);
          const res = await exportPaperArchive(paperId);
          const statsDetail = `含 ${res.stats.highlights_count} 条高亮 · ${res.stats.symbols_count} 项符号`;

          if (mode === 'download') {
            const blob = new Blob([res.markdown], { type: 'text/markdown;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = res.filename;
            document.body.appendChild(link);
            link.click();
            link.remove();
            window.setTimeout(() => URL.revokeObjectURL(url), 1000);
            notify('success', '已导出精读归档 (.md)', statsDetail);
            return;
          }

          const copied = await copyTextToClipboard(res.markdown);
          if (copied) {
            notify('success', '已复制 Obsidian 精读归档到剪贴板', statsDetail);
          } else {
            notify('error', '复制精读归档失败', '浏览器未授予剪贴板权限，请改用下载 .md 文件');
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : '导出精读归档失败';
          notify('error', '导出精读归档失败', msg);
        } finally {
          isExportingArchiveRef.current = false;
          setIsExportingArchive(false);
        }
      })();
    },
    [activePaper, noteSync, notify],
  );

  const handleExportArchiveDownload = useCallback((): void => {
    handleExportArchive('download');
  }, [handleExportArchive]);

  const handleUpdateHighlight = useCallback(
    async (hlId: string, patch: HighlightPatchInput): Promise<HighlightItem | null> => {
      if (!activePaper) {
        return null;
      }
      const paperId = activePaper.id;
      try {
        const updated = await patchHighlight(paperId, hlId, patch);
        if (activeNoteId.current === paperId) {
          setHighlights((prev) => prev.map((item) => (item.id === hlId ? updated : item)));
        }
        return updated;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : '更新荧光高亮失败';
        notify('error', '更新荧光高亮失败', msg);
        return null;
      }
    },
    [activePaper, notify],
  );

  const handleDeleteHighlight = useCallback(
    async (hlId: string): Promise<void> => {
      if (!activePaper) {
        return;
      }
      const paperId = activePaper.id;
      try {
        await deleteHighlight(paperId, hlId);
        if (activeNoteId.current === paperId) {
          setHighlights((prev) => prev.filter((item) => item.id !== hlId));
          setFocusedHighlight((prev) => (prev?.id === hlId ? null : prev));
        }
        notify('info', '已删除荧光高亮');
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : '删除荧光高亮失败';
        notify('error', '删除荧光高亮失败', msg);
      }
    },
    [activePaper, notify],
  );

  const handleAppendHighlightToNote = useCallback(
    (hl: HighlightItem): void => {
      if (!activePaper) {
        return;
      }
      const quoteLine = hl.quote_text.trim().replace(/\s+/g, ' ');
      const noteLine = hl.note_text.trim();
      const categoryByColor: Record<HighlightItem['color'], NoteCategory> = {
        yellow: 'quote',
        green: 'method',
        blue: 'method',
        red: 'question',
      };
      const cardMd = formatQuickNoteMarkdown({
        category: categoryByColor[hl.color],
        pageNum: hl.page_num,
        thought: noteLine || undefined,
        sourceText: quoteLine || undefined,
        highlightId: hl.id,
        highlightColor: hl.color,
      });
      setNotesOpen(true);
      void appendNoteMarkdown(
        cardMd,
        `已将高亮记入笔记 [P.${hl.page_num}]`,
        '可在右侧「笔记」点击「定位高亮」反向跳回原位',
      );
    },
    [activePaper, appendNoteMarkdown],
  );

  const handleJumpToHighlight = useCallback(
    (highlight: HighlightItem): void => {
      const pageNum = highlight.page_num;
      if (pageNum < 1) {
        return;
      }
      const nonce = Date.now();
      setFocusedHighlight({ id: highlight.id, pageNum, nonce });
      setCurrentPageNum(pageNum);
      currentPageNumRef.current = pageNum;
      setJumpToPageRequest({ pageNum, nonce });
    },
    [setCurrentPageNum, currentPageNumRef, setJumpToPageRequest],
  );

  return {
    noteSync,
    activeNoteId,
    noteContent,
    noteUpdatedAt,
    noteSaveState,
    noteConflict,
    notesOpen,
    setNotesOpen,
    quickNoteDraft,
    setQuickNoteDraft,
    isAiNoteSummarizing,
    isGeneratingPaperSummary,
    symbolsOpen,
    setSymbolsOpen,
    symbolItems,
    symbolsLoading,
    symbolsError,
    loadedSymbolsPaperIdRef,
    digest,
    isDigestLoading,
    isDigestRefiningAi,
    digestError,
    requestedNotesTab,
    requestedNotesTabNonce,
    isExportingArchive,
    highlights,
    setHighlights,
    focusedHighlight,
    setFocusedHighlight,
    resetNotesDomainForPaperChange,
    handleSaveNoteNow,
    handleNoteContentChange,
    appendNoteMarkdown,
    handleAddToNotes,
    handleRecognizeQuickNoteFormula,
    handleQuickNoteSaveManual,
    handleQuickNoteSaveAiDigest,
    handleGeneratePaperSummary,
    handleRefreshSymbols,
    handleJumpToSymbolSentence,
    handleEnsureDigestLoaded,
    handleRefreshLocalDigest,
    handleRefineDigestWithAi,
    handleOpenDigestCard,
    handleJumpToDigestAnchor,
    handleExportArchive,
    handleExportArchiveDownload,
    handleUpdateHighlight,
    handleDeleteHighlight,
    handleAppendHighlightToNote,
    handleJumpToHighlight,
  };
}
