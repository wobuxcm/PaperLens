import { useEffect, type Dispatch, type SetStateAction } from 'react';
import type { ToolTarget } from '../research/api';
import type {
  PaperSummary,
  QuickNoteDraft,
  ReferenceHoverPayload,
} from '../types/paper';
import { isTypingElement } from './appHelpers';

export interface UseReaderShortcutsOptions {
  activePaper: PaperSummary | null;
  activeRefHover: ReferenceHoverPayload | null;
  setActiveRefHover: Dispatch<SetStateAction<ReferenceHoverPayload | null>>;
  currentPageNum: number;
  searchOpen: boolean;
  setSearchOpen: Dispatch<SetStateAction<boolean>>;
  zenMode: boolean;
  translationModalOpen: boolean;
  setTranslationModalOpen: Dispatch<SetStateAction<boolean>>;
  glossaryModalOpen: boolean;
  setGlossaryModalOpen: Dispatch<SetStateAction<boolean>>;
  apiSettingsModalOpen: boolean;
  setApiSettingsModalOpen: Dispatch<SetStateAction<boolean>>;
  ipadModalOpen: boolean;
  setIpadModalOpen: Dispatch<SetStateAction<boolean>>;
  zoteroGuideOpen: boolean;
  setZoteroGuideOpen: Dispatch<SetStateAction<boolean>>;
  zoteroSyncModalOpen: boolean;
  setZoteroSyncModalOpen: Dispatch<SetStateAction<boolean>>;
  quickNoteDraft: QuickNoteDraft | null;
  setQuickNoteDraft: Dispatch<SetStateAction<QuickNoteDraft | null>>;
  tool: ToolTarget | null;
  setTool: Dispatch<SetStateAction<ToolTarget | null>>;
  editingPaper: PaperSummary | null;
  symbolsOpen: boolean;
  setSymbolsOpen: Dispatch<SetStateAction<boolean>>;
  setNotesOpen: Dispatch<SetStateAction<boolean>>;
  handleJumpToPage: (pageNum: number, blockId?: string | null) => void;
  handleToggleCropMargins: () => void;
  exitZenMode: () => void;
  handleToggleZenMode: () => void;
}

export function useReaderShortcuts(opts: UseReaderShortcutsOptions): void {
  const {
    activePaper,
    activeRefHover,
    setActiveRefHover,
    currentPageNum,
    searchOpen,
    setSearchOpen,
    zenMode,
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
    quickNoteDraft,
    setQuickNoteDraft,
    tool,
    setTool,
    editingPaper,
    symbolsOpen,
    setSymbolsOpen,
    setNotesOpen,
    handleJumpToPage,
    handleToggleCropMargins,
    exitZenMode,
    handleToggleZenMode,
  } = opts;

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

      if (lowerKey === 'c' && !e.repeat && activePaper) {
        e.preventDefault();
        handleToggleCropMargins();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    activePaper,
    activeRefHover,
    setActiveRefHover,
    currentPageNum,
    searchOpen,
    setSearchOpen,
    zenMode,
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
    quickNoteDraft,
    setQuickNoteDraft,
    tool,
    setTool,
    editingPaper,
    symbolsOpen,
    setSymbolsOpen,
    setNotesOpen,
    handleJumpToPage,
    handleToggleCropMargins,
    exitZenMode,
    handleToggleZenMode,
  ]);
}
