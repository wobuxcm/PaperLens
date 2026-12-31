import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ActiveView,
  PinnedReferenceItem,
  ReadingTheme,
  ReferenceHoverPayload,
  ThemePrefs,
  ToastKind,
} from '../types/paper';
import {
  loadBilingualPrefs,
  loadThemePrefs,
  persistBilingualPrefs,
  persistThemePrefs,
} from '../utils/storage';

export interface UseReaderUiAndZenOptions {
  hasActivePaper: boolean;
  notify: (kind: ToastKind, title: string, detail?: string) => void;
}

export function useReaderUiAndZen(opts: UseReaderUiAndZenOptions) {
  const { hasActivePaper, notify } = opts;

  const [themePrefs, setThemePrefs] = useState<ThemePrefs>(() => loadThemePrefs());
  const [cropMargins, setCropMargins] = useState<boolean>(() => loadBilingualPrefs().cropMargins);
  const [activeView, setActiveView] = useState<ActiveView>('bilingual');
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

  const [searchOpen, setSearchOpen] = useState(false);
  const [activeRefHover, setActiveRefHover] = useState<ReferenceHoverPayload | null>(null);
  const [pinnedItems, setPinnedItems] = useState<PinnedReferenceItem[]>([]);
  const [pinnedDockOpen, setPinnedDockOpen] = useState(false);

  const appShellRef = useRef<HTMLDivElement | null>(null);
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
  const activeRefHoverRef = useRef(activeRefHover);
  activeRefHoverRef.current = activeRefHover;
  const refHideTimerRef = useRef<number | null>(null);
  const pinnedItemsRef = useRef(pinnedItems);
  pinnedItemsRef.current = pinnedItems;

  const pinnedIds = useMemo(() => new Set(pinnedItems.map((item) => item.id)), [pinnedItems]);

  useEffect(() => {
    return () => {
      if (refHideTimerRef.current !== null) {
        window.clearTimeout(refHideTimerRef.current);
      }
    };
  }, []);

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
    if (!hasActivePaper || zenModeRef.current) {
      return;
    }
    clearZenChromeHideTimer();
    preZenSidebarOpenRef.current = sidebarOpenRef.current;
    setSidebarOpen(false);
    setZenChromeRevealed(false);
    setZenMode(true);
  }, [hasActivePaper, clearZenChromeHideTimer]);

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
      if (
        fromView !== 'bilingual' ||
        (preBilingualSidebarOpenRef.current === null && sidebarOpenRef.current)
      ) {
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

  const closeSidebarOnMobile = useCallback((): void => {
    if (typeof window !== 'undefined' && window.innerWidth <= 1024) {
      setSidebarOpen(false);
    }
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

  const referenceEvents = useMemo(
    () => ({
      hover: handleHoverReference,
      leave: handleLeaveReference,
      click: handleClickReference,
    }),
    [handleHoverReference, handleLeaveReference, handleClickReference],
  );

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

  const handleCloseRefPopover = useCallback((): void => {
    if (refHideTimerRef.current !== null) {
      window.clearTimeout(refHideTimerRef.current);
      refHideTimerRef.current = null;
    }
    setActiveRefHover(null);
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

  const resetUiForPaperChange = useCallback(
    (hasNextPaper: boolean): void => {
      setActiveRefHover(null);
      setSearchOpen(false);
      setPinnedItems([]);
      setPinnedDockOpen(false);
      if (!hasNextPaper) {
        exitZenMode();
        setActiveView('bilingual');
        if (typeof window !== 'undefined' && window.innerWidth > 1024) {
          setSidebarOpen(true);
        }
      }
    },
    [exitZenMode],
  );

  const appShellClassName = [
    'app-shell',
    activeView === 'bilingual' ? 'bilingual-active' : '',
    zenMode ? 'zen-mode' : '',
    zenMode && zenChromeRevealed ? 'zen-chrome-revealed' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return {
    appShellRef,
    appShellClassName,
    themePrefs,
    cropMargins,
    activeView,
    setActiveView,
    activeViewRef,
    sidebarOpen,
    setSidebarOpen,
    zenMode,
    zenChromeRevealed,
    isBrowserFullscreen,
    fullscreenSupported,
    searchOpen,
    setSearchOpen,
    activeRefHover,
    setActiveRefHover,
    pinnedItems,
    pinnedIds,
    pinnedDockOpen,
    setPinnedDockOpen,
    revealZenChrome,
    scheduleHideZenChrome,
    handleToggleBrowserFullscreen,
    exitZenMode,
    handleToggleZenMode,
    applyViewTransitionSidebar,
    handleToggleSidebar,
    closeSidebarOnMobile,
    handleChangeTheme,
    handleToggleDarkPdfInvert,
    handleCycleTheme,
    handleToggleCropMargins,
    handleHoverReference,
    handleLeaveReference,
    handleClickReference,
    referenceEvents,
    handleMouseEnterRefPopover,
    handleMouseLeaveRefPopover,
    handleCloseRefPopover,
    handleTogglePinReference,
    handleRemovePinnedItem,
    handleClearPinnedItems,
    resetUiForPaperChange,
  };
}
