import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Maximize, Minimize, Minimize2, Moon, Sun } from 'lucide-react';
import {
  deletePaper,
  exportPaperArchive,
  generateAiNoteSummary,
  generatePaperDigest,
  generateSentenceGloss,
  getExchangeStatus,
  getHealth,
  getLlmStatus,
  getPaper,
  getPaperDigest,
  getPaperOutline,
  getPaperReferences,
  getPaperSymbols,
  getZoteroStatus,
  importZoteroLocal,
  listPapers,
  loadSamplePaper,
  patchSentence,
  revealBatch,
  translateWithApiStream,
  updateSentenceGloss,
  uploadPaper,
} from './api/client';
import {
  bulkDeleteInkStrokes,
  createHighlight,
  createInkStrokes,
  deleteAskHistoryItem,
  deleteHighlight,
  deleteInkStroke,
  listAskHistory,
  listHighlights,
  listInkStrokes,
  pageImage,
  patchHighlight,
  recognize,
  type AskHistoryItem,
  type GlobalSearchHit,
  type HighlightCreateInput,
  type HighlightItem,
  type HighlightPatchInput,
  type InkLayer,
  type InkStrokeBulkDeleteInput,
  type InkStrokeCreateInput,
  type InkStrokeItem,
  type Jump,
  type SaveCard,
  type ToolTarget,
} from './research/api';
import { createStrokeId } from './utils/inkGeometry';
import type {
  InkActiveTool,
  InkInputMode,
  InkLassoActionPayload,
  InkLassoActionType,
} from './components/InkPageOverlay';
import {
  loadInkToolbarPrefs,
  type InkWidthPreset,
} from './components/InkFloatingToolbar';
import { useVocabulary } from './research/useVocabulary';
import { LibraryEditor } from './research/LibraryTools';
import { NoteSync } from './utils/noteSync';
import { ReadingSync } from './utils/readingSync';
import { LibrarySidebar } from './components/LibrarySidebar';
import { NotesPanel } from './components/NotesPanel';
import { PinnedFiguresDock } from './components/PinnedFiguresDock';
import { QuickNotePopover, type QuickNoteSaveOptions } from './components/QuickNotePopover';
import { ReferencePreviewPopover } from './components/ReferencePreviewPopover';
import { SearchBarPopover } from './components/SearchBarPopover';
import { ToastStack } from './components/ToastStack';
import { TopBar } from './components/TopBar';
import type {
  ActiveView,
  AiNoteSummaryRequest,
  EquationRefItem,
  ApiSettings,
  BlockItem,
  HealthResponse,
  NoteCategory,
  NoteItem,
  OutlineItem,
  PageJumpRequest,
  PageSize,
  PaperDigestResponse,
  PaperReferencesResponse,
  PaperSummary,
  PaperSymbolItem,
  PinnedReferenceItem,
  QuickNoteDraft,
  ReadingMode,
  ReadingTheme,
  ReferenceHoverPayload,
  SentenceItem,
  ServerLlmStatus,
  StreamingTranslateState,
  ThemePrefs,
  ToastKind,
  ToastMessage,
  TranslateApiResponse,
  WordGlossToken,
  ZoteroStatusResponse,
} from './types/paper';
import { formatQuickNoteMarkdown, getNoteCategoryLabel } from './utils/noteCards';
import {
  MAX_SPOTLIGHT_RADIUS,
  MIN_SPOTLIGHT_RADIUS,
  loadApiSettings,
  loadBilingualPrefs,
  loadSelectedServerModel,
  loadSpotlightRadius,
  loadThemePrefs,
  loadUseServerApiForGloss,
  persistApiSettings,
  persistBilingualPrefs,
  persistSelectedServerModel,
  persistSpotlightRadius,
  persistThemePrefs,
  persistUseServerApiForGloss,
} from './utils/storage';

const ResearchTools = React.lazy(() => import('./research/ResearchTools'));
const PdfOverlayView = React.lazy(() =>
  import('./components/PdfOverlayView').then((m) => ({ default: m.PdfOverlayView })),
);
const BilingualView = React.lazy(() =>
  import('./components/BilingualView').then((m) => ({ default: m.BilingualView })),
);
const ReflowView = React.lazy(() =>
  import('./components/ReflowView').then((m) => ({ default: m.ReflowView })),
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

type NotesPanelTab = 'digest' | 'cards' | 'highlights' | 'edit' | 'preview';

type InkHistoryEntry =
  | { kind: 'add'; strokes: InkStrokeItem[] }
  | { kind: 'remove'; strokes: InkStrokeItem[] }
  | { kind: 'update'; before: InkStrokeItem[]; after: InkStrokeItem[] };

const MAX_INK_HISTORY = 60;

function replaceInkStrokesById(
  existing: InkStrokeItem[],
  replacements: InkStrokeItem[],
): InkStrokeItem[] {
  if (replacements.length === 0) {
    return existing;
  }
  const byId = new Map(replacements.map((s) => [s.id, s]));
  return existing.map((s) => byId.get(s.id) ?? s);
}

function toInkCreateInput(stroke: InkStrokeItem): InkStrokeCreateInput {
  return {
    id: stroke.id,
    page_num: stroke.page_num,
    layer: stroke.layer,
    tool: stroke.tool,
    color: stroke.color,
    width: stroke.width,
    opacity: stroke.opacity,
    points: stroke.points,
    bbox: stroke.bbox,
  };
}

function mergeInkStrokesOrdered(
  existing: InkStrokeItem[],
  toRestore: InkStrokeItem[],
): InkStrokeItem[] {
  const existingIds = new Set(existing.map((s) => s.id));
  const additions = toRestore.filter((s) => !existingIds.has(s.id));
  if (additions.length === 0) {
    return existing;
  }
  return [...existing, ...additions].sort((a, b) => a.created_at.localeCompare(b.created_at));
}

async function persistCreateInkStrokesChunked(
  paperId: string,
  items: InkStrokeCreateInput[],
): Promise<InkStrokeItem[]> {
  const created: InkStrokeItem[] = [];
  for (let i = 0; i < items.length; i += 100) {
    const chunk = items.slice(i, i + 100);
    const res = await createInkStrokes(paperId, chunk);
    created.push(...res);
  }
  return created;
}

async function persistDeleteInkStrokesByIds(paperId: string, strokeIds: string[]): Promise<void> {
  if (strokeIds.length === 0) {
    return;
  }
  if (strokeIds.length === 1 && strokeIds[0]) {
    await deleteInkStroke(paperId, strokeIds[0]);
    return;
  }
  for (let i = 0; i < strokeIds.length; i += 500) {
    await bulkDeleteInkStrokes(paperId, { stroke_ids: strokeIds.slice(i, i + 500) });
  }
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand below
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}

function isTypingElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable;
}

const SELECTED_PAPER_STORAGE_KEY = 'paperlens_selected_paper_id';
const PDF_SCRATCHED_WORDS_PREFIX = 'paperlens_pdf_scratched_words_v1_';

function loadLegacyLocalScratchedWordIds(paperId: string): string[] {
  try {
    const raw = window.localStorage.getItem(`${PDF_SCRATCHED_WORDS_PREFIX}${paperId}`);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    return [];
  }
}

function mirrorLocalScratchedWordIds(paperId: string, ids: string[]): void {
  try {
    const key = `${PDF_SCRATCHED_WORDS_PREFIX}${paperId}`;
    if (ids.length === 0) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(ids));
    }
  } catch {
    // Ignore storage failures
  }
}

function readInitialCandidatePaperId(): string | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const fromQuery = params.get('paper')?.trim();
    if (fromQuery) {
      return fromQuery;
    }
  } catch {
    // Ignore malformed query string
  }
  try {
    const fromSession = window.sessionStorage.getItem(SELECTED_PAPER_STORAGE_KEY)?.trim();
    if (fromSession) {
      return fromSession;
    }
  } catch {
    // Ignore restricted sessionStorage
  }
  return null;
}

function syncPaperSelectionToBrowser(paperId: string | null): void {
  try {
    if (paperId) {
      window.sessionStorage.setItem(SELECTED_PAPER_STORAGE_KEY, paperId);
    } else {
      window.sessionStorage.removeItem(SELECTED_PAPER_STORAGE_KEY);
    }
  } catch {
    // Ignore storage failures
  }
  try {
    const url = new URL(window.location.href);
    if (paperId) {
      url.searchParams.set('paper', paperId);
    } else {
      url.searchParams.delete('paper');
    }
    window.history.replaceState(null, '', url.toString());
  } catch {
    // Ignore history API failures
  }
}

export const App: React.FC = () => {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [llmStatus, setLlmStatus] = useState<ServerLlmStatus | null>(null);
  const [zoteroStatus, setZoteroStatus] = useState<ZoteroStatusResponse | null>(null);
  const [papers, setPapers] = useState<PaperSummary[]>([]);
  const [selectedPaperId, setSelectedPaperId] = useState<string | null>(null);
  const [activePaper, setActivePaper] = useState<PaperSummary | null>(null);
  const [blocks, setBlocks] = useState<BlockItem[]>([]);
  const [sentences, setSentences] = useState<SentenceItem[]>([]);
  const [pageSizes, setPageSizes] = useState<Record<string, PageSize>>({});

  // Notes state
  const [noteContent, setNoteContent] = useState('');
  const [noteUpdatedAt, setNoteUpdatedAt] = useState<string | null>(null);
  const [noteSaveState, setNoteSaveState] = useState<'saved' | 'saving' | 'dirty' | 'error'>('saved');

  // UI & reading interaction state
  const [themePrefs, setThemePrefs] = useState<ThemePrefs>(() => loadThemePrefs());
  const [cropMargins, setCropMargins] = useState<boolean>(() => loadBilingualPrefs().cropMargins);
  const [activeView, setActiveView] = useState<ActiveView>('reflow');
  const [mode, setMode] = useState<ReadingMode>('browse');
  const [spotlightRadius, setSpotlightRadius] = useState<number>(() => loadSpotlightRadius());
  const [resetNonce, setResetNonce] = useState(0);
  const [pdfScratchedWordCount, setPdfScratchedWordCount] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth > 1024 : true,
  );
  const [zenMode, setZenMode] = useState(false);
  const [zenChromeRevealed, setZenChromeRevealed] = useState(false);
  const [isBrowserFullscreen, setIsBrowserFullscreen] = useState<boolean>(
    () => typeof document !== 'undefined' && Boolean(document.fullscreenElement),
  );
  const fullscreenSupported =
    typeof document !== 'undefined' &&
    typeof document.documentElement?.requestFullscreen === 'function';
  const [notesOpen, setNotesOpen] = useState(false);
  const [expandedGlossSeqIds, setExpandedGlossSeqIds] = useState<Set<string>>(new Set());
  const [loadingGlossSeqIds, setLoadingGlossSeqIds] = useState<Set<string>>(new Set());

  // Modals & loading flags
  const [translationModalOpen, setTranslationModalOpen] = useState(false);
  const [glossaryModalOpen, setGlossaryModalOpen] = useState(false);
  const [apiSettingsModalOpen, setApiSettingsModalOpen] = useState(false);
  const [ipadModalOpen, setIpadModalOpen] = useState(false);
  const [zoteroGuideOpen, setZoteroGuideOpen] = useState(false);
  const [zoteroSyncModalOpen, setZoteroSyncModalOpen] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [isSampleLoading, setIsSampleLoading] = useState(false);
  const [isZoteroImporting, setIsZoteroImporting] = useState(false);
  const [isResettingReveals, setIsResettingReveals] = useState(false);

  // Quick Note Popover, AI Note Summary & Page Jump state
  const [tool, setTool] = useState<ToolTarget | null>(null);
  const [editingPaper, setEditingPaper] = useState<PaperSummary | null>(null);
  const pendingJump = useRef<{ paperId: string; target: PageJumpRequest } | null>(null);
  const pendingHighlightRef = useRef<{ paperId: string; id: string; pageNum: number; nonce: number } | null>(null);
  const [quickNoteDraft, setQuickNoteDraft] = useState<QuickNoteDraft | null>(null);
  const [isAiNoteSummarizing, setIsAiNoteSummarizing] = useState(false);
  const [isGeneratingPaperSummary, setIsGeneratingPaperSummary] = useState(false);
  const [isTranslatingBilingualPages, setIsTranslatingBilingualPages] = useState(false);
  const [jumpToPageRequest, setJumpToPageRequest] = useState<PageJumpRequest | null>(null);

  // Tier 1: Noise classification sets, SSE streaming translate, and Symbol Glossary drawer
  const [headerFooterSeqIds, setHeaderFooterSeqIds] = useState<Set<string>>(() => new Set());
  const [referenceSeqIds, setReferenceSeqIds] = useState<Set<string>>(() => new Set());
  const [streamingTranslate, setStreamingTranslate] = useState<StreamingTranslateState | null>(null);
  const streamAbortRef = useRef<{ controller: AbortController; pausedByUser: boolean } | null>(null);
  const [symbolsOpen, setSymbolsOpen] = useState(false);
  const [symbolItems, setSymbolItems] = useState<PaperSymbolItem[]>([]);
  const [symbolsLoading, setSymbolsLoading] = useState(false);
  const [symbolsError, setSymbolsError] = useState<string | null>(null);
  const loadedSymbolsPaperIdRef = useRef<string | null>(null);
  const symbolsRequestTokenRef = useRef(0);

  // Tier 2: 30-second structured paper digest & Obsidian archive export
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

  // Batch 1: Outline, bilingual search, cross-device reading state, references & pinned dock
  const [outlineItems, setOutlineItems] = useState<OutlineItem[]>([]);
  const [isOutlineLoading, setIsOutlineLoading] = useState(false);
  const [referencesReady, setReferencesReady] = useState(false);
  const [references, setReferences] = useState<PaperReferencesResponse | null>(null);
  const [currentPageNum, setCurrentPageNum] = useState(1);
  const [initialPageNumForView, setInitialPageNumForView] = useState(1);
  const [initialPdfScratchedWordIds, setInitialPdfScratchedWordIds] = useState<string[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [activeRefHover, setActiveRefHover] = useState<ReferenceHoverPayload | null>(null);
  const [pinnedItems, setPinnedItems] = useState<PinnedReferenceItem[]>([]);
  const [pinnedDockOpen, setPinnedDockOpen] = useState(false);

  // Upgrade 1: Persistent PDF highlights
  const [highlights, setHighlights] = useState<HighlightItem[]>([]);
  const [focusedHighlight, setFocusedHighlight] = useState<{ id: string; pageNum: number; nonce: number } | null>(null);

  // Scheme C: Persistent AI Q&A history & page-edge anchors
  const [askHistory, setAskHistory] = useState<AskHistoryItem[]>([]);

  // Scheme 2: Persistent freehand ink & per-page scratchpad state (shared across View C & View A)
  const [inkStrokes, setInkStrokes] = useState<InkStrokeItem[]>([]);
  const inkStrokesRef = useRef<InkStrokeItem[]>([]);
  inkStrokesRef.current = inkStrokes;
  const [inkUndoStack, setInkUndoStack] = useState<InkHistoryEntry[]>([]);
  const [inkRedoStack, setInkRedoStack] = useState<InkHistoryEntry[]>([]);
  const inkUndoStackRef = useRef<InkHistoryEntry[]>([]);
  inkUndoStackRef.current = inkUndoStack;
  const inkRedoStackRef = useRef<InkHistoryEntry[]>([]);
  inkRedoStackRef.current = inkRedoStack;
  const inkWritesRef = useRef(new Map<string, Promise<unknown>>());

  const [initialInkPrefs] = useState(loadInkToolbarPrefs);
  const [inkTool, setInkTool] = useState<InkActiveTool>(initialInkPrefs.tool);
  const [inkPenColor, setInkPenColor] = useState<string>(initialInkPrefs.penColor);
  const [inkHighlighterColor, setInkHighlighterColor] = useState<string>(
    initialInkPrefs.highlighterColor,
  );
  const [inkWidthPreset, setInkWidthPreset] = useState<InkWidthPreset>(initialInkPrefs.widthPreset);
  const [inkInputMode, setInkInputMode] = useState<InkInputMode>(initialInkPrefs.inputMode);
  const inkInputModeRef = useRef<InkInputMode>(inkInputMode);
  inkInputModeRef.current = inkInputMode;
  const lastWritingInputModeRef = useRef<'pen_only' | 'all_pointers'>(
    initialInkPrefs.inputMode === 'all_pointers' ? 'all_pointers' : 'pen_only',
  );
  const [penScrollHold, setPenScrollHold] = useState<boolean>(false);
  const hasScrolledDuringHoldRef = useRef<boolean>(false);
  const [inkStraightenHighlighter, setInkStraightenHighlighter] = useState<boolean>(
    initialInkPrefs.straightenHighlighter,
  );
  const [inkVisible, setInkVisible] = useState<boolean>(initialInkPrefs.inkVisible);
  const [inkToolbarCollapsed, setInkToolbarCollapsed] = useState<boolean>(
    initialInkPrefs.collapsed,
  );
  const [scratchpadOpen, setScratchpadOpen] = useState(false);
  const [showInkTouchFallbackHint, setShowInkTouchFallbackHint] = useState(false);

  // Runtime API settings & non-secret server LLM preferences
  const [apiSettings, setApiSettings] = useState<ApiSettings>(() => loadApiSettings());
  const [selectedServerModel, setSelectedServerModel] = useState<string>(() =>
    loadSelectedServerModel(),
  );
  const [useServerApiForGloss, setUseServerApiForGloss] = useState<boolean>(() =>
    loadUseServerApiForGloss(),
  );

  // Toasts & refs
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const appShellRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bgAutoImportStampRef = useRef<string | null>(null);
  const activeViewRef = useRef(activeView);
  activeViewRef.current = activeView;
  const sidebarOpenRef = useRef(sidebarOpen);
  sidebarOpenRef.current = sidebarOpen;
  const zenModeRef = useRef(zenMode);
  zenModeRef.current = zenMode;
  const zenChromeRevealedRef = useRef(zenChromeRevealed);
  zenChromeRevealedRef.current = zenChromeRevealed;
  const preZenSidebarOpenRef = useRef<boolean | null>(null);
  const preBilingualSidebarOpenRef = useRef<boolean | null>(null);
  const zenChromeHideTimerRef = useRef<number | null>(null);
  const lastPointerPosRef = useRef<{ x: number; y: number } | null>(null);
  const sentencesRef = useRef(sentences);
  sentencesRef.current = sentences;
  const loadingGlossSeqIdsRef = useRef(loadingGlossSeqIds);
  loadingGlossSeqIdsRef.current = loadingGlossSeqIds;
  const glossHealAttemptedKeysRef = useRef<Set<string>>(new Set());
  const activeNoteId = useRef<string | null>(null);
  const [noteConflict, setNoteConflict] = useState<NoteItem | undefined>();
  const hasBootedRef = useRef(false);
  const initialCandidatePaperIdRef = useRef<string | null>(readInitialCandidatePaperId());
  const paperLoadTokenRef = useRef(0);
  const currentPageNumRef = useRef(currentPageNum);
  currentPageNumRef.current = currentPageNum;
  const activeRefHoverRef = useRef(activeRefHover);
  activeRefHoverRef.current = activeRefHover;
  const refHideTimerRef = useRef<number | null>(null);
  const latestScratchedIdsByPaperRef = useRef<Map<string, string[]>>(new Map());
  const deletedPaperIdsRef = useRef<Set<string>>(new Set());
  const pinnedItemsRef = useRef(pinnedItems);
  pinnedItemsRef.current = pinnedItems;
  const pinnedIds = useMemo(() => new Set(pinnedItems.map((item) => item.id)), [pinnedItems]);

  const hasApiAvailable = useMemo(() => {
    if (llmStatus?.configured) {
      return true;
    }
    return Boolean(
      apiSettings.apiKey.trim() && apiSettings.baseUrl.trim() && apiSettings.model.trim(),
    );
  }, [llmStatus, apiSettings]);

  const notify = useCallback((kind: ToastKind, title: string, detail?: string): void => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { id, kind, title, detail }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, kind === 'error' ? 6500 : 4200);
  }, []);

  const noteSync = useMemo(() => new NoteSync((id, snapshot) => {
    if (activeNoteId.current !== id) return;
    setNoteContent(snapshot.content);
    setNoteUpdatedAt(snapshot.updatedAt);
    setNoteSaveState(snapshot.status);
    setNoteConflict(snapshot.conflict);
    if (snapshot.status === 'error') setNotesOpen(true);
  }, (id, reason) => {
    notify('error', activeNoteId.current === id ? '笔记未同步' : '其他论文的笔记未同步', reason);
  }), [notify]);
  useEffect(() => {
    const hide = () => { if (document.hidden) noteSync.flushAll(); };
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

  const reportVocabError = useCallback((message: string) => notify('warning', message), [notify]);
  const { mastered, record: recordWords, recordGloss, refresh: refreshMastered, flush: flushWords } = useVocabulary(reportVocabError);
  const readingSync = useMemo(() => new ReadingSync(
    () => notify('warning', '阅读进度暂未同步', '已在本机保留更改，连接恢复后将自动重试。'),
    (state) => setPapers((prev) => prev.map((p) => p.id === state.paper_id
      ? { ...p, last_page_num: state.last_page_num, last_read_at: state.updated_at } : p)),
  ), [notify]);
  const flushPendingReadingState = readingSync.flush;
  useEffect(() => {
    const unload = () => readingSync.flush(true);
    const visibility = () => { if (document.hidden) unload(); };
    const online = () => readingSync.flush();
    window.addEventListener('pagehide', unload);
    window.addEventListener('online', online);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('pagehide', unload);
      window.removeEventListener('online', online);
      document.removeEventListener('visibilitychange', visibility);
      if (refHideTimerRef.current !== null) window.clearTimeout(refHideTimerRef.current);
      readingSync.flush();
    };
  }, [readingSync]);

  const dismissToast = useCallback((id: string): void => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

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

  useEffect(() => {
    return () => {
      abortActiveStreamSilently();
    };
  }, [abortActiveStreamSilently]);

  const clearZenChromeHideTimer = useCallback((): void => {
    if (zenChromeHideTimerRef.current !== null) {
      window.clearTimeout(zenChromeHideTimerRef.current);
      zenChromeHideTimerRef.current = null;
    }
  }, []);

  const revealZenChrome = useCallback((): void => {
    clearZenChromeHideTimer();
    if (!zenModeRef.current) {
      return;
    }
    setZenChromeRevealed(true);
  }, [clearZenChromeHideTimer]);

  const scheduleHideZenChrome = useCallback((): void => {
    clearZenChromeHideTimer();
    if (!zenModeRef.current) {
      return;
    }
    zenChromeHideTimerRef.current = window.setTimeout(() => {
      zenChromeHideTimerRef.current = null;
      if (!zenModeRef.current) {
        return;
      }
      const focused = document.activeElement;
      if (focused instanceof Element && focused.closest('.top-bar, .bi-subbar, .pdf-subbar')) {
        return;
      }
      const pos = lastPointerPosRef.current;
      if (pos) {
        if (pos.y <= 12) {
          return;
        }
        const underPointer = document.elementFromPoint(pos.x, pos.y);
        if (underPointer?.closest('.zen-top-trigger, .top-bar, .bi-subbar, .pdf-subbar')) {
          return;
        }
      }
      setZenChromeRevealed(false);
    }, 220);
  }, [clearZenChromeHideTimer]);

  useEffect(() => {
    const handleFullscreenChange = (): void => {
      setIsBrowserFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);

  const exitBrowserFullscreen = useCallback((): void => {
    if (typeof document === 'undefined' || !document.fullscreenElement) {
      return;
    }
    try {
      const promise = document.exitFullscreen?.();
      if (promise && typeof promise.catch === 'function') {
        void promise.catch(() => {
          // Ignore exitFullscreen rejections when already exiting or restricted
        });
      }
    } catch {
      // Ignore unsupported or restricted Fullscreen API errors
    }
  }, []);

  const handleToggleBrowserFullscreen = useCallback((): void => {
    if (typeof document === 'undefined') {
      return;
    }
    if (document.fullscreenElement) {
      exitBrowserFullscreen();
      return;
    }
    try {
      const promise = document.documentElement.requestFullscreen?.();
      if (promise && typeof promise.catch === 'function') {
        void promise.catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : '浏览器拒绝切换全屏';
          notify('warning', '无法切换浏览器全屏', msg);
        });
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '当前浏览器不支持全屏 API';
      notify('warning', '无法切换浏览器全屏', msg);
    }
  }, [exitBrowserFullscreen, notify]);

  const enterZenMode = useCallback((): void => {
    if (!activePaper || zenModeRef.current) {
      return;
    }
    clearZenChromeHideTimer();
    preZenSidebarOpenRef.current = sidebarOpenRef.current;
    setSidebarOpen(false);
    setZenChromeRevealed(false);
    setZenMode(true);
  }, [activePaper, clearZenChromeHideTimer]);

  const exitZenMode = useCallback((): void => {
    if (!zenModeRef.current) {
      return;
    }
    clearZenChromeHideTimer();
    setZenChromeRevealed(false);
    setZenMode(false);
    exitBrowserFullscreen();
    const shouldRestoreSidebar = preZenSidebarOpenRef.current;
    preZenSidebarOpenRef.current = null;
    if (!shouldRestoreSidebar) {
      return;
    }
    if (activeViewRef.current === 'bilingual') {
      setSidebarOpen(true);
      return;
    }
    if (typeof window !== 'undefined' && window.innerWidth > 1024) {
      setSidebarOpen(true);
    }
  }, [clearZenChromeHideTimer, exitBrowserFullscreen]);

  const handleToggleZenMode = useCallback((): void => {
    if (zenModeRef.current) {
      exitZenMode();
    } else {
      enterZenMode();
    }
  }, [enterZenMode, exitZenMode]);

  const applyViewTransitionSidebar = useCallback((fromView: ActiveView, toView: ActiveView): void => {
    if (toView === 'bilingual') {
      if (fromView !== 'bilingual') {
        preBilingualSidebarOpenRef.current = zenModeRef.current
          ? (preZenSidebarOpenRef.current ?? sidebarOpenRef.current)
          : sidebarOpenRef.current;
      }
      if (zenModeRef.current) {
        preZenSidebarOpenRef.current = false;
      }
      setSidebarOpen(false);
      return;
    }
    if (fromView === 'bilingual') {
      const shouldRestore = preBilingualSidebarOpenRef.current;
      preBilingualSidebarOpenRef.current = null;
      if (shouldRestore && typeof window !== 'undefined' && window.innerWidth > 1024) {
        if (zenModeRef.current) {
          preZenSidebarOpenRef.current = true;
        } else {
          setSidebarOpen(true);
        }
      }
    }
  }, []);

  const handleToggleSidebar = useCallback((): void => {
    if (activeViewRef.current === 'bilingual') {
      preBilingualSidebarOpenRef.current = null;
    }
    if (zenModeRef.current) {
      preZenSidebarOpenRef.current = null;
    }
    setSidebarOpen((prev) => !prev);
  }, []);

  // Zen Mode: track top-edge hover across TopBar & view subbars + sync --zen-topbar-h
  useEffect(() => {
    if (!zenMode) {
      clearZenChromeHideTimer();
      lastPointerPosRef.current = null;
      if (appShellRef.current) {
        appShellRef.current.style.removeProperty('--zen-topbar-h');
      }
      return;
    }

    const handleMouseMove = (e: MouseEvent): void => {
      lastPointerPosRef.current = { x: e.clientX, y: e.clientY };
      if (e.clientY <= 12) {
        revealZenChrome();
        return;
      }
      if (!zenChromeRevealedRef.current) {
        return;
      }
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest('.zen-top-trigger, .top-bar, .bi-subbar, .pdf-subbar')) {
        clearZenChromeHideTimer();
      } else {
        scheduleHideZenChrome();
      }
    };

    const handleDocMouseLeave = (): void => {
      lastPointerPosRef.current = null;
      if (zenChromeRevealedRef.current) {
        scheduleHideZenChrome();
      }
    };

    const handleFocusOut = (): void => {
      if (zenChromeRevealedRef.current) {
        scheduleHideZenChrome();
      }
    };

    window.addEventListener('mousemove', handleMouseMove, { passive: true });
    document.addEventListener('mouseleave', handleDocMouseLeave);
    const shell = appShellRef.current;
    shell?.addEventListener('focusout', handleFocusOut);

    const topBarEl = shell?.querySelector<HTMLElement>('.top-bar') ?? null;
    const syncTopBarHeight = (): void => {
      if (!shell || !topBarEl) {
        return;
      }
      const h = Math.round(topBarEl.getBoundingClientRect().height);
      if (h > 0) {
        shell.style.setProperty('--zen-topbar-h', `${h}px`);
      }
    };
    syncTopBarHeight();
    const observer =
      topBarEl && typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(syncTopBarHeight)
        : null;
    if (observer && topBarEl) {
      observer.observe(topBarEl);
    }

    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseleave', handleDocMouseLeave);
      shell?.removeEventListener('focusout', handleFocusOut);
      observer?.disconnect();
      clearZenChromeHideTimer();
    };
  }, [zenMode, activeView, clearZenChromeHideTimer, revealZenChrome, scheduleHideZenChrome]);

  // Sync reading theme & dark-mode PDF inversion flags to <html> so portals/modals/scrollbars inherit them
  useEffect(() => {
    document.documentElement.dataset.theme = themePrefs.theme;
    document.documentElement.dataset.pdfInvert = String(themePrefs.darkPdfInvert);
  }, [themePrefs.theme, themePrefs.darkPdfInvert]);

  const handleChangeTheme = useCallback((theme: ReadingTheme): void => {
    setThemePrefs((prev) => {
      if (prev.theme === theme) {
        return prev;
      }
      const next: ThemePrefs = { ...prev, theme };
      persistThemePrefs(next);
      return next;
    });
  }, []);

  const handleToggleDarkPdfInvert = useCallback((): void => {
    setThemePrefs((prev) => {
      const next: ThemePrefs = { ...prev, darkPdfInvert: !prev.darkPdfInvert };
      persistThemePrefs(next);
      return next;
    });
  }, []);

  const handleCycleTheme = useCallback((): void => {
    setThemePrefs((prev) => {
      const order: ReadingTheme[] = ['paper', 'warm', 'dark'];
      const idx = order.indexOf(prev.theme);
      const nextTheme = order[(idx + 1) % order.length] ?? 'paper';
      const next: ThemePrefs = { ...prev, theme: nextTheme };
      persistThemePrefs(next);
      return next;
    });
  }, []);

  const handleToggleCropMargins = useCallback((): void => {
    setCropMargins((prev) => {
      const next = !prev;
      const curr = loadBilingualPrefs();
      persistBilingualPrefs({ ...curr, cropMargins: next });
      return next;
    });
  }, []);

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

  const handleSpotlightRadiusChange = useCallback((radius: number): void => {
    const clamped = Math.min(MAX_SPOTLIGHT_RADIUS, Math.max(MIN_SPOTLIGHT_RADIUS, Math.round(radius)));
    setSpotlightRadius(clamped);
    persistSpotlightRadius(clamped);
  }, []);

  const refreshZoteroStatus = useCallback(async (): Promise<void> => {
    try {
      const status = await getZoteroStatus();
      setZoteroStatus(status);
    } catch {
      // Optional Zotero status; do not disrupt app boot if unavailable
    }
  }, []);

  const fetchPaperDetail = useCallback(
    async (paperId: string, preserveGlossState = false): Promise<void> => {
      const loadToken = preserveGlossState ? paperLoadTokenRef.current : ++paperLoadTokenRef.current;
      if (!preserveGlossState) {
        setIsOutlineLoading(true);
      }
      try {
        if (preserveGlossState && activeNoteId.current !== paperId) return;
        const detail = await getPaper(paperId);
        if (loadToken !== paperLoadTokenRef.current) {
          return;
        }
        setActivePaper(detail.paper);
        setBlocks(detail.blocks);
        setSentences(detail.sentences);
        setPageSizes(detail.page_sizes ?? {});
        setHeaderFooterSeqIds(new Set(detail.header_footer_seq_ids ?? []));
        setReferenceSeqIds(new Set(detail.reference_seq_ids ?? []));
        activeNoteId.current = paperId;
        noteSync.open(detail.note);
        if (!preserveGlossState) {
          setExpandedGlossSeqIds(new Set());
          setLoadingGlossSeqIds(new Set());
          bgAutoImportStampRef.current = null;

          // Hydrate cross-device reading state from SQLite (with one-time legacy localStorage migration)
          const serverState = readingSync.restore(paperId, detail.reading_state ?? {
            paper_id: paperId, last_page_num: 1, last_active_view: 'pdf',
            pdf_scratched_word_ids: [], updated_at: null,
          }, loadLegacyLocalScratchedWordIds(paperId));
          const next = pendingJump.current?.paperId === paperId ? pendingJump.current.target : null;
          pendingJump.current = null;
          const nextHl = pendingHighlightRef.current?.paperId === paperId ? pendingHighlightRef.current : null;
          pendingHighlightRef.current = null;
          if (next) setJumpToPageRequest(next);
          const clampedPage = Math.max(
            1,
            Math.min(detail.paper.page_count || 1, next?.pageNum ?? nextHl?.pageNum ?? serverState.last_page_num),
          );
          setCurrentPageNum(clampedPage);
          setInitialPageNumForView(clampedPage);
          if (nextHl) {
            const targetView: ActiveView =
              activeViewRef.current === 'bilingual' || serverState.last_active_view === 'bilingual'
                ? 'bilingual'
                : 'pdf';
            applyViewTransitionSidebar(activeViewRef.current, targetView);
            setActiveView(targetView);
            setFocusedHighlight({ id: nextHl.id, pageNum: clampedPage, nonce: nextHl.nonce });
          } else {
            applyViewTransitionSidebar(activeViewRef.current, serverState.last_active_view);
            setActiveView(serverState.last_active_view);
          }
          const effectiveScratchedIds = serverState.pdf_scratched_word_ids;
          setPdfScratchedWordCount(effectiveScratchedIds.length);
          mirrorLocalScratchedWordIds(paperId, effectiveScratchedIds);
          latestScratchedIdsByPaperRef.current.set(paperId, effectiveScratchedIds);
          setInitialPdfScratchedWordIds(effectiveScratchedIds);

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

          setReferencesReady(false);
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
            })
            .finally(() => { if (loadToken === paperLoadTokenRef.current) setReferencesReady(true); });

          void listHighlights(paperId)
            .then((items) => {
              if (loadToken === paperLoadTokenRef.current) {
                setHighlights(items);
              }
            })
            .catch(() => {
              if (loadToken === paperLoadTokenRef.current) {
                setHighlights([]);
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
                setInkStrokes(items);
              }
            })
            .catch(() => {
              if (loadToken === paperLoadTokenRef.current) {
                setInkStrokes([]);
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
    [notify, readingSync, noteSync, applyViewTransitionSidebar],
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
      void getLlmStatus()
        .then((status) => {
          setLlmStatus(status);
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
        })
        .catch(() => {
          // Optional server LLM status; do not disrupt boot if unavailable
        });

      try {
        const res = await listPapers();
        setPapers(res.papers);
        const candidateId = initialCandidatePaperIdRef.current;
        if (candidateId && res.papers.some((p) => p.id === candidateId)) {
          setSelectedPaperId(candidateId);
        } else {
          if (candidateId) syncPaperSelectionToBrowser(null);
          const recent = res.papers.filter((p) => p.last_read_at)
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
  }, [notify, refreshZoteroStatus]);

  // Load selected paper detail when selectedPaperId changes
  useEffect(() => {
    abortActiveStreamSilently();
    flushPendingReadingState();
    noteSync.flushAll();
    setQuickNoteDraft(null);
    setJumpToPageRequest(null);
    setActiveRefHover(null);
    setSearchOpen(false);
    setPinnedItems([]);
    setPinnedDockOpen(false);
    setHighlights([]);
    setFocusedHighlight(null);
    setAskHistory([]);
    setInkStrokes([]);
    setInkUndoStack([]);
    setInkRedoStack([]);
    setScratchpadOpen(false);
    setShowInkTouchFallbackHint(false);
    setOutlineItems([]);
    setReferences(null);
    setHeaderFooterSeqIds(new Set());
    setReferenceSeqIds(new Set());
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
    if (!selectedPaperId) {
      setSymbolsOpen(false);
      paperLoadTokenRef.current += 1;
      setActivePaper(null);
      setBlocks([]);
      setSentences([]);
      setPageSizes({});
      activeNoteId.current = null;
      setNoteConflict(undefined);
      setNoteContent('');
      setNoteSaveState('saved');
      setNoteUpdatedAt(null);
      setCurrentPageNum(1);
      setInitialPageNumForView(1);
      setInitialPdfScratchedWordIds([]);
      setIsOutlineLoading(false);
      exitZenMode();
      applyViewTransitionSidebar(activeViewRef.current, 'reflow');
      setActiveView('reflow');
      if (hasBootedRef.current) {
        syncPaperSelectionToBrowser(null);
      }
      return;
    }
    syncPaperSelectionToBrowser(selectedPaperId);
    void fetchPaperDetail(selectedPaperId, false);
  }, [
    selectedPaperId,
    fetchPaperDetail,
    flushPendingReadingState,
    noteSync,
    exitZenMode,
    applyViewTransitionSidebar,
    abortActiveStreamSilently,
  ]);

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

  // The same S001 can occur in every paper. Serialize mutations within a
  // paper, never carrying a response or a counter into the next document.
  const sentenceWrites = useRef(new Map<string, Promise<unknown>>());
  const enqueueSentenceWrite = useCallback(<T,>(paperId: string, run: () => Promise<T>): Promise<T> => {
    const queue = sentenceWrites.current;
    const prior = queue.get(paperId);
    const task = prior ? prior.then(run, run) : run();
    queue.set(paperId, task);
    const release = () => { if (queue.get(paperId) === task) queue.delete(paperId); };
    void task.then(release, release);
    return task;
  }, []);

  // Recompute from the committed document instead of calling nested state
  // setters inside a sentence updater (which React may replay).
  useEffect(() => {
    const id = activePaper?.id;
    if (!id || !sentences.length || sentences[0]?.paper_id !== id) return;
    let revealed = 0, translated = 0;
    for (const s of sentences) {
      if (s.is_revealed) revealed++;
      if (s.translated_text?.trim()) translated++;
    }
    if (activePaper.revealed_sentences === revealed && activePaper.translated_sentences === translated) return;
    const sync = (p: PaperSummary) => p.id === id
      ? { ...p, revealed_sentences: revealed, translated_sentences: translated }
      : p;
    setActivePaper(prev => prev && sync(prev));
    setPapers(prev => prev.map(sync));
  }, [activePaper, sentences]);

  const handleResetReveals = useCallback(async (): Promise<void> => {
    if (!activePaper) {
      return;
    }
    const paperId = activePaper.id;
    const previouslyRevealed = new Set(sentencesRef.current
      .filter((s) => s.paper_id === paperId && s.is_revealed)
      .map((s) => s.seq_id));
    // Include unacknowledged writes from just before the reset.
    const revealedIds = sentenceWrites.current.has(paperId)
      ? sentencesRef.current.filter(s => s.paper_id === paperId && (s.is_revealed || s.translated_text)).map(s => s.seq_id)
      : [...previouslyRevealed];

    // Also bump resetNonce so View A mounted-PDF scratch canvas redraws cleanly
    latestScratchedIdsByPaperRef.current.set(activePaper.id, []);
    setInitialPdfScratchedWordIds([]);
    mirrorLocalScratchedWordIds(activePaper.id, []);
    readingSync.queue(activePaper.id, { pdf_scratched_word_ids: [] }, 0);
    setResetNonce((prev) => prev + 1);

    if (revealedIds.length === 0) {
      if (pdfScratchedWordCount > 0) {
        notify('success', '已重置原版 PDF 逐词刮开状态');
      } else if (activePaper.translated_pdf_url) {
        notify('success', '已重置成品中文 PDF 刮开图层');
      } else {
        notify('info', '当前全部内容已为英文覆盖状态');
      }
      return;
    }

    setIsResettingReveals(true);
    setSentences(prev => prev.map(s => s.paper_id === paperId ? { ...s, is_revealed: false } : s));

    try {
      await enqueueSentenceWrite(paperId, () => revealBatch(paperId, revealedIds, false));
      notify('success', '已全部盖回英文原文');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '复位失败';
      notify('error', '复位刮开状态失败', msg);
      setSentences(prev => prev.map(s => s.paper_id === paperId && previouslyRevealed.has(s.seq_id)
        ? { ...s, is_revealed: true } : s));
    } finally {
      setIsResettingReveals(false);
    }
  }, [activePaper, enqueueSentenceWrite, notify, pdfScratchedWordCount, readingSync]);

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

  // Global keyboard shortcuts: Ctrl/Cmd+F search, F Zen, N notes, [ / ] page nav, C crop margins, R reset reveals, Escape
  useEffect(() => {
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
      quickNoteDraft !== null;

    const handleKeyDown = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        if (!tool) {
          e.preventDefault();
          setQuickNoteDraft(null);
          setActiveRefHover(null);
          setSearchOpen(false);
          setTool({ panel: 'search' });
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        if (activePaper && !anyModalOpen) {
          e.preventDefault();
          setSearchOpen(true);
        }
        return;
      }

      if (e.key === 'Escape') {
        if (activeRefHover) {
          setActiveRefHover(null);
          return;
        }
        if (searchOpen) {
          setSearchOpen(false);
          return;
        }
        if (quickNoteDraft) {
          setQuickNoteDraft(null);
          return;
        }
        if (translationModalOpen) {
          setTranslationModalOpen(false);
          return;
        }
        if (glossaryModalOpen) {
          setGlossaryModalOpen(false);
          return;
        }
        if (apiSettingsModalOpen) {
          setApiSettingsModalOpen(false);
          return;
        }
        if (ipadModalOpen) {
          setIpadModalOpen(false);
          return;
        }
        if (zoteroGuideOpen) {
          setZoteroGuideOpen(false);
          return;
        }
        if (zoteroSyncModalOpen) {
          setZoteroSyncModalOpen(false);
          return;
        }
        if (tool !== null || editingPaper !== null) {
          return;
        }
        if (symbolsOpen) {
          setSymbolsOpen(false);
          return;
        }
        if (activeView !== 'bilingual' && mode !== 'browse') {
          setMode('browse');
          return;
        }
        if (zenMode && !e.defaultPrevented && !isTypingElement(e.target)) {
          exitZenMode();
        }
        return;
      }

      if (
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        isTypingElement(e.target) ||
        anyModalOpen ||
        searchOpen
      ) {
        return;
      }

      const lowerKey = e.key.toLowerCase();

      if (lowerKey === 'g' && !e.repeat && activePaper) {
        e.preventDefault();
        setSymbolsOpen((prev) => !prev);
        return;
      }

      if (lowerKey === 'f' && !e.repeat && activePaper) {
        e.preventDefault();
        handleToggleZenMode();
        return;
      }

      if (lowerKey === 'n' && !e.repeat) {
        e.preventDefault();
        setNotesOpen((prev) => !prev);
        return;
      }

      if (e.key === '[' && activePaper && currentPageNum > 1) {
        e.preventDefault();
        handleJumpToPage(currentPageNum - 1);
        return;
      }

      if (e.key === ']' && activePaper && currentPageNum < activePaper.page_count) {
        e.preventDefault();
        handleJumpToPage(currentPageNum + 1);
        return;
      }

      if (
        lowerKey === 'c' &&
        !e.repeat &&
        activePaper &&
        (activeView === 'pdf' || activeView === 'bilingual')
      ) {
        e.preventDefault();
        handleToggleCropMargins();
        return;
      }

      if (lowerKey === 'r' && !e.repeat && activeView !== 'bilingual') {
        e.preventDefault();
        void handleResetReveals();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    activePaper,
    activeView,
    activeRefHover,
    currentPageNum,
    searchOpen,
    mode,
    zenMode,
    translationModalOpen,
    glossaryModalOpen,
    apiSettingsModalOpen,
    ipadModalOpen,
    zoteroGuideOpen,
    zoteroSyncModalOpen,
    quickNoteDraft,
    tool,
    editingPaper,
    symbolsOpen,
    handleJumpToPage,
    handleToggleCropMargins,
    handleResetReveals,
    exitZenMode,
    handleToggleZenMode,
  ]);

  const handleUploadFile = async (file: File): Promise<void> => {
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
  };

  const handleLoadSample = async (): Promise<void> => {
    setIsSampleLoading(true);
    try {
      const res = await loadSamplePaper();
      await refreshPaperList(false);
      setSelectedPaperId(res.paper.id);
      notify(
        'success',
        '已加载示例论文',
        res.paper.translated_sentences > 0
          ? '中文译文已就绪，可在视图 A（原版 PDF）与视图 B（逐句重排）自由体验全部三种模式！'
          : '点击顶部「翻译 → 一键示例译文」即可立即体验全部三种模式！',
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '加载示例论文失败';
      notify('error', '加载示例论文失败', msg);
    } finally {
      setIsSampleLoading(false);
    }
  };

  const handleImportZotero = async (): Promise<void> => {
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
  };

  // Dismiss click-locked ReferencePreviewPopover when clicking outside it
  useEffect(() => {
    if (!activeRefHover?.pinnedByClick) {
      return;
    }
    const handleOutsidePointerDown = (e: PointerEvent): void => {
      const target = e.target;
      if (!(target instanceof Element)) {
        return;
      }
      if (
        target.closest('.ref-preview-popover') ||
        target.closest('.ref-lightbox-backdrop') ||
        target.closest('.inline-ref-token, .pl-pdf-link')
      ) {
        return;
      }
      setActiveRefHover(null);
    };
    document.addEventListener('pointerdown', handleOutsidePointerDown);
    return () => document.removeEventListener('pointerdown', handleOutsidePointerDown);
  }, [activeRefHover?.pinnedByClick]);

  const handleDeletePaper = async (paperId: string): Promise<void> => {
    try {
      if (selectedPaperId === paperId || streamingTranslate?.paperId === paperId) {
        abortActiveStreamSilently();
      }
      await deletePaper(paperId);
      deletedPaperIdsRef.current.add(paperId);
      readingSync.forget(paperId);
      noteSync.forget(paperId);
      mirrorLocalScratchedWordIds(paperId, []);
      latestScratchedIdsByPaperRef.current.delete(paperId);
      setPapers((prev) => prev.filter((p) => p.id !== paperId));
      if (selectedPaperId === paperId) {
        setSelectedPaperId(null);
      }
      window.setTimeout(() => {
        mirrorLocalScratchedWordIds(paperId, []);
      }, 0);
      if (health && (health.local_zotero_available ?? !health.server_mode)) {
        void refreshZoteroStatus();
      }
      void getLlmStatus()
        .then((status) => {
          setLlmStatus(status);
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
        })
        .catch(() => {
          // Optional server LLM status; do not disrupt boot if unavailable
        });
      notify('info', '已从论文库移除该论文');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '删除失败';
      notify('error', '删除论文失败', msg);
    }
  };

  const handleRevealBatchLocalAndSync = useCallback(
    (seqIds: string[], isRevealed: boolean): void => {
      if (!activePaper || seqIds.length === 0) {
        return;
      }
      const paperId = activePaper.id;
      const targetSet = new Set(seqIds);
      const mark = (next: boolean) => setSentences(prev => {
        if (prev[0]?.paper_id !== paperId) return prev;
        return prev.map(s => s.paper_id === paperId && targetSet.has(s.seq_id) && s.translated_text
          ? { ...s, is_revealed: next } : s);
      });
      mark(isRevealed);
      void enqueueSentenceWrite(paperId, () => revealBatch(paperId, seqIds, isRevealed)).catch((err: unknown) => {
        if (!sentenceWrites.current.has(paperId)) mark(!isRevealed);
        const msg = err instanceof Error ? err.message : '保存刮开进度失败';
        notify('error', '持久化刮开状态失败', msg);
      });
    },
    [activePaper, enqueueSentenceWrite, notify],
  );

  const handleToggleSingleReveal = useCallback(
    async (seqId: string, nextRevealed: boolean): Promise<void> => {
      if (!activePaper) {
        return;
      }
      const paperId = activePaper.id;
      const mark = (next: boolean) => setSentences(prev => prev.map(s =>
        s.paper_id === paperId && s.seq_id === seqId ? { ...s, is_revealed: next } : s));
      mark(nextRevealed);
      try {
        await enqueueSentenceWrite(paperId, () => patchSentence(paperId, seqId, { is_revealed: nextRevealed }));
      } catch (err: unknown) {
        if (!sentenceWrites.current.has(paperId)) mark(!nextRevealed);
        const msg = err instanceof Error ? err.message : '切换失败';
        notify('error', `无法切换 ${seqId} 显隐状态`, msg);
      }
    },
    [activePaper, enqueueSentenceWrite, notify],
  );

  const handleEditTranslation = useCallback(
    async (seqId: string, translatedText: string): Promise<void> => {
      if (!activePaper) {
        return;
      }
      try {
        const paperId = activePaper.id;
        const { sentence } = await enqueueSentenceWrite(paperId, () => patchSentence(paperId, seqId, {
          translated_text: translatedText,
        }));
        setSentences(prev => prev.map(s => s.paper_id === paperId && s.seq_id === seqId ? {
          ...s,
          translated_text: sentence.translated_text,
          translation_source: sentence.translation_source,
          alignment_confidence: sentence.alignment_confidence,
          low_confidence: sentence.low_confidence,
        } : s));
        notify('success', `已保存 ${seqId} 人工修订译文`);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : '保存译文失败';
        notify('error', `保存 ${seqId} 译文失败`, msg);
        throw err;
      }
    },
    [activePaper, enqueueSentenceWrite, notify],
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

        const source = sentencesRef.current.find(s => s.paper_id === paperId && s.seq_id === seqId);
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
    [activePaper, apiSettings, llmStatus, selectedServerModel, useServerApiForGloss, notify, recordGloss],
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
    [activePaper, fetchGlossForSeq, recordGloss],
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
          prev.map((s) => (s.paper_id === activePaper.id && s.seq_id === seqId ? { ...s, word_glosses: res.tokens } : s)),
        );
        notify('success', `已修订 ${seqId} 单词释义`);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : '保存词义失败';
        notify('error', '保存单词修订失败', msg);
        throw err;
      }
    },
    [activePaper, notify],
  );

  const handleSaveNoteNow = useCallback(async (): Promise<void> => {
    if (activePaper) await noteSync.flush(activePaper.id);
  }, [activePaper, noteSync]);

  const handleNoteContentChange = useCallback((next: string): void => {
    if (activePaper) noteSync.edit(activePaper.id, next);
  }, [activePaper, noteSync]);

  const buildAiNoteAuthPayload = useCallback((): Pick<
    AiNoteSummaryRequest,
    'use_server_default' | 'base_url' | 'api_key' | 'model'
  > | null => {
    if (llmStatus?.configured) {
      return {
        use_server_default: true,
        model: selectedServerModel || llmStatus.default_model || undefined,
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
  }, [llmStatus, selectedServerModel, apiSettings]);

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
        setQuickNoteDraft(prev => prev === quickNoteDraft ? null : prev);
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
            `双语对照与句句精读已实时同步${skipDetail}`,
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
    [activePaper, apiSettings, llmStatus, notify, selectedServerModel],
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
    ],
  );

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
    [],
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
    [activePaper?.page_count],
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

  const handleCurrentPageChange = useCallback((pageNum: number): void => {
    const paperId = activePaper?.id;
    if (!paperId || !Number.isFinite(pageNum) || pageNum < 1) {
      return;
    }
    const clamped = Math.max(1, Math.min(activePaper.page_count || pageNum, Math.round(pageNum)));
    setCurrentPageNum((prev) => (prev === clamped ? prev : clamped));
    currentPageNumRef.current = clamped;
    readingSync.queue(paperId, { last_page_num: clamped, last_active_view: activeView });
  }, [activePaper, activeView, readingSync]);

  const handlePdfScratchedWordIdsChange = useCallback(
    (ids: string[], paperId?: string): void => {
      const id = paperId ?? activePaper?.id;
      if (!id || deletedPaperIdsRef.current.has(id)) return;
      const previous = latestScratchedIdsByPaperRef.current.get(id) ?? [];
      latestScratchedIdsByPaperRef.current.set(id, ids);
      // In a scratch session the word set is append-only. Reset is a separate,
      // explicit operation so an idle device never erases another device's IDs.
      if (ids.length <= previous.length) return;
      const added = ids.slice(previous.length);
      readingSync.queue(id, { add_pdf_scratched_word_ids: added });
    }, [activePaper?.id, readingSync]);

  const handleViewChange = useCallback((nextView: ActiveView): void => {
    if (nextView === activeView) return;
    setActiveRefHover(null);
    setJumpToPageRequest(null);
    setInitialPageNumForView(currentPageNumRef.current);
    if (activePaper) {
      const latestIds = latestScratchedIdsByPaperRef.current.get(activePaper.id);
      if (latestIds) setInitialPdfScratchedWordIds(latestIds);
      readingSync.queue(activePaper.id, {
        last_active_view: nextView, last_page_num: currentPageNumRef.current,
      }, 0);
    }
    applyViewTransitionSidebar(activeView, nextView);
    setActiveView(nextView);
  }, [activePaper, activeView, readingSync, applyViewTransitionSidebar]);

  const handleHoverReference = useCallback((payload: ReferenceHoverPayload): void => {
    if (refHideTimerRef.current !== null) {
      window.clearTimeout(refHideTimerRef.current);
      refHideTimerRef.current = null;
    }
    if (activeRefHoverRef.current?.pinnedByClick) {
      return;
    }
    setActiveRefHover(payload);
  }, []);

  const handleLeaveReference = useCallback((): void => {
    if (activeRefHoverRef.current?.pinnedByClick) {
      return;
    }
    if (refHideTimerRef.current !== null) {
      window.clearTimeout(refHideTimerRef.current);
    }
    refHideTimerRef.current = window.setTimeout(() => {
      refHideTimerRef.current = null;
      if (!activeRefHoverRef.current?.pinnedByClick) {
        setActiveRefHover(null);
      }
    }, 220);
  }, []);

  const handleClickReference = useCallback((payload: ReferenceHoverPayload): void => {
    if (refHideTimerRef.current !== null) {
      window.clearTimeout(refHideTimerRef.current);
      refHideTimerRef.current = null;
    }
    setActiveRefHover({ ...payload, pinnedByClick: true });
  }, []);

  const referenceEvents = useMemo(() => ({
    hover: handleHoverReference, leave: handleLeaveReference, click: handleClickReference,
  }), [handleHoverReference, handleLeaveReference, handleClickReference]);

  const handleMouseEnterRefPopover = useCallback((): void => {
    if (refHideTimerRef.current !== null) {
      window.clearTimeout(refHideTimerRef.current);
      refHideTimerRef.current = null;
    }
  }, []);

  const handleMouseLeaveRefPopover = useCallback((): void => {
    if (activeRefHoverRef.current?.pinnedByClick) {
      return;
    }
    if (refHideTimerRef.current !== null) {
      window.clearTimeout(refHideTimerRef.current);
    }
    refHideTimerRef.current = window.setTimeout(() => {
      refHideTimerRef.current = null;
      if (!activeRefHoverRef.current?.pinnedByClick) {
        setActiveRefHover(null);
      }
    }, 220);
  }, []);

  const handleTogglePinReference = useCallback((item: PinnedReferenceItem): void => {
    setActiveRefHover(null);
    const exists = pinnedItemsRef.current.some((entry) => entry.id === item.id);
    if (exists) {
      setPinnedItems((prev) => prev.filter((entry) => entry.id !== item.id));
      return;
    }
    setPinnedItems((prev) =>
      prev.some((entry) => entry.id === item.id) ? prev : [...prev, item],
    );
    setPinnedDockOpen(true);
  }, []);

  const handleRemovePinnedItem = useCallback((id: string): void => {
    setPinnedItems((prev) => prev.filter((entry) => entry.id !== id));
  }, []);

  const handleClearPinnedItems = useCallback((): void => {
    setPinnedItems([]);
    setPinnedDockOpen(false);
  }, []);

  const handleCreateHighlight = useCallback(
    async (input: HighlightCreateInput): Promise<HighlightItem | null> => {
      if (!activePaper) {
        return null;
      }
      const paperId = activePaper.id;
      try {
        const created = await createHighlight(paperId, input);
        if (activeNoteId.current === paperId) {
          setHighlights((prev) => [...prev, created]);
        }
        return created;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : '保存荧光高亮失败';
        notify('error', '保存荧光高亮失败', msg);
        return null;
      }
    },
    [activePaper, notify],
  );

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
      if (activeView === 'reflow') {
        setInitialPageNumForView(pageNum);
        if (activePaper) {
          const latestIds = latestScratchedIdsByPaperRef.current.get(activePaper.id);
          if (latestIds) setInitialPdfScratchedWordIds(latestIds);
          readingSync.queue(
            activePaper.id,
            { last_active_view: 'pdf', last_page_num: pageNum },
            0,
          );
        }
        applyViewTransitionSidebar(activeView, 'pdf');
        setActiveView('pdf');
      }
      setCurrentPageNum(pageNum);
      currentPageNumRef.current = pageNum;
      setJumpToPageRequest({ pageNum, nonce });
    },
    [activePaper, activeView, readingSync, applyViewTransitionSidebar],
  );

  const enqueueInkWrite = useCallback(
    <T,>(paperId: string, run: () => Promise<T>): Promise<T> => {
      const queue = inkWritesRef.current;
      const prior = queue.get(paperId);
      const task = prior ? prior.then(run, run) : run();
      queue.set(paperId, task);
      const release = (): void => {
        if (queue.get(paperId) === task) {
          queue.delete(paperId);
        }
      };
      void task.then(release, release);
      return task;
    },
    [],
  );

  const handleInkToolChange = useCallback((nextTool: InkActiveTool): void => {
    setInkTool(nextTool);
    if (nextTool !== 'off') {
      setInkVisible(true);
      if (inkInputModeRef.current === 'scroll_only') {
        setInkInputMode(lastWritingInputModeRef.current);
      }
    }
  }, []);

  const handleInkInputModeChange = useCallback((nextMode: InkInputMode): void => {
    setInkInputMode(nextMode);
    if (nextMode !== 'scroll_only') {
      lastWritingInputModeRef.current = nextMode;
    }
    if (nextMode !== 'pen_only') {
      setPenScrollHold(false);
    }
    if (nextMode === 'all_pointers') {
      setShowInkTouchFallbackHint(false);
    }
  }, []);

  const handleTogglePenScrollLock = useCallback((): void => {
    if (inkInputModeRef.current === 'scroll_only') {
      handleInkInputModeChange('pen_only');
    } else {
      handleInkInputModeChange('scroll_only');
    }
  }, [handleInkInputModeChange]);

  const handlePenScrollGesture = useCallback((): void => {
    hasScrolledDuringHoldRef.current = true;
  }, []);

  useEffect(() => {
    if (inkInputMode !== 'pen_only' || (inkTool === 'off' && !scratchpadOpen)) {
      setPenScrollHold(false);
    }
  }, [inkInputMode, inkTool, scratchpadOpen, activePaper?.id, activeView]);

  const handleToggleInkVisible = useCallback((): void => {
    setInkVisible((prev) => !prev);
  }, []);

  const handleToggleScratchpad = useCallback((): void => {
    setScratchpadOpen((prev) => !prev);
  }, []);

  const handleCreateInkStroke = useCallback(
    (input: InkStrokeCreateInput): void => {
      const paperId = activePaper?.id;
      if (!paperId) {
        return;
      }
      const strokeId = input.id ?? createStrokeId();
      const normalizedInput: InkStrokeCreateInput = { ...input, id: strokeId };
      const optimistic: InkStrokeItem = {
        id: strokeId,
        paper_id: paperId,
        page_num: normalizedInput.page_num,
        layer: normalizedInput.layer,
        tool: normalizedInput.tool,
        color: normalizedInput.color,
        width: normalizedInput.width,
        opacity: normalizedInput.opacity,
        points: normalizedInput.points,
        bbox: normalizedInput.bbox,
        created_at: new Date().toISOString(),
      };
      const historyEntry: InkHistoryEntry = { kind: 'add', strokes: [optimistic] };

      setInkStrokes((prev) => [...prev.filter((s) => s.id !== strokeId), optimistic]);
      setInkUndoStack((prev) => [...prev.slice(-(MAX_INK_HISTORY - 1)), historyEntry]);
      setInkRedoStack([]);

      void enqueueInkWrite(paperId, () => createInkStrokes(paperId, [normalizedInput]))
        .then((saved) => {
          const persisted = saved[0];
          if (!persisted || activeNoteId.current !== paperId) {
            return;
          }
          setInkStrokes((prev) =>
            prev.map((item) => (item.id === persisted.id ? persisted : item)),
          );
        })
        .catch((err: unknown) => {
          if (activeNoteId.current === paperId) {
            setInkStrokes((prev) => prev.filter((item) => item.id !== strokeId));
            setInkUndoStack((prev) =>
              prev[prev.length - 1] === historyEntry ? prev.slice(0, -1) : prev,
            );
          }
          const msg = err instanceof Error ? err.message : '保存手写笔迹失败';
          notify('error', '保存手写笔迹失败', msg);
        });
    },
    [activePaper?.id, enqueueInkWrite, notify],
  );

  const handleDeleteInkStroke = useCallback(
    (strokeId: string): void => {
      const paperId = activePaper?.id;
      if (!paperId) {
        return;
      }
      const existing = inkStrokesRef.current.find((s) => s.id === strokeId);
      if (!existing) {
        return;
      }
      const historyEntry: InkHistoryEntry = { kind: 'remove', strokes: [existing] };

      setInkStrokes((prev) => prev.filter((s) => s.id !== strokeId));
      setInkUndoStack((prev) => [...prev.slice(-(MAX_INK_HISTORY - 1)), historyEntry]);
      setInkRedoStack([]);

      void enqueueInkWrite(paperId, () => deleteInkStroke(paperId, strokeId)).catch(
        (err: unknown) => {
          if (activeNoteId.current === paperId) {
            setInkStrokes((prev) => mergeInkStrokesOrdered(prev, [existing]));
            setInkUndoStack((prev) =>
              prev[prev.length - 1] === historyEntry ? prev.slice(0, -1) : prev,
            );
          }
          const msg = err instanceof Error ? err.message : '擦除手写笔迹失败';
          notify('error', '擦除手写笔迹失败', msg);
        },
      );
    },
    [activePaper?.id, enqueueInkWrite, notify],
  );

  const handleBulkDeleteInkStrokes = useCallback(
    (input: InkStrokeBulkDeleteInput): void => {
      const paperId = activePaper?.id;
      if (!paperId) {
        return;
      }
      const idSet = input.stroke_ids ? new Set(input.stroke_ids) : null;
      const removed = inkStrokesRef.current.filter((s) => {
        if (idSet && !idSet.has(s.id)) {
          return false;
        }
        if (input.page_num !== undefined && s.page_num !== input.page_num) {
          return false;
        }
        if (input.layer !== undefined && s.layer !== input.layer) {
          return false;
        }
        return true;
      });
      if (removed.length === 0) {
        return;
      }
      const removedIds = new Set(removed.map((s) => s.id));
      const historyEntry: InkHistoryEntry = { kind: 'remove', strokes: removed };

      setInkStrokes((prev) => prev.filter((s) => !removedIds.has(s.id)));
      setInkUndoStack((prev) => [...prev.slice(-(MAX_INK_HISTORY - 1)), historyEntry]);
      setInkRedoStack([]);

      void enqueueInkWrite(paperId, () => bulkDeleteInkStrokes(paperId, input))
        .then(() => {
          if (activeNoteId.current !== paperId) {
            return;
          }
          if (input.clear_all) {
            const targetDesc =
              input.layer === 'pdf'
                ? '整篇 PDF 手写笔迹'
                : input.layer === 'scratchpad'
                  ? '整篇全部草稿纸'
                  : '整篇全部手写笔迹与草稿纸';
            notify('info', `已清空${targetDesc}（可点击撤销恢复）`);
            return;
          }
          const label = input.layer === 'scratchpad' ? '草稿' : '手写笔迹';
          const pageLabel = input.page_num ? `第 ${input.page_num} 页` : '选中';
          notify('info', `已清空${pageLabel}${label}（可点击撤销恢复）`);
        })
        .catch((err: unknown) => {
          if (activeNoteId.current === paperId) {
            setInkStrokes((prev) => mergeInkStrokesOrdered(prev, removed));
            setInkUndoStack((prev) =>
              prev[prev.length - 1] === historyEntry ? prev.slice(0, -1) : prev,
            );
          }
          const msg = err instanceof Error ? err.message : '清空手写笔迹失败';
          notify('error', '清空手写笔迹失败', msg);
        });
    },
    [activePaper?.id, enqueueInkWrite, notify],
  );

  const handleClearInkPage = useCallback(
    (pageNum: number, layer: InkLayer): void => {
      handleBulkDeleteInkStrokes({ page_num: pageNum, layer });
    },
    [handleBulkDeleteInkStrokes],
  );

  const handleClearAllInk = useCallback(
    (layer?: InkLayer): void => {
      handleBulkDeleteInkStrokes(layer ? { clear_all: true, layer } : { clear_all: true });
    },
    [handleBulkDeleteInkStrokes],
  );

  const handleUpdateInkStrokes = useCallback(
    (nextStrokes: InkStrokeItem[], prevStrokes: InkStrokeItem[]): void => {
      const paperId = activePaper?.id;
      if (!paperId || nextStrokes.length === 0) {
        return;
      }
      const historyEntry: InkHistoryEntry = {
        kind: 'update',
        before: prevStrokes,
        after: nextStrokes,
      };

      setInkStrokes((prev) => replaceInkStrokesById(prev, nextStrokes));
      setInkUndoStack((prev) => [...prev.slice(-(MAX_INK_HISTORY - 1)), historyEntry]);
      setInkRedoStack([]);

      void enqueueInkWrite(paperId, () =>
        persistCreateInkStrokesChunked(paperId, nextStrokes.map(toInkCreateInput)),
      )
        .then((saved) => {
          if (saved.length === 0 || activeNoteId.current !== paperId) {
            return;
          }
          setInkStrokes((prev) => replaceInkStrokesById(prev, saved));
        })
        .catch((err: unknown) => {
          if (activeNoteId.current === paperId) {
            setInkStrokes((prev) => replaceInkStrokesById(prev, prevStrokes));
            setInkUndoStack((prev) =>
              prev[prev.length - 1] === historyEntry ? prev.slice(0, -1) : prev,
            );
          }
          const msg = err instanceof Error ? err.message : '移动手写笔迹失败';
          notify('error', '移动手写笔迹失败', msg);
        });
    },
    [activePaper?.id, enqueueInkWrite, notify],
  );

  const handleDeleteInkStrokes = useCallback(
    (strokeIds: string[]): void => {
      if (strokeIds.length === 0) {
        return;
      }
      handleBulkDeleteInkStrokes({ stroke_ids: strokeIds });
    },
    [handleBulkDeleteInkStrokes],
  );

  const handleUndoInk = useCallback((): void => {
    const paperId = activePaper?.id;
    const stack = inkUndoStackRef.current;
    if (!paperId || stack.length === 0) {
      return;
    }
    const entry = stack[stack.length - 1];
    if (!entry) {
      return;
    }
    setInkUndoStack((prev) => prev.slice(0, -1));
    setInkRedoStack((prev) => [...prev.slice(-(MAX_INK_HISTORY - 1)), entry]);

    if (entry.kind === 'add') {
      const ids = entry.strokes.map((s) => s.id);
      const idSet = new Set(ids);
      setInkStrokes((prev) => prev.filter((s) => !idSet.has(s.id)));
      void enqueueInkWrite(paperId, () => persistDeleteInkStrokesByIds(paperId, ids)).catch(
        (err: unknown) => {
          if (activeNoteId.current === paperId) {
            setInkStrokes((prev) => mergeInkStrokesOrdered(prev, entry.strokes));
            setInkRedoStack((prev) => (prev[prev.length - 1] === entry ? prev.slice(0, -1) : prev));
            setInkUndoStack((prev) => [...prev, entry]);
          }
          const msg = err instanceof Error ? err.message : '撤销手写失败';
          notify('error', '撤销手写失败', msg);
        },
      );
      return;
    }

    if (entry.kind === 'update') {
      setInkStrokes((prev) => replaceInkStrokesById(prev, entry.before));
      void enqueueInkWrite(paperId, () =>
        persistCreateInkStrokesChunked(paperId, entry.before.map(toInkCreateInput)),
      ).catch((err: unknown) => {
        if (activeNoteId.current === paperId) {
          setInkStrokes((prev) => replaceInkStrokesById(prev, entry.after));
          setInkRedoStack((prev) => (prev[prev.length - 1] === entry ? prev.slice(0, -1) : prev));
          setInkUndoStack((prev) => [...prev, entry]);
        }
        const msg = err instanceof Error ? err.message : '撤销移动笔迹失败';
        notify('error', '撤销移动笔迹失败', msg);
      });
      return;
    }

    setInkStrokes((prev) => mergeInkStrokesOrdered(prev, entry.strokes));
    void enqueueInkWrite(paperId, () =>
      persistCreateInkStrokesChunked(paperId, entry.strokes.map(toInkCreateInput)),
    ).catch((err: unknown) => {
      if (activeNoteId.current === paperId) {
        const idSet = new Set(entry.strokes.map((s) => s.id));
        setInkStrokes((prev) => prev.filter((s) => !idSet.has(s.id)));
        setInkRedoStack((prev) => (prev[prev.length - 1] === entry ? prev.slice(0, -1) : prev));
        setInkUndoStack((prev) => [...prev, entry]);
      }
      const msg = err instanceof Error ? err.message : '恢复手写笔迹失败';
      notify('error', '恢复手写笔迹失败', msg);
    });
  }, [activePaper?.id, enqueueInkWrite, notify]);

  const handleRedoInk = useCallback((): void => {
    const paperId = activePaper?.id;
    const stack = inkRedoStackRef.current;
    if (!paperId || stack.length === 0) {
      return;
    }
    const entry = stack[stack.length - 1];
    if (!entry) {
      return;
    }
    setInkRedoStack((prev) => prev.slice(0, -1));
    setInkUndoStack((prev) => [...prev.slice(-(MAX_INK_HISTORY - 1)), entry]);

    if (entry.kind === 'add') {
      setInkStrokes((prev) => mergeInkStrokesOrdered(prev, entry.strokes));
      void enqueueInkWrite(paperId, () =>
        persistCreateInkStrokesChunked(paperId, entry.strokes.map(toInkCreateInput)),
      ).catch((err: unknown) => {
        if (activeNoteId.current === paperId) {
          const idSet = new Set(entry.strokes.map((s) => s.id));
          setInkStrokes((prev) => prev.filter((s) => !idSet.has(s.id)));
          setInkUndoStack((prev) => (prev[prev.length - 1] === entry ? prev.slice(0, -1) : prev));
          setInkRedoStack((prev) => [...prev, entry]);
        }
        const msg = err instanceof Error ? err.message : '重做手写失败';
        notify('error', '重做手写失败', msg);
      });
      return;
    }

    if (entry.kind === 'update') {
      setInkStrokes((prev) => replaceInkStrokesById(prev, entry.after));
      void enqueueInkWrite(paperId, () =>
        persistCreateInkStrokesChunked(paperId, entry.after.map(toInkCreateInput)),
      ).catch((err: unknown) => {
        if (activeNoteId.current === paperId) {
          setInkStrokes((prev) => replaceInkStrokesById(prev, entry.before));
          setInkUndoStack((prev) => (prev[prev.length - 1] === entry ? prev.slice(0, -1) : prev));
          setInkRedoStack((prev) => [...prev, entry]);
        }
        const msg = err instanceof Error ? err.message : '重做移动笔迹失败';
        notify('error', '重做移动笔迹失败', msg);
      });
      return;
    }

    const ids = entry.strokes.map((s) => s.id);
    const idSet = new Set(ids);
    setInkStrokes((prev) => prev.filter((s) => !idSet.has(s.id)));
    void enqueueInkWrite(paperId, () => persistDeleteInkStrokesByIds(paperId, ids)).catch(
      (err: unknown) => {
        if (activeNoteId.current === paperId) {
          setInkStrokes((prev) => mergeInkStrokesOrdered(prev, entry.strokes));
          setInkUndoStack((prev) => (prev[prev.length - 1] === entry ? prev.slice(0, -1) : prev));
          setInkRedoStack((prev) => [...prev, entry]);
        }
        const msg = err instanceof Error ? err.message : '重做擦除失败';
        notify('error', '重做擦除失败', msg);
      },
    );
  }, [activePaper?.id, enqueueInkWrite, notify]);

  // Keyboard Ctrl/Cmd+Z & Ctrl/Cmd+Shift+Z / Ctrl+Y undo/redo while freehand ink or scratchpad is active
  useEffect(() => {
    if (!activePaper || (inkTool === 'off' && !scratchpadOpen)) {
      return;
    }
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
      quickNoteDraft !== null;
    if (anyModalOpen) {
      return;
    }
    const handleInkKeyDown = (e: KeyboardEvent): void => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || isTypingElement(e.target)) {
        return;
      }
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndoInk();
      } else if ((key === 'z' && e.shiftKey) || (key === 'y' && !e.shiftKey)) {
        e.preventDefault();
        handleRedoInk();
      }
    };
    window.addEventListener('keydown', handleInkKeyDown);
    return () => window.removeEventListener('keydown', handleInkKeyDown);
  }, [
    activePaper,
    inkTool,
    scratchpadOpen,
    translationModalOpen,
    glossaryModalOpen,
    apiSettingsModalOpen,
    ipadModalOpen,
    zoteroGuideOpen,
    zoteroSyncModalOpen,
    tool,
    editingPaper,
    quickNoteDraft,
    handleUndoInk,
    handleRedoInk,
  ]);

  const closeSidebarOnMobile = useCallback((): void => {
    if (typeof window !== 'undefined' && window.innerWidth <= 1024) {
      setSidebarOpen(false);
    }
  }, []);

  const openTool = (next: ToolTarget) => {
    setQuickNoteDraft(null);
    setActiveRefHover(null);
    setSearchOpen(false);
    if (next.panel === 'vocabulary') void flushWords();
    if (next.draft?.equation?.bbox) next = { ...next, box: next.draft.equation.bbox };
    if (!next.box && (next.draft?.seqId || next.draft?.blockId)) {
      const found = sentences.find(s => s.seq_id === next.draft?.seqId);
      const block = blocks.find(b => b.id === (next.draft?.blockId || found?.block_id));
      const size = pageSizes[String(next.draft.pageNum)];
      if (block && size) {
        const [x, y, right, bottom] = block.bbox;
        next = { ...next, box: [
          Math.max(0, x / size.width - 0.02), Math.max(0, y / size.height - 0.02),
          Math.min(1, right / size.width + 0.02), Math.min(1, bottom / size.height + 0.02),
        ] };
      }
    }
    setTool(next);
  };

  const askEquation = (equation: EquationRefItem) => {
    openTool({ panel:'ask', draft: { x:0, y:0, pageNum:equation.page_num,
      sourceText:equation.text, equation, blockId:equation.block_id ?? undefined,
      seqId:sentences.find(s => s.block_id === equation.block_id)?.seq_id } });
  };

  const askSentenceDraft = (draft: QuickNoteDraft) => {
    openTool({ panel: 'ask', draft });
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

  const extractFallbackExcerptForBox = (
    pageNum: number,
    bbox: [number, number, number, number],
  ): {
    sourceText: string;
    translatedText: string;
    blockId: string | null;
    seqId: string | undefined;
  } => {
    const size = pageSizes[String(pageNum)];
    if (!size || size.width <= 0 || size.height <= 0) {
      return { sourceText: '', translatedText: '', blockId: null, seqId: undefined };
    }
    const [x0, y0, x1, y1] = bbox;
    const matched = blocks
      .filter((b) => b.page_num === pageNum && b.block_type !== 'figure')
      .filter((b) => {
        const bx0 = b.bbox[0] / size.width;
        const by0 = b.bbox[1] / size.height;
        const bx1 = b.bbox[2] / size.width;
        const by1 = b.bbox[3] / size.height;
        return Math.min(x1, bx1) > Math.max(x0, bx0) && Math.min(y1, by1) > Math.max(y0, by0);
      })
      .sort((a, b) => a.block_index - b.block_index);
    const matchedBlockIds = new Set(matched.map((b) => b.id));
    const matchedSentences = sentences.filter((s) => matchedBlockIds.has(s.block_id));
    const rawSource =
      matchedSentences
        .map((s) => s.source_text.trim())
        .filter((t) => t.length > 0)
        .join(' ') ||
      matched
        .map((b) => b.source_text.trim())
        .filter((t) => t.length > 0)
        .join(' ');
    const cleanSource = rawSource.replace(/\s+/g, ' ').trim();
    const cleanTranslated = matchedSentences
      .map((s) => (s.translated_text ?? '').trim())
      .filter((t) => t.length > 0)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    return {
      sourceText: cleanSource.length > 800 ? `${cleanSource.slice(0, 799).trimEnd()}…` : cleanSource,
      translatedText:
        cleanTranslated.length > 800
          ? `${cleanTranslated.slice(0, 799).trimEnd()}…`
          : cleanTranslated,
      blockId: matched[0]?.id ?? null,
      seqId: matchedSentences[0]?.seq_id,
    };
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
    if (!activePaper) {
      return;
    }
    const fallback = extractFallbackExcerptForBox(payload.pageNum, payload.bbox);
    const resolvedText = (extractedText ?? '').trim() || fallback.sourceText;
    const resolvedTranslated = (extractedMeta?.translatedText ?? '').trim() || fallback.translatedText;
    const resolvedBlockId = extractedMeta?.blockId ?? fallback.blockId;
    const resolvedSeqId = extractedMeta?.seqId ?? fallback.seqId;

    if (action === 'quicknote') {
      setActiveRefHover(null);
      const cropUrl = pageImage(activePaper.id, payload.pageNum, payload.bbox);
      setQuickNoteDraft({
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

    if (action === 'ask') {
      openTool({
        panel: 'ask',
        box: payload.bbox,
        annotatedImageUrl: payload.annotatedImageUrl ?? undefined,
        draft: {
          x: 0,
          y: 0,
          pageNum: payload.pageNum,
          sourceText: resolvedText,
        },
      });
      return;
    }

    openTool({
      panel: 'recognition',
      box: payload.bbox,
      draft: {
        x: 0,
        y: 0,
        pageNum: payload.pageNum,
        sourceText: '',
      },
    });
  };

  const handleAskScratchpad = (pageNum: number, dataUrl: string): void => {
    openTool({
      panel: 'ask',
      annotatedImageUrl: dataUrl,
      draft: {
        x: 0,
        y: 0,
        pageNum,
        sourceText: '请识别我在草稿纸上的手写公式/推导过程，转为标准 LaTeX 并解释关键步骤。',
      },
    });
  };

  const handleSaveScratchpadToNote = (pageNum: number, _dataUrl: string): void => {
    if (!activePaper) {
      return;
    }
    const strokeCount = inkStrokesRef.current.filter(
      (s) => s.layer === 'scratchpad' && s.page_num === pageNum,
    ).length;
    const noteCard = formatQuickNoteMarkdown({
      category: 'method',
      pageNum,
      thought: `推公式草稿纸推导记录（P.${pageNum} · 共 ${strokeCount} 笔）\n手写草稿已自动按页保存于本地，点击页码回跳后打开草稿纸可继续推导或一键转 LaTeX。`,
    });
    setNotesOpen(true);
    void appendNoteMarkdown(
      noteCard,
      `已将 P.${pageNum} 草稿记录记入笔记`,
      '点击右侧卡片页码即可回到对应页面打开草稿纸',
    );
  };

  const handleAskSymbol = (item: PaperSymbolItem): void => {
    const matchedSentence = sentencesRef.current.find((s) => s.seq_id === item.first_seq_id);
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

  const isToolDockable =
    tool !== null && (tool.panel === 'ask' || tool.panel === 'recognition');

  const jumpFromTool: Jump = (paperId, pageNum, seqId, blockId) => {
    const keepDocked =
      isToolDockable &&
      activePaper?.id === paperId &&
      (typeof window === 'undefined' || window.innerWidth > 960);
    if (!keepDocked) {
      setTool(null);
    }
    closeSidebarOnMobile();
    const target = { pageNum, seqId, blockId, nonce: Date.now() };
    if (activePaper?.id === paperId) setJumpToPageRequest(target);
    else {
      pendingJump.current = { paperId, target };
      setSelectedPaperId(paperId);
    }
  };

  const handleJumpToGlobalHit = useCallback((hit: GlobalSearchHit): void => {
    setTool(null);
    closeSidebarOnMobile();
    const nonce = Date.now();
    const pageNum = Math.max(1, hit.page_num);

    if (hit.source === 'note') {
      setNotesOpen(true);
    }

    if (hit.highlight_id) {
      if (activePaper?.id === hit.paper_id) {
        setFocusedHighlight({ id: hit.highlight_id, pageNum, nonce });
        if (activeView === 'reflow') {
          setInitialPageNumForView(pageNum);
          const latestIds = latestScratchedIdsByPaperRef.current.get(activePaper.id);
          if (latestIds) setInitialPdfScratchedWordIds(latestIds);
          readingSync.queue(activePaper.id, { last_active_view: 'pdf', last_page_num: pageNum }, 0);
          applyViewTransitionSidebar(activeView, 'pdf');
          setActiveView('pdf');
        }
        setCurrentPageNum(pageNum);
        currentPageNumRef.current = pageNum;
        setJumpToPageRequest({ pageNum, nonce });
      } else {
        pendingJump.current = { paperId: hit.paper_id, target: { pageNum, nonce } };
        pendingHighlightRef.current = { paperId: hit.paper_id, id: hit.highlight_id, pageNum, nonce };
        setSelectedPaperId(hit.paper_id);
      }
      return;
    }

    const target: PageJumpRequest = {
      pageNum,
      seqId: hit.seq_id ?? undefined,
      blockId: hit.block_id ?? undefined,
      nonce,
    };
    if (activePaper?.id === hit.paper_id) {
      setJumpToPageRequest(target);
    } else {
      pendingJump.current = { paperId: hit.paper_id, target };
      setSelectedPaperId(hit.paper_id);
    }
  }, [activePaper, activeView, closeSidebarOnMobile, readingSync, applyViewTransitionSidebar]);

  const saveResearchCard: SaveCard = async (pageNum, thought, sourceText, method = false) => {
    if (!activePaper) return false;
    const card = formatQuickNoteMarkdown({ category: method ? 'method' : 'question', pageNum, thought, sourceText });
    const ok = await noteSync.append(activePaper.id, card);
    if (ok) notify('success', `速记卡已保存 · P.${pageNum}`);
    return ok;
  };

  const appShellClassName = [
    'app-shell',
    activeView === 'bilingual' ? 'bilingual-active' : '',
    zenMode ? 'zen-mode' : '',
    zenMode && zenChromeRevealed ? 'zen-chrome-revealed' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div ref={appShellRef} className={appShellClassName}>
      {zenMode && (
        <div
          className="zen-top-trigger"
          onMouseEnter={revealZenChrome}
          onMouseLeave={scheduleHideZenChrome}
          aria-hidden="true"
        />
      )}
      <TopBar
        paper={activePaper}
        activeView={activeView}
        mode={mode}
        spotlightRadius={spotlightRadius}
        sidebarOpen={sidebarOpen}
        notesOpen={notesOpen}
        currentPageNum={activePaper ? currentPageNum : undefined}
        searchOpen={searchOpen}
        onToggleSearch={() => setSearchOpen((prev) => !prev)}
        pinnedCount={pinnedItems.length}
        pinnedDockOpen={pinnedDockOpen}
        onTogglePinnedDock={() => setPinnedDockOpen((prev) => !prev)}
        symbolsOpen={symbolsOpen}
        onToggleSymbols={() => setSymbolsOpen((prev) => !prev)}
        onToggleSidebar={handleToggleSidebar}
        onToggleNotes={() => {
          if (isToolDockable) {
            setTool(null);
            setNotesOpen(true);
            return;
          }
          setNotesOpen((prev) => !prev);
        }}
        onAsk={() => openTool({ panel: 'ask' })}
        onRecognize={() => openTool({ panel: 'recognition' })}
        onOpenSeminarBrief={() => openTool({ panel: 'seminar' })}
        onOpenDigest={handleOpenDigestCard}
        onExportArchive={handleExportArchiveDownload}
        isExportingArchive={isExportingArchive}
        onJump={handleJumpToPage}
        onViewChange={handleViewChange}
        onModeChange={setMode}
        onSpotlightRadiusChange={handleSpotlightRadiusChange}
        onResetReveals={handleResetReveals}
        onOpenTranslationModal={() => setTranslationModalOpen(true)}
        onOpenIpadModal={() => setIpadModalOpen(true)}
        isResettingReveals={isResettingReveals}
        pdfScratchedWordCount={pdfScratchedWordCount}
        zenMode={zenMode}
        onToggleZenMode={handleToggleZenMode}
        onChromePointerEnter={zenMode ? revealZenChrome : undefined}
        onChromePointerLeave={zenMode ? scheduleHideZenChrome : undefined}
        readingTheme={themePrefs.theme}
        darkPdfInvert={themePrefs.darkPdfInvert}
        onChangeTheme={handleChangeTheme}
        onToggleDarkPdfInvert={handleToggleDarkPdfInvert}
      />

      <main className="workspace-body">
        {sidebarOpen && (
          <>
            <div
              className="drawer-backdrop"
              onClick={() => setSidebarOpen(false)}
              aria-hidden="true"
            />
            <LibrarySidebar
              papers={papers}
              selectedPaperId={selectedPaperId}
              health={health}
              llmStatus={llmStatus}
              zoteroStatus={zoteroStatus}
              isUploading={isUploading}
              isSampleLoading={isSampleLoading}
              isZoteroImporting={isZoteroImporting}
              outlineItems={outlineItems}
              isOutlineLoading={isOutlineLoading}
              currentPageNum={currentPageNum}
              onJumpToOutline={handleJumpToOutline}
              fileInputRef={fileInputRef}
              onSelectPaper={setSelectedPaperId}
              onUploadFile={handleUploadFile}
              onLoadSample={handleLoadSample}
              onImportZotero={handleImportZotero}
              onDeletePaper={handleDeletePaper}
              onOpenGlossary={() => setGlossaryModalOpen(true)}
              onTools={openTool}
              onEditLibrary={setEditingPaper}
              onOpenApiSettings={() => setApiSettingsModalOpen(true)}
              onOpenZoteroGuide={() => setZoteroGuideOpen(true)}
              onCloseMobileDrawer={closeSidebarOnMobile}
            />
          </>
        )}

        <section className="reading-stage" aria-label="论文阅读画布">
          {activePaper && (
            <SearchBarPopover
              isOpen={searchOpen}
              sentences={sentences}
              blocks={blocks}
              onClose={() => setSearchOpen(false)}
              onJumpToMatch={handleJumpToSearchMatch}
            />
          )}

          <React.Suspense fallback={<div className="lazy-view-fallback">正在加载阅读画布…</div>}>
            {activeView === 'pdf' && activePaper ? (
              <PdfOverlayView key={activePaper.id}
                paper={activePaper}
                blocks={blocks}
                sentences={sentences}
                pageSizes={pageSizes}
                mode={mode}
                spotlightRadius={spotlightRadius}
                resetNonce={resetNonce}
                loadingGlossSeqIds={loadingGlossSeqIds}
                llmStatus={llmStatus}
                selectedServerModel={selectedServerModel}
                apiSettings={apiSettings}
                jumpToPageRequest={jumpToPageRequest}
                initialScratchedWordIds={initialPdfScratchedWordIds}
                mastered={mastered}
                recordWords={recordWords}
                referenceEvents={referenceEvents}
                onAskEquation={askEquation}
                initialPageNum={initialPageNumForView}
                references={references}
                pinnedIds={pinnedIds}
                onModeChange={setMode}
                onScratchedWordsCountChange={setPdfScratchedWordCount}
                onScratchedWordIdsChange={handlePdfScratchedWordIdsChange}
                onCurrentPageChange={handleCurrentPageChange}
                onTogglePinReference={handleTogglePinReference}
                onRequestGloss={handleRequestGloss}
                onSaveGlossTokens={handleSaveGlossTokens}
                onRefreshGloss={(seqId) => fetchGlossForSeq(seqId, true)}
                onAddToNotes={handleAddToNotes}
                onOpenQuickNote={setQuickNoteDraft}
                askHistory={askHistory}
                onOpenAskHistoryItem={handleOpenAskHistoryItem}
                onDeleteAskHistoryItem={handleDeleteAskHistoryFromAnchor}
                highlights={highlights}
                focusedHighlight={focusedHighlight}
                onCreateHighlight={handleCreateHighlight}
                onUpdateHighlight={handleUpdateHighlight}
                onDeleteHighlight={handleDeleteHighlight}
                onAppendHighlightToNote={handleAppendHighlightToNote}
                cropMargins={cropMargins}
                onToggleCropMargins={handleToggleCropMargins}
                inkStrokes={inkStrokes}
                inkTool={inkTool}
                inkPenColor={inkPenColor}
                inkHighlighterColor={inkHighlighterColor}
                inkWidthPreset={inkWidthPreset}
                inkInputMode={inkInputMode}
                penScrollHold={penScrollHold}
                hasScrolledDuringHoldRef={hasScrolledDuringHoldRef}
                inkStraightenHighlighter={inkStraightenHighlighter}
                inkVisible={inkVisible}
                inkToolbarCollapsed={inkToolbarCollapsed}
                scratchpadOpen={scratchpadOpen}
                canUndoInk={inkUndoStack.length > 0}
                canRedoInk={inkRedoStack.length > 0}
                showInkTouchFallbackHint={showInkTouchFallbackHint}
                onInkToolChange={handleInkToolChange}
                onInkPenColorChange={setInkPenColor}
                onInkHighlighterColorChange={setInkHighlighterColor}
                onInkWidthPresetChange={setInkWidthPreset}
                onInkInputModeChange={handleInkInputModeChange}
                onPenScrollHoldChange={setPenScrollHold}
                onTogglePenScrollLock={handleTogglePenScrollLock}
                onPenScrollGesture={handlePenScrollGesture}
                onInkStraightenHighlighterChange={setInkStraightenHighlighter}
                onToggleInkVisible={handleToggleInkVisible}
                onInkToolbarCollapsedChange={setInkToolbarCollapsed}
                onToggleScratchpad={handleToggleScratchpad}
                onSetScratchpadOpen={setScratchpadOpen}
                onCommitInkStroke={handleCreateInkStroke}
                onDeleteInkStroke={handleDeleteInkStroke}
                onUpdateInkStrokes={handleUpdateInkStrokes}
                onDeleteInkStrokes={handleDeleteInkStrokes}
                onClearInkPage={handleClearInkPage}
                onClearAllInk={handleClearAllInk}
                onUndoInk={handleUndoInk}
                onRedoInk={handleRedoInk}
                onLassoAction={handleLassoAction}
                onAskScratchpad={handleAskScratchpad}
                onSaveScratchpadToNote={handleSaveScratchpadToNote}
                onInkTouchFallbackHint={() => setShowInkTouchFallbackHint(true)}
                onDismissInkTouchFallbackHint={() => setShowInkTouchFallbackHint(false)}
              />
            ) : activeView === 'bilingual' && activePaper ? (
              <BilingualView
                key={`bi-${activePaper.id}`}
                paper={activePaper}
                blocks={blocks}
                sentences={sentences}
                pageSizes={pageSizes}
                references={references}
                referenceEvents={referenceEvents}
                pinnedIds={pinnedIds}
                highlights={highlights}
                askHistory={askHistory}
                onOpenAskHistoryItem={handleOpenAskHistoryItem}
                onDeleteAskHistoryItem={handleDeleteAskHistoryFromAnchor}
                focusedHighlight={focusedHighlight}
                onCreateHighlight={handleCreateHighlight}
                onUpdateHighlight={handleUpdateHighlight}
                onDeleteHighlight={handleDeleteHighlight}
                onAppendHighlightToNote={handleAppendHighlightToNote}
                cropMargins={cropMargins}
                onToggleCropMargins={handleToggleCropMargins}
                initialPageNum={initialPageNumForView}
                jumpToPageRequest={jumpToPageRequest}
                expandedGlossSeqIds={expandedGlossSeqIds}
                loadingGlossSeqIds={loadingGlossSeqIds}
                hasApiAvailable={hasApiAvailable}
                isTranslatingPages={isTranslatingBilingualPages}
                onCurrentPageChange={handleCurrentPageChange}
                onEditTranslation={handleEditTranslation}
                onRequestGloss={handleRequestGloss}
                onCloseGloss={handleCloseGloss}
                onSaveGlossTokens={handleSaveGlossTokens}
                onRefreshGloss={(seqId) => fetchGlossForSeq(seqId, true)}
                onAddToNotes={handleAddToNotes}
                onOpenQuickNote={setQuickNoteDraft}
                onAskEquation={askEquation}
                onAskSentence={askSentenceDraft}
                onTogglePinReference={handleTogglePinReference}
                onHoverReference={handleHoverReference}
                onLeaveReference={handleLeaveReference}
                onClickReference={handleClickReference}
                onTranslatePages={handleTranslateBilingualPages}
                onOpenTranslationModal={() => setTranslationModalOpen(true)}
                headerFooterSeqIds={headerFooterSeqIds}
                referenceSeqIds={referenceSeqIds}
                streamingTranslate={streamingTranslate}
                onStopStreamingTranslate={handleStopStreamingTranslate}
                zenMode={zenMode}
                onToggleZenMode={handleToggleZenMode}
                inkStrokes={inkStrokes}
                inkTool={inkTool}
                inkPenColor={inkPenColor}
                inkHighlighterColor={inkHighlighterColor}
                inkWidthPreset={inkWidthPreset}
                inkInputMode={inkInputMode}
                penScrollHold={penScrollHold}
                hasScrolledDuringHoldRef={hasScrolledDuringHoldRef}
                inkStraightenHighlighter={inkStraightenHighlighter}
                inkVisible={inkVisible}
                inkToolbarCollapsed={inkToolbarCollapsed}
                scratchpadOpen={scratchpadOpen}
                canUndoInk={inkUndoStack.length > 0}
                canRedoInk={inkRedoStack.length > 0}
                showInkTouchFallbackHint={showInkTouchFallbackHint}
                onInkToolChange={handleInkToolChange}
                onInkPenColorChange={setInkPenColor}
                onInkHighlighterColorChange={setInkHighlighterColor}
                onInkWidthPresetChange={setInkWidthPreset}
                onInkInputModeChange={handleInkInputModeChange}
                onPenScrollHoldChange={setPenScrollHold}
                onTogglePenScrollLock={handleTogglePenScrollLock}
                onPenScrollGesture={handlePenScrollGesture}
                onInkStraightenHighlighterChange={setInkStraightenHighlighter}
                onToggleInkVisible={handleToggleInkVisible}
                onInkToolbarCollapsedChange={setInkToolbarCollapsed}
                onToggleScratchpad={handleToggleScratchpad}
                onSetScratchpadOpen={setScratchpadOpen}
                onCommitInkStroke={handleCreateInkStroke}
                onDeleteInkStroke={handleDeleteInkStroke}
                onUpdateInkStrokes={handleUpdateInkStrokes}
                onDeleteInkStrokes={handleDeleteInkStrokes}
                onClearInkPage={handleClearInkPage}
                onClearAllInk={handleClearAllInk}
                onUndoInk={handleUndoInk}
                onRedoInk={handleRedoInk}
                onLassoAction={handleLassoAction}
                onAskScratchpad={handleAskScratchpad}
                onSaveScratchpadToNote={handleSaveScratchpadToNote}
                onInkTouchFallbackHint={() => setShowInkTouchFallbackHint(true)}
                onDismissInkTouchFallbackHint={() => setShowInkTouchFallbackHint(false)}
              />
            ) : (
              <ReflowView key={activePaper?.id ?? 'empty'}
                resetNonce={resetNonce}
                pageSizes={pageSizes} referencesReady={referencesReady} onAskEquation={askEquation}
                paper={activePaper}
                blocks={blocks}
                sentences={sentences}
                mode={mode}
                spotlightRadius={spotlightRadius}
                jumpToPageRequest={jumpToPageRequest}
                initialPageNum={initialPageNumForView}
                references={references}
                pinnedIds={pinnedIds}
                expandedGlossSeqIds={expandedGlossSeqIds}
                loadingGlossSeqIds={loadingGlossSeqIds}
                onModeChange={setMode}
                onCurrentPageChange={handleCurrentPageChange}
                onTogglePinReference={handleTogglePinReference}
                onHoverReference={handleHoverReference}
                onLeaveReference={handleLeaveReference}
                onClickReference={handleClickReference}
                onRevealBatchLocalAndSync={handleRevealBatchLocalAndSync}
                onToggleSingleReveal={handleToggleSingleReveal}
                onEditTranslation={handleEditTranslation}
                onRequestGloss={handleRequestGloss}
                onCloseGloss={handleCloseGloss}
                onSaveGlossTokens={handleSaveGlossTokens}
                onRefreshGloss={(seqId) => fetchGlossForSeq(seqId, true)}
                onAddToNotes={handleAddToNotes}
                onOpenQuickNote={setQuickNoteDraft}
                onLoadSample={handleLoadSample}
                onOpenUpload={() => {
                  setSidebarOpen(true);
                  fileInputRef.current?.click();
                }}
                onOpenTranslationModal={() => setTranslationModalOpen(true)}
                isSampleLoading={isSampleLoading}
              />
            )}
          </React.Suspense>

          {activePaper && (
            <PinnedFiguresDock
              items={pinnedItems}
              isOpen={pinnedDockOpen}
              onClose={() => setPinnedDockOpen(false)}
              onRemoveItem={handleRemovePinnedItem}
              onClearAll={handleClearPinnedItems}
              onJumpToPage={(pageNum) => handleJumpToPage(pageNum)}
            />
          )}
        </section>

        {notesOpen && !isToolDockable && (
          <NotesPanel
            key={activePaper?.id ?? 'empty'}
            paper={activePaper}
            conflict={noteConflict}
            onResolve={choice => { if (activePaper) noteSync.resolve(activePaper.id, choice); }}
            onAppend={entry => { if (activePaper) void noteSync.append(activePaper.id, entry); }}
            content={noteContent}
            saveState={noteSaveState}
            updatedAt={noteUpdatedAt}
            hasApiAvailable={hasApiAvailable}
            isGeneratingPaperSummary={isGeneratingPaperSummary}
            onChangeContent={handleNoteContentChange}
            onSaveNow={handleSaveNoteNow}
            onGeneratePaperSummary={handleGeneratePaperSummary}
            onJumpToPage={handleJumpToPage}
            onOpenZoteroSync={() => setZoteroSyncModalOpen(true)}
            onClose={() => setNotesOpen(false)}
            highlights={highlights}
            onJumpToHighlight={handleJumpToHighlight}
            onDeleteHighlight={handleDeleteHighlight}
            onOpenSeminarBrief={() => openTool({ panel: 'seminar' })}
            requestedTab={requestedNotesTab}
            requestedTabNonce={requestedNotesTabNonce}
            digest={digest}
            isDigestLoading={isDigestLoading}
            isDigestRefiningAi={isDigestRefiningAi}
            digestError={digestError}
            onEnsureDigestLoaded={handleEnsureDigestLoaded}
            onRefreshLocalDigest={handleRefreshLocalDigest}
            onRefineDigestWithAi={handleRefineDigestWithAi}
            onJumpToDigestAnchor={handleJumpToDigestAnchor}
            onExportArchive={handleExportArchive}
            isExportingArchive={isExportingArchive}
            voiceAuth={buildAiNoteAuthPayload()}
          />
        )}

        {tool && isToolDockable && (
          <React.Suspense fallback={<aside className="pl-dock-panel pl-dock-loading">正在加载研读工具…</aside>}>
            <ResearchTools target={tool} paper={activePaper} papers={papers} page={currentPageNum}
              auth={buildAiNoteAuthPayload()} onClose={() => setTool(null)}
              onSettings={() => { setTool(null); setApiSettingsModalOpen(true); }}
              jump={jumpFromTool} onJumpToGlobalHit={handleJumpToGlobalHit} saveCard={saveResearchCard} onMastered={refreshMastered}
              flushWords={flushWords} refreshPaper={async () => {
                if (activePaper) await fetchPaperDetail(activePaper.id, true);
              }}
              pinnedFigureLabels={pinnedItems.map((item) => item.displayLabel)}
              highlightCount={highlights.length}
              hasNotes={noteContent.trim().length > 0}
              askHistory={askHistory}
              onAskHistoryCreated={handleAskHistoryCreated}
              onAskHistoryDeleted={handleAskHistoryDeleted}
              onAskHistoryCleared={handleAskHistoryCleared}
              onAppendToNotes={(markdown) => {
                setNotesOpen(true);
                void appendNoteMarkdown(markdown, '组会汇报讲稿已追加到本篇笔记');
              }}/>
          </React.Suspense>
        )}
      </main>

      <React.Suspense fallback={null}>
        {symbolsOpen && (
          <SymbolGlossaryDrawer
            isOpen={symbolsOpen}
            paperId={activePaper?.id ?? null}
            items={symbolItems}
            isLoading={symbolsLoading}
            error={symbolsError}
            onClose={() => setSymbolsOpen(false)}
            onRefresh={handleRefreshSymbols}
            onJumpToSentence={handleJumpToSymbolSentence}
            onAskSymbol={handleAskSymbol}
          />
        )}
      </React.Suspense>

      <ReferencePreviewPopover
        activeRef={activeRefHover}
        references={references}
        pinnedIds={pinnedIds}
        onMouseEnterPopover={handleMouseEnterRefPopover}
        onMouseLeavePopover={handleMouseLeaveRefPopover}
        onClose={() => {
          if (refHideTimerRef.current !== null) {
            window.clearTimeout(refHideTimerRef.current);
            refHideTimerRef.current = null;
          }
          setActiveRefHover(null);
        }}
        onJumpToPage={handleJumpToPage}
        onTogglePin={handleTogglePinReference}
        onAskEquation={askEquation}
        onOpenPaper={(paperId) => {
          setActiveRefHover(null);
          setSelectedPaperId(paperId);
        }}
      />

      {quickNoteDraft && activePaper && (
        <QuickNotePopover
          draft={quickNoteDraft}
          hasApiAvailable={hasApiAvailable}
          isAiSummarizing={isAiNoteSummarizing}
          auth={buildAiNoteAuthPayload()}
          paperTitle={activePaper.title}
          onRecognizeFormula={handleRecognizeQuickNoteFormula}
          onSaveManual={handleQuickNoteSaveManual}
          onResearch={kind => openTool({ panel: kind === 'recognition' ? 'recognition' : 'ask',
            box: quickNoteDraft.box, draft: quickNoteDraft, definition: kind === 'definition' })}
          onSaveAiDigest={handleQuickNoteSaveAiDigest}
          onClose={() => setQuickNoteDraft(null)}
        />
      )}

      <React.Suspense fallback={null}>
        {translationModalOpen && activePaper && (
          <TranslationModal
            paper={activePaper}
            apiSettings={apiSettings}
            llmStatus={llmStatus}
            selectedServerModel={selectedServerModel}
            currentPageNum={currentPageNum}
            streamingTranslate={streamingTranslate}
            onSelectServerModel={handleSelectServerModel}
            onUpdateApiSettings={handleUpdateApiSettings}
            onPaperUpdated={() => fetchPaperDetail(activePaper.id, true)}
            onStreamTranslateApi={handleStreamTranslateApi}
            onStopStreamingTranslate={handleStopStreamingTranslate}
            onSwitchToPdfView={() => handleViewChange('pdf')}
            onClose={() => setTranslationModalOpen(false)}
            onNotify={notify}
          />
        )}

        {ipadModalOpen && (
          <IpadLanModal
            paper={activePaper}
            onClose={() => setIpadModalOpen(false)}
            onNotify={notify}
          />
        )}

        {zoteroGuideOpen && (
          <ZoteroGuideModal
            zoteroDataDir={zoteroStatus?.data_dir ?? null}
            onClose={() => setZoteroGuideOpen(false)}
          />
        )}

        {zoteroSyncModalOpen && activePaper && (
          <ZoteroNoteSyncModal
            paper={activePaper}
            noteContent={noteContent}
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
            llmStatus={llmStatus}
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
        <LibraryEditor paper={editingPaper} papers={papers} onClose={() => setEditingPaper(null)}
          onSave={paper => {
            setPapers(prev => prev.map(p => p.id === paper.id ? paper : p));
            setActivePaper(prev => prev?.id === paper.id ? paper : prev);
            notify('success', '已保存分组、标签和阅读状态');
          }}/>
      )}
      {tool && !isToolDockable && (
        <React.Suspense fallback={<div className="modal-backdrop">正在加载研读工具…</div>}>
          <ResearchTools target={tool} paper={activePaper} papers={papers} page={currentPageNum}
            auth={buildAiNoteAuthPayload()} onClose={() => setTool(null)}
            onSettings={() => { setTool(null); setApiSettingsModalOpen(true); }}
            jump={jumpFromTool} onJumpToGlobalHit={handleJumpToGlobalHit} saveCard={saveResearchCard} onMastered={refreshMastered}
            flushWords={flushWords} refreshPaper={async () => {
              if (activePaper) await fetchPaperDetail(activePaper.id, true);
            }}
            pinnedFigureLabels={pinnedItems.map((item) => item.displayLabel)}
            highlightCount={highlights.length}
            hasNotes={noteContent.trim().length > 0}
            askHistory={askHistory}
            onAskHistoryCreated={handleAskHistoryCreated}
            onAskHistoryDeleted={handleAskHistoryDeleted}
            onAskHistoryCleared={handleAskHistoryCleared}
            onAppendToNotes={(markdown) => {
              setNotesOpen(true);
              void appendNoteMarkdown(markdown, '组会汇报讲稿已追加到本篇笔记');
            }}/>
        </React.Suspense>
      )}
      {zenMode && activePaper && (
        <div className="zen-floating-capsule" role="toolbar" aria-label="沉浸阅读快捷栏">
          <span className="zen-capsule-page">
            P.{currentPageNum}/{activePaper.page_count}
          </span>
          <span className="zen-capsule-divider" aria-hidden="true" />
          <button
            type="button"
            className="zen-capsule-btn"
            onClick={handleCycleTheme}
            title="切换阅读主题（素纸 / 暖纸 / 暗夜）"
            aria-label={`切换阅读主题（当前：${
              themePrefs.theme === 'paper' ? '素纸' : themePrefs.theme === 'warm' ? '暖纸' : '暗夜'
            }）`}
          >
            {themePrefs.theme === 'paper' ? (
              <Sun size={12} />
            ) : themePrefs.theme === 'warm' ? (
              <BookOpen size={12} />
            ) : (
              <Moon size={12} />
            )}
            <span>
              {themePrefs.theme === 'paper' ? '素纸' : themePrefs.theme === 'warm' ? '暖纸' : '暗夜'}
            </span>
          </button>
          {fullscreenSupported && (
            <button
              type="button"
              className="zen-capsule-btn"
              onClick={handleToggleBrowserFullscreen}
              title={isBrowserFullscreen ? '退出浏览器全屏' : '切换浏览器真全屏'}
              aria-label={isBrowserFullscreen ? '退出浏览器全屏' : '切换浏览器真全屏'}
            >
              {isBrowserFullscreen ? <Minimize size={12} /> : <Maximize size={12} />}
              <span>{isBrowserFullscreen ? '退全屏' : '全屏'}</span>
            </button>
          )}
          <button
            type="button"
            className="zen-capsule-btn is-exit"
            onClick={exitZenMode}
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
