import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import {
  bulkDeleteInkStrokes,
  createInkStrokes,
  deleteInkStroke,
  type InkLayer,
  type InkStrokeBulkDeleteInput,
  type InkStrokeCreateInput,
  type InkStrokeItem,
} from '../research/api';
import { createStrokeId } from '../utils/inkGeometry';
import type { InkActiveTool, InkInputMode } from '../components/InkPageOverlay';
import {
  loadInkToolbarPrefs,
  type InkWidthPreset,
} from '../components/InkFloatingToolbar';
import type { ActiveView, ToastKind } from '../types/paper';
import {
  MAX_INK_HISTORY,
  isTypingElement,
  mergeInkStrokesOrdered,
  persistCreateInkStrokesChunked,
  persistDeleteInkStrokesByIds,
  replaceInkStrokesById,
  toInkCreateInput,
  type InkHistoryEntry,
} from './appHelpers';

export interface UseInkWorkspaceOptions {
  activePaperId: string | undefined;
  activeNoteIdRef: MutableRefObject<string | null>;
  activeView: ActiveView;
  anyModalOpen: boolean;
  notify: (kind: ToastKind, title: string, detail?: string) => void;
}

export function useInkWorkspace(opts: UseInkWorkspaceOptions) {
  const { activePaperId, activeNoteIdRef, activeView, anyModalOpen, notify } = opts;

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

  const resetInkForPaperChange = useCallback((): void => {
    setInkStrokes([]);
    setInkUndoStack([]);
    setInkRedoStack([]);
    setScratchpadOpen(false);
    setShowInkTouchFallbackHint(false);
  }, []);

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
  }, [inkInputMode, inkTool, scratchpadOpen, activePaperId, activeView]);

  const handleToggleInkVisible = useCallback((): void => {
    setInkVisible((prev) => !prev);
  }, []);

  const handleToggleScratchpad = useCallback((): void => {
    setScratchpadOpen((prev) => !prev);
  }, []);

  const handleCreateInkStroke = useCallback(
    (input: InkStrokeCreateInput): void => {
      const paperId = activePaperId;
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
          if (!persisted || activeNoteIdRef.current !== paperId) {
            return;
          }
          setInkStrokes((prev) =>
            prev.map((item) => (item.id === persisted.id ? persisted : item)),
          );
        })
        .catch((err: unknown) => {
          if (activeNoteIdRef.current === paperId) {
            setInkStrokes((prev) => prev.filter((item) => item.id !== strokeId));
            setInkUndoStack((prev) =>
              prev[prev.length - 1] === historyEntry ? prev.slice(0, -1) : prev,
            );
          }
          const msg = err instanceof Error ? err.message : '保存手写笔迹失败';
          notify('error', '保存手写笔迹失败', msg);
        });
    },
    [activePaperId, activeNoteIdRef, enqueueInkWrite, notify],
  );

  const handleDeleteInkStroke = useCallback(
    (strokeId: string): void => {
      const paperId = activePaperId;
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
          if (activeNoteIdRef.current === paperId) {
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
    [activePaperId, activeNoteIdRef, enqueueInkWrite, notify],
  );

  const handleBulkDeleteInkStrokes = useCallback(
    (input: InkStrokeBulkDeleteInput): void => {
      const paperId = activePaperId;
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
          if (activeNoteIdRef.current !== paperId) {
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
          if (activeNoteIdRef.current === paperId) {
            setInkStrokes((prev) => mergeInkStrokesOrdered(prev, removed));
            setInkUndoStack((prev) =>
              prev[prev.length - 1] === historyEntry ? prev.slice(0, -1) : prev,
            );
          }
          const msg = err instanceof Error ? err.message : '清空手写笔迹失败';
          notify('error', '清空手写笔迹失败', msg);
        });
    },
    [activePaperId, activeNoteIdRef, enqueueInkWrite, notify],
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
      const paperId = activePaperId;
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
          if (saved.length === 0 || activeNoteIdRef.current !== paperId) {
            return;
          }
          setInkStrokes((prev) => replaceInkStrokesById(prev, saved));
        })
        .catch((err: unknown) => {
          if (activeNoteIdRef.current === paperId) {
            setInkStrokes((prev) => replaceInkStrokesById(prev, prevStrokes));
            setInkUndoStack((prev) =>
              prev[prev.length - 1] === historyEntry ? prev.slice(0, -1) : prev,
            );
          }
          const msg = err instanceof Error ? err.message : '移动手写笔迹失败';
          notify('error', '移动手写笔迹失败', msg);
        });
    },
    [activePaperId, activeNoteIdRef, enqueueInkWrite, notify],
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
    const paperId = activePaperId;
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
          if (activeNoteIdRef.current === paperId) {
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
        if (activeNoteIdRef.current === paperId) {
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
      if (activeNoteIdRef.current === paperId) {
        const idSet = new Set(entry.strokes.map((s) => s.id));
        setInkStrokes((prev) => prev.filter((s) => !idSet.has(s.id)));
        setInkRedoStack((prev) => (prev[prev.length - 1] === entry ? prev.slice(0, -1) : prev));
        setInkUndoStack((prev) => [...prev, entry]);
      }
      const msg = err instanceof Error ? err.message : '恢复手写笔迹失败';
      notify('error', '恢复手写笔迹失败', msg);
    });
  }, [activePaperId, activeNoteIdRef, enqueueInkWrite, notify]);

  const handleRedoInk = useCallback((): void => {
    const paperId = activePaperId;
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
        if (activeNoteIdRef.current === paperId) {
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
        if (activeNoteIdRef.current === paperId) {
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
        if (activeNoteIdRef.current === paperId) {
          setInkStrokes((prev) => mergeInkStrokesOrdered(prev, entry.strokes));
          setInkUndoStack((prev) => (prev[prev.length - 1] === entry ? prev.slice(0, -1) : prev));
          setInkRedoStack((prev) => [...prev, entry]);
        }
        const msg = err instanceof Error ? err.message : '重做擦除失败';
        notify('error', '重做擦除失败', msg);
      },
    );
  }, [activePaperId, activeNoteIdRef, enqueueInkWrite, notify]);

  // Keyboard Ctrl/Cmd+Z & Ctrl/Cmd+Shift+Z / Ctrl+Y undo/redo while freehand ink or scratchpad is active
  useEffect(() => {
    if (!activePaperId || (inkTool === 'off' && !scratchpadOpen) || anyModalOpen) {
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
  }, [activePaperId, inkTool, scratchpadOpen, anyModalOpen, handleUndoInk, handleRedoInk]);

  return {
    inkStrokes,
    setInkStrokes,
    inkStrokesRef,
    inkTool,
    inkPenColor,
    setInkPenColor,
    inkHighlighterColor,
    setInkHighlighterColor,
    inkWidthPreset,
    setInkWidthPreset,
    inkInputMode,
    penScrollHold,
    setPenScrollHold,
    hasScrolledDuringHoldRef,
    inkStraightenHighlighter,
    setInkStraightenHighlighter,
    inkVisible,
    inkToolbarCollapsed,
    setInkToolbarCollapsed,
    scratchpadOpen,
    setScratchpadOpen,
    canUndoInk: inkUndoStack.length > 0,
    canRedoInk: inkRedoStack.length > 0,
    showInkTouchFallbackHint,
    setShowInkTouchFallbackHint,
    resetInkForPaperChange,
    handleInkToolChange,
    handleInkInputModeChange,
    handleTogglePenScrollLock,
    handlePenScrollGesture,
    handleToggleInkVisible,
    handleToggleScratchpad,
    handleCreateInkStroke,
    handleDeleteInkStroke,
    handleUpdateInkStrokes,
    handleDeleteInkStrokes,
    handleClearInkPage,
    handleClearAllInk,
    handleUndoInk,
    handleRedoInk,
  };
}
