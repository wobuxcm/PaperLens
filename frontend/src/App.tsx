import React, { useCallback, useMemo, useRef, useState } from 'react';
import { BookOpen, Maximize, Minimize, Minimize2, Moon, Sun } from 'lucide-react';
import {
  pageImage,
  type AskHistoryItem,
  type GlobalSearchHit,
  type Jump,
  type SaveCard,
  type ToolTarget,
} from './research/api';
import type {
  InkLassoActionPayload,
  InkLassoActionType,
} from './components/InkPageOverlay';
import { useVocabulary } from './research/useVocabulary';
import { LibraryEditor } from './research/LibraryTools';
import { EmptyPaperWorkspace } from './components/EmptyPaperWorkspace';
import { LibrarySidebar } from './components/LibrarySidebar';
import { NotesPanel } from './components/NotesPanel';
import { PinnedFiguresDock } from './components/PinnedFiguresDock';
import { QuickNotePopover } from './components/QuickNotePopover';
import { ReferencePreviewPopover } from './components/ReferencePreviewPopover';
import { SearchBarPopover } from './components/SearchBarPopover';
import { ToastStack } from './components/ToastStack';
import { TopBar } from './components/TopBar';
import type {
  AiNoteSummaryRequest,
  ApiSettings,
  EquationRefItem,
  PageJumpRequest,
  PaperSummary,
  PaperSymbolItem,
  QuickNoteDraft,
  ToastKind,
  ToastMessage,
} from './types/paper';
import { formatQuickNoteMarkdown } from './utils/noteCards';
import {
  loadApiSettings,
  loadSelectedServerModel,
  loadUseServerApiForGloss,
  persistApiSettings,
  persistSelectedServerModel,
  persistUseServerApiForGloss,
} from './utils/storage';
import { extractFallbackExcerptForBox } from './hooks/appHelpers';
import { useInkWorkspace } from './hooks/useInkWorkspace';
import { usePaperLibrary, type PaperLibraryLifecycle } from './hooks/usePaperLibrary';
import { usePaperNotesAndHighlights } from './hooks/usePaperNotesAndHighlights';
import { useReaderShortcuts } from './hooks/useReaderShortcuts';
import { useReaderUiAndZen } from './hooks/useReaderUiAndZen';
import { useTranslationFlow } from './hooks/useTranslationFlow';

const ResearchTools = React.lazy(() => import('./research/ResearchTools'));
const PdfOverlayView = React.lazy(() =>
  import('./components/PdfOverlayView').then((m) => ({ default: m.PdfOverlayView })),
);
const BilingualView = React.lazy(() =>
  import('./components/BilingualView').then((m) => ({ default: m.BilingualView })),
);
const TranslationModal = React.lazy(() =>
  import('./components/TranslationModal').then((m) => ({ default: m.TranslationModal })),
);
const IpadLanModal = React.lazy(() =>
  import('./components/IpadLanModal').then((m) => ({ default: m.IpadLanModal })),
);
const GlossaryModal = React.lazy(() =>
  import('./components/GlossaryModal').then((m) => ({ default: m.GlossaryModal })),
);
const ApiSettingsModal = React.lazy(() =>
  import('./components/ApiSettingsModal').then((m) => ({ default: m.ApiSettingsModal })),
);
const ZoteroGuideModal = React.lazy(() =>
  import('./components/ZoteroGuideModal').then((m) => ({ default: m.ZoteroGuideModal })),
);
const ZoteroNoteSyncModal = React.lazy(() =>
  import('./components/ZoteroNoteSyncModal').then((m) => ({ default: m.ZoteroNoteSyncModal })),
);
const SymbolGlossaryDrawer = React.lazy(() =>
  import('./components/SymbolGlossaryDrawer').then((m) => ({ default: m.SymbolGlossaryDrawer })),
);

export const App: React.FC = () => {
  // Modals & workspace tool targets
  const [translationModalOpen, setTranslationModalOpen] = useState(false);
  const [glossaryModalOpen, setGlossaryModalOpen] = useState(false);
  const [apiSettingsModalOpen, setApiSettingsModalOpen] = useState(false);
  const [ipadModalOpen, setIpadModalOpen] = useState(false);
  const [zoteroGuideOpen, setZoteroGuideOpen] = useState(false);
  const [zoteroSyncModalOpen, setZoteroSyncModalOpen] = useState(false);
  const [tool, setTool] = useState<ToolTarget | null>(null);
  const [editingPaper, setEditingPaper] = useState<PaperSummary | null>(null);

  // Runtime API settings & non-secret server LLM preferences
  const [apiSettings, setApiSettings] = useState<ApiSettings>(() => loadApiSettings());
  const [selectedServerModel, setSelectedServerModel] = useState<string>(() =>
    loadSelectedServerModel(),
  );
  const [useServerApiForGloss, setUseServerApiForGloss] = useState<boolean>(() =>
    loadUseServerApiForGloss(),
  );

  // Toasts & file input ref
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lifecycleRef = useRef<PaperLibraryLifecycle | null>(null);

  const notify = useCallback((kind: ToastKind, title: string, detail?: string): void => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { id, kind, title, detail }]);
    window.setTimeout(
      () => {
        setToasts((prev) => prev.filter((item) => item.id !== id));
      },
      kind === 'error' ? 6500 : 4200,
    );
  }, []);

  const dismissToast = useCallback((id: string): void => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const reportVocabError = useCallback((message: string) => notify('warning', message), [notify]);
  const { recordGloss, refresh: refreshMastered, flush: flushWords } = useVocabulary(reportVocabError);

  const handleUpdateApiSettings = useCallback((next: ApiSettings): void => {
    setApiSettings(next);
    persistApiSettings(next);
  }, []);

  const handleSelectServerModel = useCallback((model: string): void => {
    setSelectedServerModel(model);
    persistSelectedServerModel(model);
  }, []);

  const handleUpdateUseServerApiForGloss = useCallback((enabled: boolean): void => {
    setUseServerApiForGloss(enabled);
    persistUseServerApiForGloss(enabled);
  }, []);

  // 1. Paper library, detail loading, outline/references, reading sync & ask history
  const library = usePaperLibrary({ lifecycleRef, notify });

  const hasApiAvailable = useMemo(() => {
    if (library.llmStatus?.configured) {
      return true;
    }
    return Boolean(
      apiSettings.apiKey.trim() && apiSettings.baseUrl.trim() && apiSettings.model.trim(),
    );
  }, [library.llmStatus, apiSettings]);

  const buildAiNoteAuthPayload = useCallback((): Pick<
    AiNoteSummaryRequest,
    'use_server_default' | 'base_url' | 'api_key' | 'model'
  > | null => {
    if (library.llmStatus?.configured) {
      return {
        use_server_default: true,
        model: selectedServerModel || library.llmStatus.default_model || undefined,
      };
    }
    if (apiSettings.apiKey.trim() && apiSettings.baseUrl.trim() && apiSettings.model.trim()) {
      return {
        use_server_default: false,
        base_url: apiSettings.baseUrl.trim(),
        api_key: apiSettings.apiKey.trim(),
        model: apiSettings.model.trim(),
      };
    }
    return null;
  }, [library.llmStatus, selectedServerModel, apiSettings]);

  // 2. Reader UI, Zen mode, browser fullscreen, theme, references popover & pinned dock
  const ui = useReaderUiAndZen({
    hasActivePaper: Boolean(library.activePaper),
    notify,
  });

  // 3. Notes sync, QuickNote popover, Highlights, Symbols drawer, 30s Digest & Archive export
  const notesDomain = usePaperNotesAndHighlights({
    activePaper: library.activePaper,
    sentencesRef: library.sentencesRef,
    buildAiNoteAuthPayload,
    currentPageNumRef: library.currentPageNumRef,
    setCurrentPageNum: library.setCurrentPageNum,
    setJumpToPageRequest: library.setJumpToPageRequest,
    notify,
  });

  // 4. Translation editing, Word Gloss, SSE streaming translation & external auto-watch polling
  const translationFlow = useTranslationFlow({
    activePaper: library.activePaper,
    sentences: library.sentences,
    sentencesRef: library.sentencesRef,
    setSentences: library.setSentences,
    setActivePaper: library.setActivePaper,
    setPapers: library.setPapers,
    apiSettings,
    llmStatus: library.llmStatus,
    selectedServerModel,
    useServerApiForGloss,
    currentPageNumRef: library.currentPageNumRef,
    translationModalOpen,
    setTranslationModalOpen,
    loadedSymbolsPaperIdRef: notesDomain.loadedSymbolsPaperIdRef,
    fetchPaperDetail: library.fetchPaperDetail,
    recordGloss,
    notify,
  });

  const isModalToolOpen = tool !== null && tool.panel !== 'ask' && tool.panel !== 'recognition';
  const anyModalOpen =
    translationModalOpen ||
    glossaryModalOpen ||
    apiSettingsModalOpen ||
    ipadModalOpen ||
    zoteroGuideOpen ||
    zoteroSyncModalOpen ||
    isModalToolOpen ||
    editingPaper !== null ||
    notesDomain.quickNoteDraft !== null;

  // 5. Freehand ink strokes, undo/redo, chunked persistence, toolbar prefs & scratchpad
  const ink = useInkWorkspace({
    activePaperId: library.activePaper?.id,
    activeNoteIdRef: notesDomain.activeNoteId,
    activeView: ui.activeView,
    anyModalOpen,
    notify,
  });

  // Wire paper lifecycle callbacks synchronously on each render (zero circular deps or stale closures)
  lifecycleRef.current = {
    activeNoteIdRef: notesDomain.activeNoteId,
    onOpenNote: (note) => notesDomain.noteSync.open(note),
    onForgetNote: (paperId) => notesDomain.noteSync.forget(paperId),
    onResetGlossForLoad: translationFlow.resetGlossStateForPaperLoad,
    onHighlightsLoaded: notesDomain.setHighlights,
    onFocusedHighlight: notesDomain.setFocusedHighlight,
    onInkStrokesLoaded: ink.setInkStrokes,
    onBeforePaperSwitch: (hasNextPaper) => {
      translationFlow.abortActiveStreamSilently();
      notesDomain.resetNotesDomainForPaperChange(hasNextPaper);
      ink.resetInkForPaperChange();
      ui.resetUiForPaperChange(hasNextPaper);
    },
    onAbortActiveStream: translationFlow.abortActiveStreamSilently,
    isStreamingPaper: (paperId) => translationFlow.streamingTranslate?.paperId === paperId,
    onApplyViewTransitionSidebar: ui.applyViewTransitionSidebar,
    onClearActiveRefHover: () => ui.setActiveRefHover(null),
    activeView: ui.activeView,
    activeViewRef: ui.activeViewRef,
    setActiveView: ui.setActiveView,
    onSyncServerModelFallback: (status) => {
      setSelectedServerModel((prev) => {
        if (prev && status.available_models.includes(prev)) {
          return prev;
        }
        const fallback = status.default_model || status.available_models[0] || '';
        if (fallback) {
          persistSelectedServerModel(fallback);
        }
        return fallback;
      });
    },
  };

  // 6. Global reader keyboard shortcuts
  useReaderShortcuts({
    activePaper: library.activePaper,
    activeRefHover: ui.activeRefHover,
    setActiveRefHover: ui.setActiveRefHover,
    currentPageNum: library.currentPageNum,
    searchOpen: ui.searchOpen,
    setSearchOpen: ui.setSearchOpen,
    zenMode: ui.zenMode,
    translationModalOpen,
    setTranslationModalOpen,
    glossaryModalOpen,
    setGlossaryModalOpen,
    apiSettingsModalOpen,
    setApiSettingsModalOpen,
    ipadModalOpen,
    setIpadModalOpen,
    zoteroGuideOpen,
    setZoteroGuideOpen,
    zoteroSyncModalOpen,
    setZoteroSyncModalOpen,
    quickNoteDraft: notesDomain.quickNoteDraft,
    setQuickNoteDraft: notesDomain.setQuickNoteDraft,
    tool,
    setTool,
    editingPaper,
    symbolsOpen: notesDomain.symbolsOpen,
    setSymbolsOpen: notesDomain.setSymbolsOpen,
    setNotesOpen: notesDomain.setNotesOpen,
    handleJumpToPage: library.handleJumpToPage,
    handleToggleCropMargins: ui.handleToggleCropMargins,
    exitZenMode: ui.exitZenMode,
    handleToggleZenMode: ui.handleToggleZenMode,
  });

  // Cross-domain research tool & lasso / scratchpad orchestration
  const openTool = (next: ToolTarget) => {
    notesDomain.setQuickNoteDraft(null);
    ui.setActiveRefHover(null);
    ui.setSearchOpen(false);
    if (next.panel === 'vocabulary') void flushWords();
    if (next.draft?.equation?.bbox) next = { ...next, box: next.draft.equation.bbox };
    if (!next.box && (next.draft?.seqId || next.draft?.blockId)) {
      const found = library.sentences.find((s) => s.seq_id === next.draft?.seqId);
      const block = library.blocks.find((b) => b.id === (next.draft?.blockId || found?.block_id));
      const size = library.pageSizes[String(next.draft.pageNum)];
      if (block && size) {
        const [x, y, right, bottom] = block.bbox;
        next = {
          ...next,
          box: [
            Math.max(0, x / size.width - 0.02),
            Math.max(0, y / size.height - 0.02),
            Math.min(1, right / size.width + 0.02),
            Math.min(1, bottom / size.height + 0.02),
          ],
        };
      }
    }
    if (next.panel === 'ask' && (next.box || next.annotatedImageUrl || next.draft?.sourceText)) {
      next = { ...next, attachmentNonce: next.attachmentNonce ?? Date.now() };
    }
    setTool(next);
  };

  const askEquation = (equation: EquationRefItem) => {
    openTool({
      panel: 'ask',
      attachmentNonce: Date.now(),
      draft: {
        x: 0,
        y: 0,
        pageNum: equation.page_num,
        sourceText: equation.text,
        equation,
        blockId: equation.block_id ?? undefined,
        seqId: library.sentences.find((s) => s.block_id === equation.block_id)?.seq_id,
      },
    });
  };

  const askSentenceDraft = (draft: QuickNoteDraft) => {
    openTool({ panel: 'ask', draft, attachmentNonce: Date.now() });
  };

  const handleOpenAskHistoryItem = (item: AskHistoryItem): void => {
    openTool({
      panel: 'ask',
      historyId: item.id,
      box: item.bbox ?? undefined,
      draft: {
        x: 0,
        y: 0,
        pageNum: item.page_num,
        sourceText: item.excerpt,
      },
    });
  };

  const handleLassoAction = (
    action: InkLassoActionType,
    payload: InkLassoActionPayload,
    extractedText?: string,
    extractedMeta?: {
      translatedText?: string;
      blockId?: string | null;
      seqId?: string;
    },
  ): void => {
    if (!library.activePaper) {
      return;
    }
    const fallback = extractFallbackExcerptForBox(
      payload.pageNum,
      payload.bbox,
      library.pageSizes,
      library.blocks,
      library.sentences,
    );
    const resolvedText = (extractedText ?? '').trim() || fallback.sourceText;
    const resolvedTranslated =
      (extractedMeta?.translatedText ?? '').trim() || fallback.translatedText;
    const resolvedBlockId = extractedMeta?.blockId ?? fallback.blockId;
    const resolvedSeqId = extractedMeta?.seqId ?? fallback.seqId;

    if (action === 'quicknote') {
      ui.setActiveRefHover(null);
      const cropUrl = pageImage(library.activePaper.id, payload.pageNum, payload.bbox);
      notesDomain.setQuickNoteDraft({
        x: Math.round((typeof window !== 'undefined' ? window.innerWidth : 1024) * 0.44),
        y: Math.round((typeof window !== 'undefined' ? window.innerHeight : 768) * 0.24),
        pageNum: payload.pageNum,
        blockId: resolvedBlockId ?? undefined,
        seqId: resolvedSeqId,
        sourceText: resolvedText,
        translatedText: resolvedTranslated || undefined,
        box: payload.bbox,
        cropUrl,
        annotatedImageUrl: payload.annotatedImageUrl ?? undefined,
        source: 'lasso',
      });
      return;
    }

    openTool({
      panel: 'ask',
      box: payload.bbox,
      annotatedImageUrl: payload.annotatedImageUrl ?? undefined,
      attachmentNonce: Date.now(),
      draft: {
        x: 0,
        y: 0,
        pageNum: payload.pageNum,
        sourceText: resolvedText,
      },
    });
  };

  const handleAskScratchpad = (pageNum: number, dataUrl: string): void => {
    openTool({
      panel: 'ask',
      annotatedImageUrl: dataUrl,
      attachmentNonce: Date.now(),
      initialPrompt: '请识别我在草稿纸上的手写公式/推导过程，转为标准 LaTeX 并解释关键步骤。',
      draft: {
        x: 0,
        y: 0,
        pageNum,
        sourceText: '',
      },
    });
  };

  const handleSaveScratchpadToNote = (pageNum: number, _dataUrl: string): void => {
    if (!library.activePaper) {
      return;
    }
    const strokeCount = ink.inkStrokesRef.current.filter(
      (s) => s.layer === 'scratchpad' && s.page_num === pageNum,
    ).length;
    const noteCard = formatQuickNoteMarkdown({
      category: 'method',
      pageNum,
      thought: `推公式草稿纸推导记录（P.${pageNum} · 共 ${strokeCount} 笔）\n手写草稿已自动按页保存于本地，点击页码回跳后打开草稿纸可继续推导或一键转 LaTeX。`,
    });
    notesDomain.setNotesOpen(true);
    void notesDomain.appendNoteMarkdown(
      noteCard,
      `已将 P.${pageNum} 草稿记录记入笔记`,
      '点击右侧卡片页码即可回到对应页面打开草稿纸',
    );
  };

  const handleAskSymbol = (item: PaperSymbolItem): void => {
    const matchedSentence = library.sentencesRef.current.find((s) => s.seq_id === item.first_seq_id);
    const rawEvidence = matchedSentence?.source_text || item.evidence_en;
    const excerpt = rawEvidence.startsWith(item.symbol)
      ? rawEvidence
      : `${item.symbol}: ${rawEvidence}`;
    openTool({
      panel: 'ask',
      definition: true,
      draft: {
        x: 0,
        y: 0,
        pageNum: item.first_page,
        sourceText: excerpt,
        translatedText: matchedSentence?.translated_text ?? item.evidence_zh ?? undefined,
        seqId: item.first_seq_id,
        blockId: item.first_block_id ?? matchedSentence?.block_id ?? undefined,
      },
    });
  };

  const isFloatingTool = tool !== null && (tool.panel === 'ask' || tool.panel === 'recognition');

  const jumpFromTool: Jump = (paperId, pageNum, seqId, blockId) => {
    const keepFloating =
      isFloatingTool &&
      library.activePaper?.id === paperId &&
      (typeof window === 'undefined' || window.innerWidth >= 820);
    if (!keepFloating) {
      setTool(null);
    }
    ui.closeSidebarOnMobile();
    const target = { pageNum, seqId, blockId, nonce: Date.now() };
    if (library.activePaper?.id === paperId) library.setJumpToPageRequest(target);
    else {
      library.pendingJump.current = { paperId, target };
      library.setSelectedPaperId(paperId);
    }
  };

  const handleJumpToGlobalHit = useCallback(
    (hit: GlobalSearchHit): void => {
      setTool(null);
      ui.closeSidebarOnMobile();
      const nonce = Date.now();
      const pageNum = Math.max(1, hit.page_num);

      if (hit.source === 'note') {
        notesDomain.setNotesOpen(true);
      }

      if (hit.highlight_id) {
        if (library.activePaper?.id === hit.paper_id) {
          notesDomain.setFocusedHighlight({ id: hit.highlight_id, pageNum, nonce });
          library.setCurrentPageNum(pageNum);
          library.currentPageNumRef.current = pageNum;
          library.setJumpToPageRequest({ pageNum, nonce });
        } else {
          library.pendingJump.current = { paperId: hit.paper_id, target: { pageNum, nonce } };
          library.pendingHighlightRef.current = {
            paperId: hit.paper_id,
            id: hit.highlight_id,
            pageNum,
            nonce,
          };
          library.setSelectedPaperId(hit.paper_id);
        }
        return;
      }

      const target: PageJumpRequest = {
        pageNum,
        seqId: hit.seq_id ?? undefined,
        blockId: hit.block_id ?? undefined,
        nonce,
      };
      if (library.activePaper?.id === hit.paper_id) {
        library.setJumpToPageRequest(target);
      } else {
        library.pendingJump.current = { paperId: hit.paper_id, target };
        library.setSelectedPaperId(hit.paper_id);
      }
    },
    [
      library.activePaper,
      library.currentPageNumRef,
      library.pendingHighlightRef,
      library.pendingJump,
      library.setCurrentPageNum,
      library.setJumpToPageRequest,
      library.setSelectedPaperId,
      notesDomain.setFocusedHighlight,
      notesDomain.setNotesOpen,
      ui.closeSidebarOnMobile,
    ],
  );

  const saveResearchCard: SaveCard = async (pageNum, thought, sourceText, method = false) => {
    if (!library.activePaper) return false;
    const card = formatQuickNoteMarkdown({
      category: method ? 'method' : 'question',
      pageNum,
      thought,
      sourceText,
    });
    const ok = await notesDomain.noteSync.append(library.activePaper.id, card);
    if (ok) notify('success', `速记卡已保存 · P.${pageNum}`);
    return ok;
  };

  return (
    <div ref={ui.appShellRef} className={ui.appShellClassName}>
      {ui.zenMode && (
        <div
          className="zen-top-trigger"
          onMouseEnter={ui.revealZenChrome}
          onMouseLeave={ui.scheduleHideZenChrome}
          aria-hidden="true"
        />
      )}
      <TopBar
        paper={library.activePaper}
        activeView={ui.activeView}
        sidebarOpen={ui.sidebarOpen}
        notesOpen={notesDomain.notesOpen}
        chatOpen={tool?.panel === 'ask'}
        currentPageNum={library.activePaper ? library.currentPageNum : undefined}
        searchOpen={ui.searchOpen}
        onToggleSearch={() => ui.setSearchOpen((prev) => !prev)}
        pinnedCount={ui.pinnedItems.length}
        pinnedDockOpen={ui.pinnedDockOpen}
        onTogglePinnedDock={() => ui.setPinnedDockOpen((prev) => !prev)}
        symbolsOpen={notesDomain.symbolsOpen}
        onToggleSymbols={() => notesDomain.setSymbolsOpen((prev) => !prev)}
        onToggleSidebar={ui.handleToggleSidebar}
        onToggleNotes={() => notesDomain.setNotesOpen((prev) => !prev)}
        onAsk={() => setTool((prev) => (prev?.panel === 'ask' ? null : { panel: 'ask' }))}
        onRecognize={() => openTool({ panel: 'recognition' })}
        onOpenSeminarBrief={() => openTool({ panel: 'seminar' })}
        onOpenDigest={notesDomain.handleOpenDigestCard}
        onExportArchive={notesDomain.handleExportArchiveDownload}
        isExportingArchive={notesDomain.isExportingArchive}
        onJump={library.handleJumpToPage}
        onViewChange={library.handleViewChange}
        onOpenTranslationModal={() => setTranslationModalOpen(true)}
        onOpenIpadModal={() => setIpadModalOpen(true)}
        zenMode={ui.zenMode}
        onToggleZenMode={ui.handleToggleZenMode}
        onChromePointerEnter={ui.zenMode ? ui.revealZenChrome : undefined}
        onChromePointerLeave={ui.zenMode ? ui.scheduleHideZenChrome : undefined}
        readingTheme={ui.themePrefs.theme}
        darkPdfInvert={ui.themePrefs.darkPdfInvert}
        onChangeTheme={ui.handleChangeTheme}
        onToggleDarkPdfInvert={ui.handleToggleDarkPdfInvert}
      />

      <main className="workspace-body">
        {ui.sidebarOpen && (
          <>
            <div
              className="drawer-backdrop"
              onClick={() => ui.setSidebarOpen(false)}
              aria-hidden="true"
            />
            <LibrarySidebar
              papers={library.papers}
              selectedPaperId={library.selectedPaperId}
              health={library.health}
              llmStatus={library.llmStatus}
              zoteroStatus={library.zoteroStatus}
              isUploading={library.isUploading}
              isSampleLoading={library.isSampleLoading}
              isZoteroImporting={library.isZoteroImporting}
              outlineItems={library.outlineItems}
              isOutlineLoading={library.isOutlineLoading}
              currentPageNum={library.currentPageNum}
              onJumpToOutline={library.handleJumpToOutline}
              fileInputRef={fileInputRef}
              onSelectPaper={library.setSelectedPaperId}
              onUploadFile={library.handleUploadFile}
              onLoadSample={library.handleLoadSample}
              onImportZotero={library.handleImportZotero}
              onDeletePaper={library.handleDeletePaper}
              onOpenGlossary={() => setGlossaryModalOpen(true)}
              onTools={openTool}
              onEditLibrary={setEditingPaper}
              onOpenApiSettings={() => setApiSettingsModalOpen(true)}
              onOpenZoteroGuide={() => setZoteroGuideOpen(true)}
              onCloseMobileDrawer={ui.closeSidebarOnMobile}
            />
          </>
        )}

        <section className="reading-stage" aria-label="论文阅读画布">
          {library.activePaper && (
            <SearchBarPopover
              isOpen={ui.searchOpen}
              sentences={library.sentences}
              blocks={library.blocks}
              onClose={() => ui.setSearchOpen(false)}
              onJumpToMatch={library.handleJumpToSearchMatch}
            />
          )}

          <React.Suspense fallback={<div className="lazy-view-fallback">正在加载阅读画布…</div>}>
            {ui.activeView === 'pdf' && library.activePaper ? (
              <PdfOverlayView
                key={library.activePaper.id}
                paper={library.activePaper}
                blocks={library.blocks}
                sentences={library.sentences}
                pageSizes={library.pageSizes}
                jumpToPageRequest={library.jumpToPageRequest}
                referenceEvents={ui.referenceEvents}
                onAskEquation={askEquation}
                initialPageNum={library.initialPageNumForView}
                references={library.references}
                pinnedIds={ui.pinnedIds}
                onCurrentPageChange={library.handleCurrentPageChange}
                onTogglePinReference={ui.handleTogglePinReference}
                onOpenQuickNote={notesDomain.setQuickNoteDraft}
                askHistory={library.askHistory}
                onOpenAskHistoryItem={handleOpenAskHistoryItem}
                onDeleteAskHistoryItem={library.handleDeleteAskHistoryFromAnchor}
                highlights={notesDomain.highlights}
                focusedHighlight={notesDomain.focusedHighlight}
                onUpdateHighlight={notesDomain.handleUpdateHighlight}
                onDeleteHighlight={notesDomain.handleDeleteHighlight}
                onAppendHighlightToNote={notesDomain.handleAppendHighlightToNote}
                cropMargins={ui.cropMargins}
                onToggleCropMargins={ui.handleToggleCropMargins}
                inkStrokes={ink.inkStrokes}
                inkTool={ink.inkTool}
                inkPenColor={ink.inkPenColor}
                inkHighlighterColor={ink.inkHighlighterColor}
                inkWidthPreset={ink.inkWidthPreset}
                inkInputMode={ink.inkInputMode}
                penScrollHold={ink.penScrollHold}
                hasScrolledDuringHoldRef={ink.hasScrolledDuringHoldRef}
                inkStraightenHighlighter={ink.inkStraightenHighlighter}
                inkVisible={ink.inkVisible}
                inkToolbarCollapsed={ink.inkToolbarCollapsed}
                scratchpadOpen={ink.scratchpadOpen}
                canUndoInk={ink.canUndoInk}
                canRedoInk={ink.canRedoInk}
                showInkTouchFallbackHint={ink.showInkTouchFallbackHint}
                onInkToolChange={ink.handleInkToolChange}
                onInkPenColorChange={ink.setInkPenColor}
                onInkHighlighterColorChange={ink.setInkHighlighterColor}
                onInkWidthPresetChange={ink.setInkWidthPreset}
                onInkInputModeChange={ink.handleInkInputModeChange}
                onPenScrollHoldChange={ink.setPenScrollHold}
                onTogglePenScrollLock={ink.handleTogglePenScrollLock}
                onPenScrollGesture={ink.handlePenScrollGesture}
                onInkStraightenHighlighterChange={ink.setInkStraightenHighlighter}
                onToggleInkVisible={ink.handleToggleInkVisible}
                onInkToolbarCollapsedChange={ink.setInkToolbarCollapsed}
                onToggleScratchpad={ink.handleToggleScratchpad}
                onSetScratchpadOpen={ink.setScratchpadOpen}
                onCommitInkStroke={ink.handleCreateInkStroke}
                onDeleteInkStroke={ink.handleDeleteInkStroke}
                onUpdateInkStrokes={ink.handleUpdateInkStrokes}
                onDeleteInkStrokes={ink.handleDeleteInkStrokes}
                onClearInkPage={ink.handleClearInkPage}
                onClearAllInk={ink.handleClearAllInk}
                onUndoInk={ink.handleUndoInk}
                onRedoInk={ink.handleRedoInk}
                onLassoAction={handleLassoAction}
                onAskScratchpad={handleAskScratchpad}
                onSaveScratchpadToNote={handleSaveScratchpadToNote}
                onInkTouchFallbackHint={() => ink.setShowInkTouchFallbackHint(true)}
                onDismissInkTouchFallbackHint={() => ink.setShowInkTouchFallbackHint(false)}
              />
            ) : library.activePaper ? (
              <BilingualView
                key={`bi-${library.activePaper.id}`}
                paper={library.activePaper}
                blocks={library.blocks}
                sentences={library.sentences}
                pageSizes={library.pageSizes}
                references={library.references}
                referenceEvents={ui.referenceEvents}
                pinnedIds={ui.pinnedIds}
                highlights={notesDomain.highlights}
                askHistory={library.askHistory}
                onOpenAskHistoryItem={handleOpenAskHistoryItem}
                onDeleteAskHistoryItem={library.handleDeleteAskHistoryFromAnchor}
                focusedHighlight={notesDomain.focusedHighlight}
                onUpdateHighlight={notesDomain.handleUpdateHighlight}
                onDeleteHighlight={notesDomain.handleDeleteHighlight}
                onAppendHighlightToNote={notesDomain.handleAppendHighlightToNote}
                cropMargins={ui.cropMargins}
                onToggleCropMargins={ui.handleToggleCropMargins}
                initialPageNum={library.initialPageNumForView}
                jumpToPageRequest={library.jumpToPageRequest}
                expandedGlossSeqIds={translationFlow.expandedGlossSeqIds}
                loadingGlossSeqIds={translationFlow.loadingGlossSeqIds}
                hasApiAvailable={hasApiAvailable}
                isTranslatingPages={translationFlow.isTranslatingBilingualPages}
                onCurrentPageChange={library.handleCurrentPageChange}
                onEditTranslation={translationFlow.handleEditTranslation}
                onRequestGloss={translationFlow.handleRequestGloss}
                onCloseGloss={translationFlow.handleCloseGloss}
                onSaveGlossTokens={translationFlow.handleSaveGlossTokens}
                onRefreshGloss={(seqId) => translationFlow.fetchGlossForSeq(seqId, true)}
                onAddToNotes={notesDomain.handleAddToNotes}
                onOpenQuickNote={notesDomain.setQuickNoteDraft}
                onAskEquation={askEquation}
                onAskSentence={askSentenceDraft}
                onTogglePinReference={ui.handleTogglePinReference}
                onHoverReference={ui.handleHoverReference}
                onLeaveReference={ui.handleLeaveReference}
                onClickReference={ui.handleClickReference}
                onTranslatePages={translationFlow.handleTranslateBilingualPages}
                onOpenTranslationModal={() => setTranslationModalOpen(true)}
                headerFooterSeqIds={library.headerFooterSeqIds}
                referenceSeqIds={library.referenceSeqIds}
                streamingTranslate={translationFlow.streamingTranslate}
                onStopStreamingTranslate={translationFlow.handleStopStreamingTranslate}
                zenMode={ui.zenMode}
                onToggleZenMode={ui.handleToggleZenMode}
                inkStrokes={ink.inkStrokes}
                inkTool={ink.inkTool}
                inkPenColor={ink.inkPenColor}
                inkHighlighterColor={ink.inkHighlighterColor}
                inkWidthPreset={ink.inkWidthPreset}
                inkInputMode={ink.inkInputMode}
                penScrollHold={ink.penScrollHold}
                hasScrolledDuringHoldRef={ink.hasScrolledDuringHoldRef}
                inkStraightenHighlighter={ink.inkStraightenHighlighter}
                inkVisible={ink.inkVisible}
                inkToolbarCollapsed={ink.inkToolbarCollapsed}
                scratchpadOpen={ink.scratchpadOpen}
                canUndoInk={ink.canUndoInk}
                canRedoInk={ink.canRedoInk}
                showInkTouchFallbackHint={ink.showInkTouchFallbackHint}
                onInkToolChange={ink.handleInkToolChange}
                onInkPenColorChange={ink.setInkPenColor}
                onInkHighlighterColorChange={ink.setInkHighlighterColor}
                onInkWidthPresetChange={ink.setInkWidthPreset}
                onInkInputModeChange={ink.handleInkInputModeChange}
                onPenScrollHoldChange={ink.setPenScrollHold}
                onTogglePenScrollLock={ink.handleTogglePenScrollLock}
                onPenScrollGesture={ink.handlePenScrollGesture}
                onInkStraightenHighlighterChange={ink.setInkStraightenHighlighter}
                onToggleInkVisible={ink.handleToggleInkVisible}
                onInkToolbarCollapsedChange={ink.setInkToolbarCollapsed}
                onToggleScratchpad={ink.handleToggleScratchpad}
                onSetScratchpadOpen={ink.setScratchpadOpen}
                onCommitInkStroke={ink.handleCreateInkStroke}
                onDeleteInkStroke={ink.handleDeleteInkStroke}
                onUpdateInkStrokes={ink.handleUpdateInkStrokes}
                onDeleteInkStrokes={ink.handleDeleteInkStrokes}
                onClearInkPage={ink.handleClearInkPage}
                onClearAllInk={ink.handleClearAllInk}
                onUndoInk={ink.handleUndoInk}
                onRedoInk={ink.handleRedoInk}
                onLassoAction={handleLassoAction}
                onAskScratchpad={handleAskScratchpad}
                onSaveScratchpadToNote={handleSaveScratchpadToNote}
                onInkTouchFallbackHint={() => ink.setShowInkTouchFallbackHint(true)}
                onDismissInkTouchFallbackHint={() => ink.setShowInkTouchFallbackHint(false)}
              />
            ) : (
              <EmptyPaperWorkspace
                isSampleLoading={library.isSampleLoading}
                onLoadSample={library.handleLoadSample}
                onOpenUpload={() => {
                  ui.setSidebarOpen(true);
                  fileInputRef.current?.click();
                }}
              />
            )}
          </React.Suspense>

          {library.activePaper && (
            <PinnedFiguresDock
              items={ui.pinnedItems}
              isOpen={ui.pinnedDockOpen}
              onClose={() => ui.setPinnedDockOpen(false)}
              onRemoveItem={ui.handleRemovePinnedItem}
              onClearAll={ui.handleClearPinnedItems}
              onJumpToPage={(pageNum) => library.handleJumpToPage(pageNum)}
            />
          )}
        </section>

        {notesDomain.notesOpen && (
          <NotesPanel
            key={library.activePaper?.id ?? 'empty'}
            paper={library.activePaper}
            conflict={notesDomain.noteConflict}
            onResolve={(choice) => {
              if (library.activePaper) notesDomain.noteSync.resolve(library.activePaper.id, choice);
            }}
            onAppend={(entry) => {
              if (library.activePaper) void notesDomain.noteSync.append(library.activePaper.id, entry);
            }}
            content={notesDomain.noteContent}
            saveState={notesDomain.noteSaveState}
            updatedAt={notesDomain.noteUpdatedAt}
            hasApiAvailable={hasApiAvailable}
            isGeneratingPaperSummary={notesDomain.isGeneratingPaperSummary}
            onChangeContent={notesDomain.handleNoteContentChange}
            onSaveNow={notesDomain.handleSaveNoteNow}
            onGeneratePaperSummary={notesDomain.handleGeneratePaperSummary}
            onJumpToPage={library.handleJumpToPage}
            onOpenZoteroSync={() => setZoteroSyncModalOpen(true)}
            onClose={() => notesDomain.setNotesOpen(false)}
            highlights={notesDomain.highlights}
            onJumpToHighlight={notesDomain.handleJumpToHighlight}
            onDeleteHighlight={notesDomain.handleDeleteHighlight}
            onOpenSeminarBrief={() => openTool({ panel: 'seminar' })}
            requestedTab={notesDomain.requestedNotesTab}
            requestedTabNonce={notesDomain.requestedNotesTabNonce}
            digest={notesDomain.digest}
            isDigestLoading={notesDomain.isDigestLoading}
            isDigestRefiningAi={notesDomain.isDigestRefiningAi}
            digestError={notesDomain.digestError}
            onEnsureDigestLoaded={notesDomain.handleEnsureDigestLoaded}
            onRefreshLocalDigest={notesDomain.handleRefreshLocalDigest}
            onRefineDigestWithAi={notesDomain.handleRefineDigestWithAi}
            onJumpToDigestAnchor={notesDomain.handleJumpToDigestAnchor}
            onExportArchive={notesDomain.handleExportArchive}
            isExportingArchive={notesDomain.isExportingArchive}
            voiceAuth={buildAiNoteAuthPayload()}
          />
        )}
      </main>

      <React.Suspense fallback={null}>
        {notesDomain.symbolsOpen && (
          <SymbolGlossaryDrawer
            isOpen={notesDomain.symbolsOpen}
            paperId={library.activePaper?.id ?? null}
            items={notesDomain.symbolItems}
            isLoading={notesDomain.symbolsLoading}
            error={notesDomain.symbolsError}
            onClose={() => notesDomain.setSymbolsOpen(false)}
            onRefresh={notesDomain.handleRefreshSymbols}
            onJumpToSentence={notesDomain.handleJumpToSymbolSentence}
            onAskSymbol={handleAskSymbol}
          />
        )}
      </React.Suspense>

      <ReferencePreviewPopover
        activeRef={ui.activeRefHover}
        references={library.references}
        pinnedIds={ui.pinnedIds}
        onMouseEnterPopover={ui.handleMouseEnterRefPopover}
        onMouseLeavePopover={ui.handleMouseLeaveRefPopover}
        onClose={ui.handleCloseRefPopover}
        onJumpToPage={library.handleJumpToPage}
        onTogglePin={ui.handleTogglePinReference}
        onAskEquation={askEquation}
        onOpenPaper={(paperId) => {
          ui.setActiveRefHover(null);
          library.setSelectedPaperId(paperId);
        }}
      />

      {notesDomain.quickNoteDraft && library.activePaper && (
        <QuickNotePopover
          draft={notesDomain.quickNoteDraft}
          hasApiAvailable={hasApiAvailable}
          isAiSummarizing={notesDomain.isAiNoteSummarizing}
          auth={buildAiNoteAuthPayload()}
          paperTitle={library.activePaper.title}
          onRecognizeFormula={notesDomain.handleRecognizeQuickNoteFormula}
          onSaveManual={notesDomain.handleQuickNoteSaveManual}
          onResearch={(kind) =>
            openTool({
              panel: kind === 'recognition' ? 'recognition' : 'ask',
              box: notesDomain.quickNoteDraft?.box,
              draft: notesDomain.quickNoteDraft ?? undefined,
              definition: kind === 'definition',
            })
          }
          onSaveAiDigest={notesDomain.handleQuickNoteSaveAiDigest}
          onClose={() => notesDomain.setQuickNoteDraft(null)}
        />
      )}

      <React.Suspense fallback={null}>
        {translationModalOpen && library.activePaper && (
          <TranslationModal
            paper={library.activePaper}
            apiSettings={apiSettings}
            llmStatus={library.llmStatus}
            selectedServerModel={selectedServerModel}
            currentPageNum={library.currentPageNum}
            streamingTranslate={translationFlow.streamingTranslate}
            onSelectServerModel={handleSelectServerModel}
            onUpdateApiSettings={handleUpdateApiSettings}
            onPaperUpdated={() => library.fetchPaperDetail(library.activePaper!.id, true)}
            onStreamTranslateApi={translationFlow.handleStreamTranslateApi}
            onStopStreamingTranslate={translationFlow.handleStopStreamingTranslate}
            onSwitchToPdfView={() => library.handleViewChange('bilingual')}
            onClose={() => setTranslationModalOpen(false)}
            onNotify={notify}
          />
        )}

        {ipadModalOpen && (
          <IpadLanModal
            paper={library.activePaper}
            onClose={() => setIpadModalOpen(false)}
            onNotify={notify}
          />
        )}

        {zoteroGuideOpen && (
          <ZoteroGuideModal
            zoteroDataDir={library.zoteroStatus?.data_dir ?? null}
            onClose={() => setZoteroGuideOpen(false)}
          />
        )}

        {zoteroSyncModalOpen && library.activePaper && (
          <ZoteroNoteSyncModal
            paper={library.activePaper}
            noteContent={notesDomain.noteContent}
            onClose={() => setZoteroSyncModalOpen(false)}
            onNotify={notify}
          />
        )}

        {glossaryModalOpen && (
          <GlossaryModal onClose={() => setGlossaryModalOpen(false)} onNotify={notify} />
        )}

        {apiSettingsModalOpen && (
          <ApiSettingsModal
            settings={apiSettings}
            llmStatus={library.llmStatus}
            selectedServerModel={selectedServerModel}
            useServerApiForGloss={useServerApiForGloss}
            onSave={(nextCustom, nextServerModel, nextUseServerGloss) => {
              handleUpdateApiSettings(nextCustom);
              handleSelectServerModel(nextServerModel);
              handleUpdateUseServerApiForGloss(nextUseServerGloss);
              notify('success', 'API 与逐词词注设置已更新');
            }}
            onClose={() => setApiSettingsModalOpen(false)}
          />
        )}
      </React.Suspense>

      {editingPaper && (
        <LibraryEditor
          paper={editingPaper}
          papers={library.papers}
          onClose={() => setEditingPaper(null)}
          onSave={(paper) => {
            library.setPapers((prev) => prev.map((p) => (p.id === paper.id ? paper : p)));
            library.setActivePaper((prev) => (prev?.id === paper.id ? paper : prev));
            notify('success', '已保存分组、标签和阅读状态');
          }}
        />
      )}
      {tool && (
        <React.Suspense
          fallback={
            isFloatingTool ? (
              <aside className="pl-float-window pl-float-loading">正在加载研读工具…</aside>
            ) : (
              <div className="modal-backdrop">正在加载研读工具…</div>
            )
          }
        >
          <ResearchTools
            target={tool}
            paper={library.activePaper}
            papers={library.papers}
            page={library.currentPageNum}
            auth={buildAiNoteAuthPayload()}
            availableModels={library.llmStatus?.available_models ?? []}
            onClose={() => setTool(null)}
            onSettings={() => {
              setTool(null);
              setApiSettingsModalOpen(true);
            }}
            jump={jumpFromTool}
            onJumpToGlobalHit={handleJumpToGlobalHit}
            saveCard={saveResearchCard}
            onMastered={refreshMastered}
            flushWords={flushWords}
            refreshPaper={async () => {
              if (library.activePaper) await library.fetchPaperDetail(library.activePaper.id, true);
            }}
            pinnedFigureLabels={ui.pinnedItems.map((item) => item.displayLabel)}
            highlightCount={notesDomain.highlights.length}
            hasNotes={notesDomain.noteContent.trim().length > 0}
            askHistory={library.askHistory}
            onAskHistoryCreated={library.handleAskHistoryCreated}
            onAskHistoryDeleted={library.handleAskHistoryDeleted}
            onAskHistoryCleared={library.handleAskHistoryCleared}
            onAppendToNotes={(markdown) => {
              notesDomain.setNotesOpen(true);
              void notesDomain.appendNoteMarkdown(markdown, '组会汇报讲稿已追加到本篇笔记');
            }}
          />
        </React.Suspense>
      )}
      {ui.zenMode && library.activePaper && (
        <div className="zen-floating-capsule" role="toolbar" aria-label="沉浸阅读快捷栏">
          <span className="zen-capsule-page">
            P.{library.currentPageNum}/{library.activePaper.page_count}
          </span>
          <span className="zen-capsule-divider" aria-hidden="true" />
          <button
            type="button"
            className="zen-capsule-btn"
            onClick={ui.handleCycleTheme}
            title="切换阅读主题（素纸 / 暖纸 / 暗夜）"
            aria-label={`切换阅读主题（当前：${
              ui.themePrefs.theme === 'paper'
                ? '素纸'
                : ui.themePrefs.theme === 'warm'
                  ? '暖纸'
                  : '暗夜'
            }）`}
          >
            {ui.themePrefs.theme === 'paper' ? (
              <Sun size={12} />
            ) : ui.themePrefs.theme === 'warm' ? (
              <BookOpen size={12} />
            ) : (
              <Moon size={12} />
            )}
            <span>
              {ui.themePrefs.theme === 'paper'
                ? '素纸'
                : ui.themePrefs.theme === 'warm'
                  ? '暖纸'
                  : '暗夜'}
            </span>
          </button>
          {ui.fullscreenSupported && (
            <button
              type="button"
              className="zen-capsule-btn"
              onClick={ui.handleToggleBrowserFullscreen}
              title={ui.isBrowserFullscreen ? '退出浏览器全屏' : '切换浏览器真全屏'}
              aria-label={ui.isBrowserFullscreen ? '退出浏览器全屏' : '切换浏览器真全屏'}
            >
              {ui.isBrowserFullscreen ? <Minimize size={12} /> : <Maximize size={12} />}
              <span>{ui.isBrowserFullscreen ? '退全屏' : '全屏'}</span>
            </button>
          )}
          <button
            type="button"
            className="zen-capsule-btn is-exit"
            onClick={ui.exitZenMode}
            title="退出沉浸阅读模式 (Esc)"
            aria-label="退出沉浸阅读模式"
          >
            <Minimize2 size={12} />
            <span>退出沉浸</span>
          </button>
        </div>
      )}
      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
};

export default App;
