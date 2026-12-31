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
  deletePaper,
  getHealth,
  getLlmStatus,
  getPaper,
  getPaperOutline,
  getPaperReferences,
  getZoteroStatus,
  importZoteroLocal,
  listPapers,
  loadSamplePaper,
  uploadPaper,
} from '../api/client';
import {
  deleteAskHistoryItem,
  listAskHistory,
  listHighlights,
  listInkStrokes,
  type AskHistoryItem,
  type HighlightItem,
  type InkStrokeItem,
} from '../research/api';
import type {
  ActiveView,
  BlockItem,
  HealthResponse,
  NoteItem,
  OutlineItem,
  PageJumpRequest,
  PageSize,
  PaperReferencesResponse,
  PaperSummary,
  SentenceItem,
  ServerLlmStatus,
  ToastKind,
  ZoteroStatusResponse,
} from '../types/paper';
import { ReadingSync } from '../utils/readingSync';
import {
  readInitialCandidatePaperId,
  syncPaperSelectionToBrowser,
} from './appHelpers';

export interface PaperLibraryLifecycle {
  activeNoteIdRef: MutableRefObject<string | null>;
  onOpenNote: (note: NoteItem) => void;
  onForgetNote: (paperId: string) => void;
  onResetGlossForLoad: () => void;
  onHighlightsLoaded: (items: HighlightItem[]) => void;
  onFocusedHighlight: (hl: { id: string; pageNum: number; nonce: number }) => void;
  onInkStrokesLoaded: (items: InkStrokeItem[]) => void;
  onBeforePaperSwitch: (hasNextPaper: boolean) => void;
  onAbortActiveStream: () => void;
  isStreamingPaper: (paperId: string) => boolean;
  onApplyViewTransitionSidebar: (fromView: ActiveView, toView: ActiveView) => void;
  onClearActiveRefHover: () => void;
  activeView: ActiveView;
  activeViewRef: MutableRefObject<ActiveView>;
  setActiveView: Dispatch<SetStateAction<ActiveView>>;
  onSyncServerModelFallback: (status: ServerLlmStatus) => void;
}

export interface UsePaperLibraryOptions {
  lifecycleRef: MutableRefObject<PaperLibraryLifecycle | null>;
  notify: (kind: ToastKind, title: string, detail?: string) => void;
}

export function usePaperLibrary(opts: UsePaperLibraryOptions) {
  const { lifecycleRef, notify } = opts;

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [llmStatus, setLlmStatus] = useState<ServerLlmStatus | null>(null);
  const [zoteroStatus, setZoteroStatus] = useState<ZoteroStatusResponse | null>(null);
  const [papers, setPapers] = useState<PaperSummary[]>([]);
  const [selectedPaperId, setSelectedPaperId] = useState<string | null>(null);
  const [activePaper, setActivePaper] = useState<PaperSummary | null>(null);
  const [blocks, setBlocks] = useState<BlockItem[]>([]);
  const [sentences, setSentences] = useState<SentenceItem[]>([]);
  const [pageSizes, setPageSizes] = useState<Record<string, PageSize>>({});

  const [headerFooterSeqIds, setHeaderFooterSeqIds] = useState<Set<string>>(() => new Set());
  const [referenceSeqIds, setReferenceSeqIds] = useState<Set<string>>(() => new Set());

  const [outlineItems, setOutlineItems] = useState<OutlineItem[]>([]);
  const [isOutlineLoading, setIsOutlineLoading] = useState(false);
  const [references, setReferences] = useState<PaperReferencesResponse | null>(null);
  const [currentPageNum, setCurrentPageNum] = useState(1);
  const [initialPageNumForView, setInitialPageNumForView] = useState(1);
  const [jumpToPageRequest, setJumpToPageRequest] = useState<PageJumpRequest | null>(null);
  const [askHistory, setAskHistory] = useState<AskHistoryItem[]>([]);

  const [isUploading, setIsUploading] = useState(false);
  const [isSampleLoading, setIsSampleLoading] = useState(false);
  const [isZoteroImporting, setIsZoteroImporting] = useState(false);

  const sentencesRef = useRef(sentences);
  sentencesRef.current = sentences;
  const currentPageNumRef = useRef(currentPageNum);
  currentPageNumRef.current = currentPageNum;
  const pendingJump = useRef<{ paperId: string; target: PageJumpRequest } | null>(null);
  const pendingHighlightRef = useRef<{
    paperId: string;
    id: string;
    pageNum: number;
    nonce: number;
  } | null>(null);
  const hasBootedRef = useRef(false);
  const initialCandidatePaperIdRef = useRef<string | null>(readInitialCandidatePaperId());
  const paperLoadTokenRef = useRef(0);

  const readingSync = useMemo(
    () =>
      new ReadingSync(
        () =>
          notify('warning', '阅读进度暂未同步', '已在本机保留更改，连接恢复后将自动重试。'),
        (state) =>
          setPapers((prev) =>
            prev.map((p) =>
              p.id === state.paper_id
                ? { ...p, last_page_num: state.last_page_num, last_read_at: state.updated_at }
                : p,
            ),
          ),
      ),
    [notify],
  );
  const flushPendingReadingState = readingSync.flush;

  useEffect(() => {
    const unload = () => readingSync.flush(true);
    const visibility = () => {
      if (document.hidden) unload();
    };
    const online = () => readingSync.flush();
    window.addEventListener('pagehide', unload);
    window.addEventListener('online', online);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('pagehide', unload);
      window.removeEventListener('online', online);
      document.removeEventListener('visibilitychange', visibility);
      readingSync.flush();
    };
  }, [readingSync]);

  const refreshZoteroStatus = useCallback(async (): Promise<void> => {
    try {
      const status = await getZoteroStatus();
      setZoteroStatus(status);
    } catch {
      // Optional Zotero status; do not disrupt app boot if unavailable
    }
  }, []);

  const refreshLlmStatus = useCallback((): void => {
    void getLlmStatus()
      .then((status) => {
        setLlmStatus(status);
        lifecycleRef.current?.onSyncServerModelFallback(status);
      })
      .catch(() => {
        // Optional server LLM status; do not disrupt boot if unavailable
      });
  }, [lifecycleRef]);

  const fetchPaperDetail = useCallback(
    async (paperId: string, preserveGlossState = false): Promise<void> => {
      const lc = lifecycleRef.current;
      const loadToken = preserveGlossState
        ? paperLoadTokenRef.current
        : ++paperLoadTokenRef.current;
      if (!preserveGlossState) {
        setIsOutlineLoading(true);
      }
      try {
        if (preserveGlossState && lc && lc.activeNoteIdRef.current !== paperId) return;
        const detail = await getPaper(paperId);
        if (loadToken !== paperLoadTokenRef.current) {
          return;
        }
        const currentLc = lifecycleRef.current;
        setActivePaper(detail.paper);
        setBlocks(detail.blocks);
        setSentences(detail.sentences);
        setPageSizes(detail.page_sizes ?? {});
        setHeaderFooterSeqIds(new Set(detail.header_footer_seq_ids ?? []));
        setReferenceSeqIds(new Set(detail.reference_seq_ids ?? []));
        if (currentLc) {
          currentLc.activeNoteIdRef.current = paperId;
          currentLc.onOpenNote(detail.note);
        }
        if (!preserveGlossState) {
          currentLc?.onResetGlossForLoad();

          // Hydrate cross-device reading state from SQLite (legacy 'reflow' falls back silently to 'bilingual')
          const serverState = readingSync.restore(
            paperId,
            detail.reading_state ?? {
              paper_id: paperId,
              last_page_num: 1,
              last_active_view: 'bilingual',
              pdf_scratched_word_ids: [],
              updated_at: null,
            },
          );
          const next = pendingJump.current?.paperId === paperId ? pendingJump.current.target : null;
          pendingJump.current = null;
          const nextHl =
            pendingHighlightRef.current?.paperId === paperId ? pendingHighlightRef.current : null;
          pendingHighlightRef.current = null;
          if (next) setJumpToPageRequest(next);
          const clampedPage = Math.max(
            1,
            Math.min(
              detail.paper.page_count || 1,
              next?.pageNum ?? nextHl?.pageNum ?? serverState.last_page_num,
            ),
          );
          setCurrentPageNum(clampedPage);
          setInitialPageNumForView(clampedPage);
          if (currentLc) {
            currentLc.onApplyViewTransitionSidebar(
              currentLc.activeViewRef.current,
              serverState.last_active_view,
            );
            currentLc.setActiveView(serverState.last_active_view);
          }
          if (nextHl) {
            currentLc?.onFocusedHighlight({
              id: nextHl.id,
              pageNum: clampedPage,
              nonce: nextHl.nonce,
            });
          }

          // Concurrently fetch outline & structured references (graceful degradation on error)
          void getPaperOutline(paperId)
            .then((res) => {
              if (loadToken === paperLoadTokenRef.current) {
                setOutlineItems(res.items);
              }
            })
            .catch(() => {
              if (loadToken === paperLoadTokenRef.current) {
                setOutlineItems([]);
              }
            })
            .finally(() => {
              if (loadToken === paperLoadTokenRef.current) {
                setIsOutlineLoading(false);
              }
            });

          void getPaperReferences(paperId)
            .then((res) => {
              if (loadToken === paperLoadTokenRef.current) {
                setReferences(res);
              }
            })
            .catch(() => {
              if (loadToken === paperLoadTokenRef.current) {
                setReferences(null);
              }
            });

          void listHighlights(paperId)
            .then((items) => {
              if (loadToken === paperLoadTokenRef.current) {
                lifecycleRef.current?.onHighlightsLoaded(items);
              }
            })
            .catch(() => {
              if (loadToken === paperLoadTokenRef.current) {
                lifecycleRef.current?.onHighlightsLoaded([]);
              }
            });

          void listAskHistory(paperId)
            .then((items) => {
              if (loadToken === paperLoadTokenRef.current) {
                setAskHistory(items);
              }
            })
            .catch(() => {
              if (loadToken === paperLoadTokenRef.current) {
                setAskHistory([]);
              }
            });

          void listInkStrokes(paperId)
            .then((items) => {
              if (loadToken === paperLoadTokenRef.current) {
                lifecycleRef.current?.onInkStrokesLoaded(items);
              }
            })
            .catch(() => {
              if (loadToken === paperLoadTokenRef.current) {
                lifecycleRef.current?.onInkStrokesLoaded([]);
              }
            });
        }
        setPapers((prev) => {
          const exists = prev.some((p) => p.id === detail.paper.id);
          if (!exists) {
            return [detail.paper, ...prev];
          }
          return prev.map((p) => (p.id === detail.paper.id ? detail.paper : p));
        });
      } catch (err: unknown) {
        if (!preserveGlossState && loadToken === paperLoadTokenRef.current) {
          setIsOutlineLoading(false);
        }
        const msg = err instanceof Error ? err.message : '加载论文详情失败';
        notify('error', '无法加载论文内容', msg);
      }
    },
    [lifecycleRef, notify, readingSync],
  );

  const refreshPaperList = useCallback(
    async (autoSelectIfEmpty = false): Promise<void> => {
      try {
        const res = await listPapers();
        setPapers(res.papers);
        if (autoSelectIfEmpty && res.papers.length > 0 && !selectedPaperId) {
          const first = res.papers[0];
          if (first) {
            setSelectedPaperId(first.id);
          }
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : '加载论文库列表失败';
        notify('error', '获取论文库失败', msg);
      }
    },
    [notify, selectedPaperId],
  );

  // Initial boot: check health, Zotero status & load library, restoring ?paper=<id> or sessionStorage
  useEffect(() => {
    const init = async (): Promise<void> => {
      let bootedHealth: HealthResponse;
      try {
        const h = await getHealth();
        bootedHealth = h;
        setHealth(h);
      } catch (err: unknown) {
        setHealth(null);
        const msg = err instanceof Error ? err.message : '后端连接异常';
        notify('error', '未检测到 PaperLens 后端服务', msg);
        hasBootedRef.current = true;
        return;
      }

      if (bootedHealth.local_zotero_available ?? !bootedHealth.server_mode) {
        void refreshZoteroStatus();
      } else {
        setZoteroStatus(null);
      }
      refreshLlmStatus();

      try {
        const res = await listPapers();
        setPapers(res.papers);
        const candidateId = initialCandidatePaperIdRef.current;
        if (candidateId && res.papers.some((p) => p.id === candidateId)) {
          setSelectedPaperId(candidateId);
        } else {
          if (candidateId) syncPaperSelectionToBrowser(null);
          const recent = res.papers
            .filter((p) => p.last_read_at)
            .sort((a, b) => Date.parse(b.last_read_at!) - Date.parse(a.last_read_at!))[0];
          if (recent) setSelectedPaperId(recent.id);
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : '无法读取论文列表';
        notify('error', '读取论文库失败', msg);
      } finally {
        hasBootedRef.current = true;
      }
    };
    void init();
  }, [notify, refreshZoteroStatus, refreshLlmStatus]);

  // Load selected paper detail when selectedPaperId changes
  useEffect(() => {
    const hasNextPaper = Boolean(selectedPaperId);
    flushPendingReadingState();
    lifecycleRef.current?.onBeforePaperSwitch(hasNextPaper);
    setJumpToPageRequest(null);
    setAskHistory([]);
    setOutlineItems([]);
    setReferences(null);
    setHeaderFooterSeqIds(new Set());
    setReferenceSeqIds(new Set());
    if (!selectedPaperId) {
      paperLoadTokenRef.current += 1;
      setActivePaper(null);
      setBlocks([]);
      setSentences([]);
      setPageSizes({});
      setCurrentPageNum(1);
      setInitialPageNumForView(1);
      setIsOutlineLoading(false);
      if (hasBootedRef.current) {
        syncPaperSelectionToBrowser(null);
      }
      return;
    }
    syncPaperSelectionToBrowser(selectedPaperId);
    void fetchPaperDetail(selectedPaperId, false);
  }, [selectedPaperId, fetchPaperDetail, flushPendingReadingState, lifecycleRef]);

  const handleUploadFile = useCallback(
    async (file: File): Promise<void> => {
      if (!file.name.toLowerCase().endsWith('.pdf')) {
        notify('warning', '仅支持上传 PDF 格式论文文件');
        return;
      }
      setIsUploading(true);
      try {
        const res = await uploadPaper(file);
        await refreshPaperList(false);
        setSelectedPaperId(res.paper.id);
        notify('success', `论文解析成功：${res.paper.title}`, `共提取 ${res.paper.total_sentences} 句`);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'PDF 上传解析失败';
        notify('error', '导入 PDF 失败', msg);
      } finally {
        setIsUploading(false);
      }
    },
    [notify, refreshPaperList],
  );

  const handleLoadSample = useCallback(async (): Promise<void> => {
    setIsSampleLoading(true);
    try {
      const res = await loadSamplePaper();
      await refreshPaperList(false);
      setSelectedPaperId(res.paper.id);
      notify(
        'success',
        '已加载示例论文',
        res.paper.translated_sentences > 0
          ? '中文译文已就绪，可在「双语对照」与「原版 PDF」间自由切换精读。'
          : '点击顶部「翻译 → 一键示例译文」即可体验双语对照阅读。',
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '加载示例论文失败';
      notify('error', '加载示例论文失败', msg);
    } finally {
      setIsSampleLoading(false);
    }
  }, [notify, refreshPaperList]);

  const handleImportZotero = useCallback(async (): Promise<void> => {
    setIsZoteroImporting(true);
    try {
      const res = await importZoteroLocal();
      await Promise.all([refreshPaperList(false), refreshZoteroStatus()]);

      if (res.imported_count > 0) {
        const newest = res.papers[0];
        if (newest && !selectedPaperId) {
          setSelectedPaperId(newest.id);
        }
        notify(
          'success',
          `已从 Zotero 只读导入 ${res.imported_count} 篇论文`,
          res.skipped_count > 0
            ? `另有 ${res.skipped_count} 篇已存在（自动去重跳过）`
            : '原 Zotero 数据库与文件保持 100% 只读未改动。',
        );
      } else if (res.skipped_count > 0) {
        notify('info', `Zotero 文献库已全部同步（跳过 ${res.skipped_count} 篇已导入论文）`);
      } else {
        notify('warning', '未在本地 Zotero 目录中发现新的 PDF 文件');
      }

      if (res.failed.length > 0) {
        notify(
          'warning',
          `有 ${res.failed.length} 篇 PDF 解析异常`,
          res.failed.map((f) => `${f.filename}: ${f.error}`).join('；'),
        );
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '从 Zotero 导入失败';
      notify('error', 'Zotero 只读导入失败', msg);
    } finally {
      setIsZoteroImporting(false);
    }
  }, [notify, refreshPaperList, refreshZoteroStatus, selectedPaperId]);

  const handleDeletePaper = useCallback(
    async (paperId: string): Promise<void> => {
      try {
        const lc = lifecycleRef.current;
        if (selectedPaperId === paperId || lc?.isStreamingPaper(paperId)) {
          lc?.onAbortActiveStream();
        }
        await deletePaper(paperId);
        readingSync.forget(paperId);
        lc?.onForgetNote(paperId);
        setPapers((prev) => prev.filter((p) => p.id !== paperId));
        if (selectedPaperId === paperId) {
          setSelectedPaperId(null);
        }
        if (health && (health.local_zotero_available ?? !health.server_mode)) {
          void refreshZoteroStatus();
        }
        refreshLlmStatus();
        notify('info', '已从论文库移除该论文');
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : '删除失败';
        notify('error', '删除论文失败', msg);
      }
    },
    [health, lifecycleRef, notify, readingSync, refreshLlmStatus, refreshZoteroStatus, selectedPaperId],
  );

  const handleJumpToPage = useCallback((pageNum: number, blockId?: string | null): void => {
    if (pageNum < 1) {
      return;
    }
    setJumpToPageRequest({
      pageNum,
      blockId: blockId ?? undefined,
      nonce: Date.now(),
    });
  }, []);

  const handleJumpToOutline = useCallback((item: OutlineItem): void => {
    if (item.page_num < 1) {
      return;
    }
    setJumpToPageRequest({
      pageNum: item.page_num,
      blockId: item.block_id ?? undefined,
      nonce: Date.now(),
    });
  }, []);

  const handleJumpToSearchMatch = useCallback(
    (match: { pageNum: number; seqId: string; blockId: string }): void => {
      if (match.pageNum < 1) {
        return;
      }
      setJumpToPageRequest({
        pageNum: match.pageNum,
        seqId: match.seqId,
        blockId: match.blockId,
        nonce: Date.now(),
      });
    },
    [],
  );

  const handleCurrentPageChange = useCallback(
    (pageNum: number): void => {
      const paperId = activePaper?.id;
      if (!paperId || !Number.isFinite(pageNum) || pageNum < 1) {
        return;
      }
      const clamped = Math.max(1, Math.min(activePaper.page_count || pageNum, Math.round(pageNum)));
      setCurrentPageNum((prev) => (prev === clamped ? prev : clamped));
      currentPageNumRef.current = clamped;
      const currentView = lifecycleRef.current?.activeViewRef.current ?? 'bilingual';
      readingSync.queue(paperId, { last_page_num: clamped, last_active_view: currentView });
    },
    [activePaper, lifecycleRef, readingSync],
  );

  const handleViewChange = useCallback(
    (nextView: ActiveView): void => {
      const lc = lifecycleRef.current;
      if (!lc || nextView === lc.activeViewRef.current) return;
      const prevView = lc.activeViewRef.current;
      lc.onClearActiveRefHover();
      setJumpToPageRequest(null);
      setInitialPageNumForView(currentPageNumRef.current);
      if (activePaper) {
        readingSync.queue(
          activePaper.id,
          {
            last_active_view: nextView,
            last_page_num: currentPageNumRef.current,
          },
          0,
        );
      }
      lc.onApplyViewTransitionSidebar(prevView, nextView);
      lc.setActiveView(nextView);
    },
    [activePaper, lifecycleRef, readingSync],
  );

  const handleAskHistoryCreated = useCallback((item: AskHistoryItem): void => {
    setAskHistory((prev) => [item, ...prev.filter((entry) => entry.id !== item.id)]);
  }, []);

  const handleAskHistoryDeleted = useCallback((entryId: string): void => {
    setAskHistory((prev) => prev.filter((entry) => entry.id !== entryId));
  }, []);

  const handleAskHistoryCleared = useCallback((): void => {
    setAskHistory([]);
  }, []);

  const handleDeleteAskHistoryFromAnchor = useCallback(
    (item: AskHistoryItem): void => {
      void deleteAskHistoryItem(item.paper_id, item.id)
        .then(() => {
          setAskHistory((prev) => prev.filter((entry) => entry.id !== item.id));
          notify('success', '已删除该条问答记录');
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : '删除问答记录失败';
          notify('error', '删除问答记录失败', msg);
        });
    },
    [notify],
  );

  return {
    health,
    llmStatus,
    zoteroStatus,
    papers,
    setPapers,
    selectedPaperId,
    setSelectedPaperId,
    activePaper,
    setActivePaper,
    blocks,
    sentences,
    setSentences,
    sentencesRef,
    pageSizes,
    headerFooterSeqIds,
    referenceSeqIds,
    outlineItems,
    isOutlineLoading,
    references,
    currentPageNum,
    setCurrentPageNum,
    currentPageNumRef,
    initialPageNumForView,
    jumpToPageRequest,
    setJumpToPageRequest,
    askHistory,
    isUploading,
    isSampleLoading,
    isZoteroImporting,
    pendingJump,
    pendingHighlightRef,
    fetchPaperDetail,
    handleUploadFile,
    handleLoadSample,
    handleImportZotero,
    handleDeletePaper,
    handleJumpToPage,
    handleJumpToOutline,
    handleJumpToSearchMatch,
    handleCurrentPageChange,
    handleViewChange,
    handleAskHistoryCreated,
    handleAskHistoryDeleted,
    handleAskHistoryCleared,
    handleDeleteAskHistoryFromAnchor,
  };
}
