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
  generateSentenceGloss,
  getExchangeStatus,
  patchSentence,
  translateWithApiStream,
  updateSentenceGloss,
} from '../api/client';
import type {
  ApiSettings,
  PaperSummary,
  SentenceItem,
  ServerLlmStatus,
  StreamingTranslateState,
  ToastKind,
  TranslateApiResponse,
  WordGlossToken,
} from '../types/paper';

export interface UseTranslationFlowOptions {
  activePaper: PaperSummary | null;
  sentences: SentenceItem[];
  sentencesRef: MutableRefObject<SentenceItem[]>;
  setSentences: Dispatch<SetStateAction<SentenceItem[]>>;
  setActivePaper: Dispatch<SetStateAction<PaperSummary | null>>;
  setPapers: Dispatch<SetStateAction<PaperSummary[]>>;
  apiSettings: ApiSettings;
  llmStatus: ServerLlmStatus | null;
  selectedServerModel: string;
  useServerApiForGloss: boolean;
  currentPageNumRef: MutableRefObject<number>;
  translationModalOpen: boolean;
  setTranslationModalOpen: Dispatch<SetStateAction<boolean>>;
  loadedSymbolsPaperIdRef: MutableRefObject<string | null>;
  fetchPaperDetail: (paperId: string, preserveGlossState?: boolean) => Promise<void>;
  recordGloss: (sentence: SentenceItem, tokens: WordGlossToken[]) => void;
  notify: (kind: ToastKind, title: string, detail?: string) => void;
}

export function useTranslationFlow(opts: UseTranslationFlowOptions) {
  const {
    activePaper,
    sentences,
    sentencesRef,
    setSentences,
    setActivePaper,
    setPapers,
    apiSettings,
    llmStatus,
    selectedServerModel,
    useServerApiForGloss,
    currentPageNumRef,
    translationModalOpen,
    setTranslationModalOpen,
    loadedSymbolsPaperIdRef,
    fetchPaperDetail,
    recordGloss,
    notify,
  } = opts;

  const [expandedGlossSeqIds, setExpandedGlossSeqIds] = useState<Set<string>>(new Set());
  const [loadingGlossSeqIds, setLoadingGlossSeqIds] = useState<Set<string>>(new Set());
  const [isTranslatingBilingualPages, setIsTranslatingBilingualPages] = useState(false);
  const [streamingTranslate, setStreamingTranslate] = useState<StreamingTranslateState | null>(null);

  const streamAbortRef = useRef<{ controller: AbortController; pausedByUser: boolean } | null>(null);
  const bgAutoImportStampRef = useRef<string | null>(null);
  const loadingGlossSeqIdsRef = useRef(loadingGlossSeqIds);
  loadingGlossSeqIdsRef.current = loadingGlossSeqIds;
  const glossHealAttemptedKeysRef = useRef<Set<string>>(new Set());

  // The same S001 can occur in every paper. Serialize mutations within a
  // paper, never carrying a response or a counter into the next document.
  const sentenceWrites = useRef(new Map<string, Promise<unknown>>());
  const enqueueSentenceWrite = useCallback(
    <T,>(paperId: string, run: () => Promise<T>): Promise<T> => {
      const queue = sentenceWrites.current;
      const prior = queue.get(paperId);
      const task = prior ? prior.then(run, run) : run();
      queue.set(paperId, task);
      const release = () => {
        if (queue.get(paperId) === task) queue.delete(paperId);
      };
      void task.then(release, release);
      return task;
    },
    [],
  );

  const abortActiveStreamSilently = useCallback((): void => {
    const session = streamAbortRef.current;
    if (!session) {
      return;
    }
    session.pausedByUser = false;
    session.controller.abort();
    streamAbortRef.current = null;
    setStreamingTranslate(null);
    setIsTranslatingBilingualPages(false);
  }, []);

  const handleStopStreamingTranslate = useCallback((): void => {
    const session = streamAbortRef.current;
    if (!session) {
      return;
    }
    session.pausedByUser = true;
    session.controller.abort();
    streamAbortRef.current = null;
    setStreamingTranslate(null);
    setIsTranslatingBilingualPages(false);
  }, []);

  const resetGlossStateForPaperLoad = useCallback((): void => {
    setExpandedGlossSeqIds(new Set());
    setLoadingGlossSeqIds(new Set());
    bgAutoImportStampRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      abortActiveStreamSilently();
    };
  }, [abortActiveStreamSilently]);

  // Background auto-watch polling when active paper still has untranslated sentences
  useEffect(() => {
    if (!activePaper || translationModalOpen) {
      return;
    }
    if (
      activePaper.translated_sentences >= activePaper.total_sentences &&
      activePaper.total_sentences > 0
    ) {
      return;
    }
    let alive = true;
    const poll = async (): Promise<void> => {
      try {
        const status = await getExchangeStatus(activePaper.id);
        if (!alive) {
          return;
        }
        const stamp = status.last_auto_imported_at ?? '';
        if (bgAutoImportStampRef.current === null) {
          bgAutoImportStampRef.current = stamp;
          return;
        }
        if (stamp && stamp !== bgAutoImportStampRef.current) {
          bgAutoImportStampRef.current = stamp;
          await fetchPaperDetail(activePaper.id, true);
          notify('success', '外部 AI 译文已自动同步到双视图画布');
        }
      } catch {
        // Silent background poll
      }
    };

    const timer = window.setInterval(() => {
      void poll();
    }, 3500);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [activePaper, translationModalOpen, fetchPaperDetail, notify]);

  // Recompute from the committed document instead of calling nested state
  // setters inside a sentence updater (which React may replay).
  useEffect(() => {
    const id = activePaper?.id;
    if (!id || !sentences.length || sentences[0]?.paper_id !== id) return;
    let translated = 0;
    for (const s of sentences) {
      if (s.translated_text?.trim()) translated++;
    }
    if (activePaper.translated_sentences === translated) return;
    const sync = (p: PaperSummary) =>
      p.id === id ? { ...p, translated_sentences: translated } : p;
    setActivePaper((prev) => prev && sync(prev));
    setPapers((prev) => prev.map(sync));
  }, [activePaper, sentences, setActivePaper, setPapers]);

  const handleEditTranslation = useCallback(
    async (seqId: string, translatedText: string): Promise<void> => {
      if (!activePaper) {
        return;
      }
      try {
        const paperId = activePaper.id;
        const { sentence } = await enqueueSentenceWrite(paperId, () =>
          patchSentence(paperId, seqId, {
            translated_text: translatedText,
          }),
        );
        setSentences((prev) =>
          prev.map((s) =>
            s.paper_id === paperId && s.seq_id === seqId
              ? {
                  ...s,
                  translated_text: sentence.translated_text,
                  translation_source: sentence.translation_source,
                  alignment_confidence: sentence.alignment_confidence,
                  low_confidence: sentence.low_confidence,
                }
              : s,
          ),
        );
        notify('success', `已保存 ${seqId} 人工修订译文`);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : '保存译文失败';
        notify('error', `保存 ${seqId} 译文失败`, msg);
        throw err;
      }
    },
    [activePaper, enqueueSentenceWrite, setSentences, notify],
  );

  const fetchGlossForSeq = useCallback(
    async (seqId: string, forceRefresh: boolean): Promise<void> => {
      if (!activePaper) {
        return;
      }
      const paperId = activePaper.id;
      const nextLoading = new Set(loadingGlossSeqIdsRef.current);
      nextLoading.add(seqId);
      loadingGlossSeqIdsRef.current = nextLoading;
      setLoadingGlossSeqIds((prev) => {
        const next = new Set(prev);
        next.add(seqId);
        return next;
      });
      try {
        const useCustomApi =
          apiSettings.useApiForGloss &&
          apiSettings.baseUrl.trim() &&
          apiSettings.apiKey.trim() &&
          apiSettings.model.trim();
        const useServerDefaultApi =
          !useCustomApi &&
          Boolean(llmStatus?.configured) &&
          (useServerApiForGloss || forceRefresh);

        const res = await generateSentenceGloss(paperId, seqId, {
          force_refresh: forceRefresh,
          allow_gap_fill: Boolean(llmStatus?.configured || useServerDefaultApi || useCustomApi),
          use_server_default_api: useServerDefaultApi,
          model: useServerDefaultApi
            ? selectedServerModel || llmStatus?.default_model || undefined
            : undefined,
          api_config: useCustomApi
            ? {
                base_url: apiSettings.baseUrl.trim(),
                api_key: apiSettings.apiKey.trim(),
                model: apiSettings.model.trim(),
              }
            : undefined,
        });

        const source = sentencesRef.current.find(
          (s) => s.paper_id === paperId && s.seq_id === seqId,
        );
        if (source && !forceRefresh) recordGloss(source, res.tokens);
        glossHealAttemptedKeysRef.current.add(`${paperId}:${seqId}`);
        setSentences((prev) =>
          prev.map((s) =>
            s.paper_id === paperId && s.seq_id === seqId ? { ...s, word_glosses: res.tokens } : s,
          ),
        );
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : '逐词直注失败';
        notify('error', `生成 ${seqId} 逐词直注失败`, msg);
      } finally {
        if (sentencesRef.current[0]?.paper_id === paperId) {
          setLoadingGlossSeqIds((prev) => {
            const next = new Set(prev);
            next.delete(seqId);
            loadingGlossSeqIdsRef.current = next;
            return next;
          });
        }
      }
    },
    [
      activePaper,
      apiSettings,
      llmStatus,
      selectedServerModel,
      useServerApiForGloss,
      sentencesRef,
      setSentences,
      notify,
      recordGloss,
    ],
  );

  const handleRequestGloss = useCallback(
    async (seqIds: string[]): Promise<void> => {
      if (!activePaper || seqIds.length === 0) {
        return;
      }
      const uniqueSeqIds = Array.from(new Set(seqIds));
      setExpandedGlossSeqIds((prev) => {
        const next = new Set(prev);
        for (const id of uniqueSeqIds) {
          next.add(id);
        }
        return next;
      });

      const currentMap = new Map(sentencesRef.current.map((s) => [s.seq_id, s]));
      const paperId = activePaper.id;
      const needsFetch = uniqueSeqIds.filter((id) => {
        if (loadingGlossSeqIdsRef.current.has(id)) {
          return false;
        }
        const sentence = currentMap.get(id);
        if (!sentence?.word_glosses || sentence.word_glosses.length === 0) {
          return true;
        }
        const hasMissingGloss = sentence.word_glosses.some(
          (tok) => !tok.is_punctuation && !tok.zh.trim(),
        );
        if (!hasMissingGloss) {
          return false;
        }
        return !glossHealAttemptedKeysRef.current.has(`${paperId}:${id}`);
      });

      for (const id of uniqueSeqIds) {
        const s = currentMap.get(id);
        if (s?.word_glosses && !needsFetch.includes(id) && !loadingGlossSeqIdsRef.current.has(id)) {
          recordGloss(s, s.word_glosses);
        }
      }
      await Promise.all(needsFetch.map((id) => fetchGlossForSeq(id, false)));
    },
    [activePaper, sentencesRef, fetchGlossForSeq, recordGloss],
  );

  const handleCloseGloss = useCallback((seqId: string): void => {
    setExpandedGlossSeqIds((prev) => {
      const next = new Set(prev);
      next.delete(seqId);
      return next;
    });
  }, []);

  const handleSaveGlossTokens = useCallback(
    async (seqId: string, tokens: WordGlossToken[]): Promise<void> => {
      if (!activePaper) {
        return;
      }
      try {
        const res = await updateSentenceGloss(activePaper.id, seqId, tokens);
        setSentences((prev) =>
          prev.map((s) =>
            s.paper_id === activePaper.id && s.seq_id === seqId
              ? { ...s, word_glosses: res.tokens }
              : s,
          ),
        );
        notify('success', `已修订 ${seqId} 单词释义`);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : '保存词义失败';
        notify('error', '保存单词修订失败', msg);
        throw err;
      }
    },
    [activePaper, setSentences, notify],
  );

  const handleStreamTranslateApi = useCallback(
    async (opts: {
      useServerDefault: boolean;
      onlyMissing: boolean;
      pageNums?: number[];
      skipNoise?: boolean;
      priorityPage?: number;
      maxSentences?: number | null;
    }): Promise<TranslateApiResponse | null> => {
      if (!activePaper) {
        return null;
      }
      if (streamAbortRef.current) {
        notify('info', '当前已有正在进行的流式翻译，请等待完成或先点击暂停');
        return null;
      }

      const paperId = activePaper.id;
      const useServerDefault = opts.useServerDefault;
      if (!useServerDefault) {
        if (
          !apiSettings.baseUrl.trim() ||
          !apiSettings.apiKey.trim() ||
          !apiSettings.model.trim()
        ) {
          notify('warning', '请完整填写自定义接口的 Base URL、Model 与 API Key');
          return null;
        }
      } else if (!llmStatus?.configured) {
        setTranslationModalOpen(true);
        notify('info', '请先配置 API 或使用外部 AI 接力翻译');
        return null;
      }

      const controller = new AbortController();
      const session = { controller, pausedByUser: false };
      streamAbortRef.current = session;

      const priorityPage = opts.priorityPage ?? currentPageNumRef.current;
      const skipNoise = opts.skipNoise ?? true;
      const translatedSeqIds = new Set(
        sentencesRef.current
          .filter((s) => s.paper_id === paperId && Boolean(s.translated_text?.trim()))
          .map((s) => s.seq_id),
      );

      setIsTranslatingBilingualPages(true);
      setStreamingTranslate({
        active: true,
        paperId,
        currentPage: opts.pageNums?.[0] ?? priorityPage,
        completed: 0,
        total: 0,
        skippedNoise: 0,
      });

      let totalUpdated = 0;
      let finalSkippedNoise = 0;
      let hadStreamError = false;

      try {
        const res = await translateWithApiStream(
          paperId,
          {
            use_server_default: useServerDefault,
            model: useServerDefault
              ? selectedServerModel || llmStatus?.default_model || undefined
              : apiSettings.model.trim(),
            base_url: useServerDefault ? undefined : apiSettings.baseUrl.trim(),
            api_key: useServerDefault ? undefined : apiSettings.apiKey.trim(),
            only_missing: opts.onlyMissing,
            max_sentences: opts.maxSentences ?? undefined,
            page_nums: opts.pageNums && opts.pageNums.length > 0 ? opts.pageNums : undefined,
            skip_noise: skipNoise,
            priority_page: priorityPage,
          },
          {
            onStart: (ev) => {
              if (controller.signal.aborted) {
                return;
              }
              finalSkippedNoise = ev.skipped_noise;
              setStreamingTranslate({
                active: true,
                paperId,
                currentPage: ev.ordered_pages[0] ?? priorityPage,
                completed: 0,
                total: ev.total_targets,
                skippedNoise: ev.skipped_noise,
              });
            },
            onBatch: (ev) => {
              if (controller.signal.aborted) {
                return;
              }
              const entries = ev.translations;
              const entryPairs = Object.entries(entries);
              totalUpdated += ev.updated_count;

              if (entryPairs.length > 0) {
                for (const [seqId, zh] of entryPairs) {
                  if (zh.trim()) {
                    translatedSeqIds.add(seqId);
                  }
                }
                const nextTranslatedCount = translatedSeqIds.size;
                setSentences((prev) => {
                  if (prev.length === 0 || prev[0]?.paper_id !== paperId) {
                    return prev;
                  }
                  return prev.map((s) => {
                    if (s.paper_id !== paperId) {
                      return s;
                    }
                    const nextZh = entries[s.seq_id];
                    if (typeof nextZh === 'string' && nextZh.trim()) {
                      return {
                        ...s,
                        translated_text: nextZh,
                        translation_source: 'api',
                        low_confidence: false,
                        alignment_confidence: null,
                      };
                    }
                    return s;
                  });
                });
                setPapers((prev) =>
                  prev.map((p) =>
                    p.id === paperId
                      ? { ...p, translated_sentences: nextTranslatedCount }
                      : p,
                  ),
                );
                setActivePaper((prev) =>
                  prev && prev.id === paperId
                    ? { ...prev, translated_sentences: nextTranslatedCount }
                    : prev,
                );
              }

              setStreamingTranslate((prev) =>
                prev && prev.paperId === paperId
                  ? {
                      ...prev,
                      currentPage: ev.page_num || prev.currentPage,
                      completed: ev.completed_targets,
                      total: ev.total_targets,
                    }
                  : prev,
              );
            },
            onDone: (ev) => {
              finalSkippedNoise = ev.skipped_noise;
            },
            onError: () => {
              hadStreamError = true;
            },
          },
          controller.signal,
        );

        if (controller.signal.aborted) {
          if (session.pausedByUser) {
            notify(
              'info',
              '已暂停翻译（已完成的译文已自动保存）',
              totalUpdated > 0 ? `本次已完成并保存 ${totalUpdated} 句` : undefined,
            );
          }
          return res;
        }

        if (res.updated_count > 0 && loadedSymbolsPaperIdRef.current === paperId) {
          loadedSymbolsPaperIdRef.current = null;
        }

        const scopeLabel =
          opts.pageNums && opts.pageNums.length === 1
            ? `第 ${opts.pageNums[0]} 页`
            : opts.pageNums && opts.pageNums.length > 1
              ? `第 ${opts.pageNums.join(', ')} 页`
              : opts.maxSentences
                ? `前 ${opts.maxSentences} 句`
                : '全文';
        const skipDetail =
          finalSkippedNoise > 0 ? ` · 已跳过 ${finalSkippedNoise} 句页眉/参考文献` : '';

        if (res.failed_seq_ids.length > 0) {
          notify(
            'warning',
            `${scopeLabel}翻译完成：更新 ${res.updated_count} 句`,
            `另有 ${res.failed_seq_ids.length} 句未成功，可再次点击重试${skipDetail}`,
          );
        } else if (res.updated_count === 0) {
          notify(
            'info',
            `${scopeLabel}正文译文已全部就绪`,
            finalSkippedNoise > 0 ? `已跳过 ${finalSkippedNoise} 句页眉/参考文献噪音` : undefined,
          );
        } else {
          notify(
            'success',
            `${scopeLabel}已翻译 ${res.updated_count} 句`,
            `双语对照译文已实时同步${skipDetail}`,
          );
        }
        return res;
      } catch (err: unknown) {
        if (controller.signal.aborted) {
          if (session.pausedByUser) {
            notify('info', '已暂停翻译（已完成的译文已自动保存）');
          }
          return null;
        }
        const msg = err instanceof Error ? err.message : '翻译请求失败';
        notify('error', hadStreamError ? '流式翻译中断' : '翻译请求失败', msg);
        return null;
      } finally {
        if (streamAbortRef.current === session) {
          streamAbortRef.current = null;
          setStreamingTranslate(null);
          setIsTranslatingBilingualPages(false);
        }
      }
    },
    [
      activePaper,
      apiSettings,
      llmStatus,
      notify,
      selectedServerModel,
      currentPageNumRef,
      sentencesRef,
      setSentences,
      setPapers,
      setActivePaper,
      setTranslationModalOpen,
      loadedSymbolsPaperIdRef,
    ],
  );

  const handleTranslateBilingualPages = useCallback(
    async (pageNums: number[] | null): Promise<void> => {
      if (!activePaper || isTranslatingBilingualPages) {
        return;
      }
      const useServerDefault = Boolean(llmStatus?.configured);
      const hasCustom = Boolean(
        apiSettings.apiKey.trim() && apiSettings.baseUrl.trim() && apiSettings.model.trim(),
      );
      if (!useServerDefault && !hasCustom) {
        setTranslationModalOpen(true);
        notify('info', '请先配置 API 或使用外部 AI 接力翻译');
        return;
      }

      await handleStreamTranslateApi({
        useServerDefault,
        onlyMissing: true,
        pageNums: pageNums && pageNums.length > 0 ? pageNums : undefined,
        skipNoise: true,
        priorityPage: pageNums?.[0] ?? currentPageNumRef.current,
      });
    },
    [
      activePaper,
      apiSettings,
      handleStreamTranslateApi,
      isTranslatingBilingualPages,
      llmStatus,
      notify,
      currentPageNumRef,
      setTranslationModalOpen,
    ],
  );

  return {
    expandedGlossSeqIds,
    loadingGlossSeqIds,
    isTranslatingBilingualPages,
    streamingTranslate,
    abortActiveStreamSilently,
    handleStopStreamingTranslate,
    resetGlossStateForPaperLoad,
    handleEditTranslation,
    fetchGlossForSeq,
    handleRequestGloss,
    handleCloseGloss,
    handleSaveGlossTokens,
    handleStreamTranslateApi,
    handleTranslateBilingualPages,
  };
}
