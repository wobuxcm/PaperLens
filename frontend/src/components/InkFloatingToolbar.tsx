import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Eraser,
  Eye,
  EyeOff,
  Hand,
  Highlighter,
  Lasso,
  Move,
  NotebookPen,
  Pen,
  PenTool,
  Redo2,
  Ruler,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import type { InkTool } from '../research/api';
import type { InkActiveTool, InkInputMode } from './InkPageOverlay';

export type InkWidthPreset = 'thin' | 'medium' | 'thick';

export interface InkColorPreset {
  hex: string;
  label: string;
}

export const PEN_COLOR_PRESETS: readonly InkColorPreset[] = [
  { hex: '#1e293b', label: '墨黑' },
  { hex: '#dc2626', label: '批注红' },
  { hex: '#2563eb', label: '公式蓝' },
  { hex: '#16a34a', label: '方法绿' },
] as const;

export const HIGHLIGHTER_COLOR_PRESETS: readonly InkColorPreset[] = [
  { hex: '#facc15', label: '荧光黄' },
  { hex: '#4ade80', label: '荧光绿' },
  { hex: '#60a5fa', label: '荧光蓝' },
  { hex: '#f87171', label: '荧光红' },
] as const;

export const INK_WIDTH_PRESETS: ReadonlyArray<{
  key: InkWidthPreset;
  label: string;
  penWidth: number;
  highlighterWidth: number;
  dotPx: number;
}> = [
  { key: 'thin', label: '细', penWidth: 0.0022, highlighterWidth: 0.014, dotPx: 4 },
  { key: 'medium', label: '中', penWidth: 0.0036, highlighterWidth: 0.022, dotPx: 6.5 },
  { key: 'thick', label: '粗', penWidth: 0.0058, highlighterWidth: 0.032, dotPx: 9.5 },
] as const;

export const PEN_DEFAULT_OPACITY = 1.0;
export const HIGHLIGHTER_DEFAULT_OPACITY = 0.36;

export function resolveInkStrokeStyle(
  tool: InkTool,
  penColor: string,
  highlighterColor: string,
  widthPreset: InkWidthPreset,
): { color: string; width: number; opacity: number } {
  const preset =
    INK_WIDTH_PRESETS.find((item) => item.key === widthPreset) ?? INK_WIDTH_PRESETS[1];
  if (tool === 'highlighter') {
    return {
      color: highlighterColor,
      width: preset ? preset.highlighterWidth : 0.022,
      opacity: HIGHLIGHTER_DEFAULT_OPACITY,
    };
  }
  return {
    color: penColor,
    width: preset ? preset.penWidth : 0.0036,
    opacity: PEN_DEFAULT_OPACITY,
  };
}

export interface InkToolbarPrefs {
  tool: InkActiveTool;
  penColor: string;
  highlighterColor: string;
  widthPreset: InkWidthPreset;
  inputMode: InkInputMode;
  straightenHighlighter: boolean;
  inkVisible: boolean;
  collapsed: boolean;
}

const INK_PREFS_STORAGE_KEY = 'paperlens_ink_toolbar_prefs_v1';

export const DEFAULT_INK_TOOLBAR_PREFS: InkToolbarPrefs = {
  tool: 'off',
  penColor: PEN_COLOR_PRESETS[0]?.hex ?? '#1e293b',
  highlighterColor: HIGHLIGHTER_COLOR_PRESETS[0]?.hex ?? '#facc15',
  widthPreset: 'medium',
  inputMode: 'pen_only',
  straightenHighlighter: true,
  inkVisible: true,
  collapsed: false,
};

function isValidHexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
}

function isValidTool(value: unknown): value is InkActiveTool {
  return (
    value === 'off' ||
    value === 'pen' ||
    value === 'highlighter' ||
    value === 'eraser' ||
    value === 'lasso'
  );
}

function isValidWidthPreset(value: unknown): value is InkWidthPreset {
  return value === 'thin' || value === 'medium' || value === 'thick';
}

function isValidInputMode(value: unknown): value is InkInputMode {
  return value === 'pen_only' || value === 'all_pointers' || value === 'scroll_only';
}

export function loadInkToolbarPrefs(): InkToolbarPrefs {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_INK_TOOLBAR_PREFS };
  }
  try {
    const raw = window.localStorage.getItem(INK_PREFS_STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_INK_TOOLBAR_PREFS };
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return { ...DEFAULT_INK_TOOLBAR_PREFS };
    }
    const rec = parsed as Record<string, unknown>;
    return {
      tool: isValidTool(rec.tool) ? rec.tool : DEFAULT_INK_TOOLBAR_PREFS.tool,
      penColor: isValidHexColor(rec.penColor) ? rec.penColor : DEFAULT_INK_TOOLBAR_PREFS.penColor,
      highlighterColor: isValidHexColor(rec.highlighterColor)
        ? rec.highlighterColor
        : DEFAULT_INK_TOOLBAR_PREFS.highlighterColor,
      widthPreset: isValidWidthPreset(rec.widthPreset)
        ? rec.widthPreset
        : DEFAULT_INK_TOOLBAR_PREFS.widthPreset,
      inputMode: isValidInputMode(rec.inputMode)
        ? rec.inputMode
        : DEFAULT_INK_TOOLBAR_PREFS.inputMode,
      straightenHighlighter:
        typeof rec.straightenHighlighter === 'boolean'
          ? rec.straightenHighlighter
          : DEFAULT_INK_TOOLBAR_PREFS.straightenHighlighter,
      inkVisible:
        typeof rec.inkVisible === 'boolean'
          ? rec.inkVisible
          : DEFAULT_INK_TOOLBAR_PREFS.inkVisible,
      collapsed:
        typeof rec.collapsed === 'boolean' ? rec.collapsed : DEFAULT_INK_TOOLBAR_PREFS.collapsed,
    };
  } catch {
    return { ...DEFAULT_INK_TOOLBAR_PREFS };
  }
}

export function persistInkToolbarPrefs(patch: Partial<InkToolbarPrefs>): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    const next: InkToolbarPrefs = { ...loadInkToolbarPrefs(), ...patch };
    window.localStorage.setItem(INK_PREFS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota or private mode errors cleanly.
  }
}

export interface InkFloatingToolbarProps {
  currentPageNum: number;
  pageStrokeCount: number;
  scratchpadStrokeCount?: number;
  totalPdfStrokeCount?: number;
  totalScratchpadStrokeCount?: number;
  tool: InkActiveTool;
  penColor: string;
  highlighterColor: string;
  widthPreset: InkWidthPreset;
  inputMode: InkInputMode;
  straightenHighlighter: boolean;
  inkVisible: boolean;
  scratchpadOpen: boolean;
  canUndo: boolean;
  canRedo: boolean;
  collapsed?: boolean;
  showTouchFallbackHint?: boolean;
  onToolChange: (tool: InkActiveTool) => void;
  onPenColorChange: (color: string) => void;
  onHighlighterColorChange: (color: string) => void;
  onWidthPresetChange: (preset: InkWidthPreset) => void;
  onInputModeChange: (mode: InkInputMode) => void;
  onStraightenHighlighterChange: (enabled: boolean) => void;
  onToggleInkVisible: () => void;
  onToggleScratchpad: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onClearPage: () => void;
  onClearAllPdf?: () => void;
  onClearAllPaper?: () => void;
  onCollapsedChange?: (collapsed: boolean) => void;
  onDismissTouchFallbackHint?: () => void;
  className?: string;
}

type ClearMenuTarget = 'page' | 'all_pdf' | 'all_paper';

export const InkFloatingToolbar: React.FC<InkFloatingToolbarProps> = ({
  currentPageNum,
  pageStrokeCount,
  scratchpadStrokeCount = 0,
  totalPdfStrokeCount,
  totalScratchpadStrokeCount,
  tool,
  penColor,
  highlighterColor,
  widthPreset,
  inputMode,
  straightenHighlighter,
  inkVisible,
  scratchpadOpen,
  canUndo,
  canRedo,
  collapsed: controlledCollapsed,
  showTouchFallbackHint = false,
  onToolChange,
  onPenColorChange,
  onHighlighterColorChange,
  onWidthPresetChange,
  onInputModeChange,
  onStraightenHighlighterChange,
  onToggleInkVisible,
  onToggleScratchpad,
  onUndo,
  onRedo,
  onClearPage,
  onClearAllPdf,
  onClearAllPaper,
  onCollapsedChange,
  onDismissTouchFallbackHint,
  className,
}) => {
  const [internalCollapsed, setInternalCollapsed] = useState<boolean>(
    () => loadInkToolbarPrefs().collapsed,
  );
  const [clearMenuOpen, setClearMenuOpen] = useState(false);
  const [pendingClearTarget, setPendingClearTarget] = useState<ClearMenuTarget | null>(null);
  const clearWrapRef = useRef<HTMLDivElement | null>(null);

  const isCollapsed = controlledCollapsed ?? internalCollapsed;
  const pdfTotalCount = totalPdfStrokeCount ?? 0;
  const scratchpadTotalCount = totalScratchpadStrokeCount ?? 0;
  const paperTotalCount = pdfTotalCount + scratchpadTotalCount;
  const hasAnyInk = pageStrokeCount > 0 || pdfTotalCount > 0 || scratchpadTotalCount > 0;

  const setCollapsed = (next: boolean): void => {
    setInternalCollapsed(next);
    persistInkToolbarPrefs({ collapsed: next });
    onCollapsedChange?.(next);
  };

  // Persist preference changes automatically so user settings survive reload.
  useEffect(() => {
    persistInkToolbarPrefs({
      tool,
      penColor,
      highlighterColor,
      widthPreset,
      inputMode,
      straightenHighlighter,
      inkVisible,
    });
  }, [tool, penColor, highlighterColor, widthPreset, inputMode, straightenHighlighter, inkVisible]);

  // Reset pending clear menu when page changes, toolbar collapses, or no strokes remain.
  useEffect(() => {
    setPendingClearTarget(null);
    if (!hasAnyInk || isCollapsed) {
      setClearMenuOpen(false);
    }
  }, [currentPageNum, hasAnyInk, isCollapsed]);

  useEffect(() => {
    if (!pendingClearTarget) {
      return;
    }
    const timer = window.setTimeout(() => setPendingClearTarget(null), 3500);
    return () => window.clearTimeout(timer);
  }, [pendingClearTarget]);

  useEffect(() => {
    if (!clearMenuOpen) {
      return;
    }
    const handlePointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (clearWrapRef.current && target instanceof Node && !clearWrapRef.current.contains(target)) {
        setClearMenuOpen(false);
        setPendingClearTarget(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setClearMenuOpen(false);
        setPendingClearTarget(null);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [clearMenuOpen]);

  const isScrollOnly = inputMode === 'scroll_only';

  const toggleTool = (nextTool: Exclude<InkActiveTool, 'off'>): void => {
    if (isScrollOnly) {
      // Clicking a writing tool while in scroll_only resumes writing with that tool directly.
      onToolChange(nextTool);
      return;
    }
    onToolChange(tool === nextTool ? 'off' : nextTool);
  };

  const activeColorPresets =
    tool === 'highlighter' ? HIGHLIGHTER_COLOR_PRESETS : PEN_COLOR_PRESETS;
  const activeColor = tool === 'highlighter' ? highlighterColor : penColor;
  const handleSelectColor = (hex: string): void => {
    if (tool === 'highlighter') {
      onHighlighterColorChange(hex);
      if (isScrollOnly) {
        onToolChange('highlighter');
      }
    } else {
      onPenColorChange(hex);
      if (isScrollOnly || tool === 'off' || tool === 'eraser' || tool === 'lasso') {
        onToolChange('pen');
      }
    }
  };

  const handleClearMenuToggle = (): void => {
    if (!hasAnyInk) {
      return;
    }
    setClearMenuOpen((prev) => {
      if (prev) {
        setPendingClearTarget(null);
      }
      return !prev;
    });
  };

  const handleClearMenuAction = (target: ClearMenuTarget): void => {
    if (target === 'page' && pageStrokeCount <= 0) {
      return;
    }
    if (target === 'all_pdf' && (pdfTotalCount <= 0 || !onClearAllPdf)) {
      return;
    }
    if (target === 'all_paper' && (scratchpadTotalCount <= 0 || !onClearAllPaper)) {
      return;
    }
    if (pendingClearTarget !== target) {
      setPendingClearTarget(target);
      return;
    }
    setPendingClearTarget(null);
    setClearMenuOpen(false);
    if (target === 'page') {
      onClearPage();
      return;
    }
    if (target === 'all_pdf') {
      onClearAllPdf?.();
      return;
    }
    onClearAllPaper?.();
  };

  const showStyleRow = (tool === 'pen' || tool === 'highlighter') && !isScrollOnly;
  const activeToolLabel = isScrollOnly
    ? '纯滑'
    : tool === 'pen'
      ? '钢笔'
      : tool === 'highlighter'
        ? '荧光笔'
        : tool === 'eraser'
          ? '橡皮'
          : tool === 'lasso'
            ? '套索'
            : '手写';

  return (
    <div
      className={`pl-ink-dock-wrap ${isCollapsed ? 'is-collapsed' : 'is-expanded'} ${className ?? ''}`}
      data-no-canvas-pointer="true"
      data-no-longpress="true"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      {showTouchFallbackHint && inputMode === 'pen_only' && (
        <div className="pl-ink-fallback-banner" role="status">
          <button
            type="button"
            className="pl-ink-fallback-action"
            onClick={() => {
              onInputModeChange('all_pointers');
              onDismissTouchFallbackHint?.();
            }}
          >
            第三方触控笔无法落笔？点此切为「通用笔 / 手指可写」
          </button>
          {onDismissTouchFallbackHint && (
            <button
              type="button"
              className="pl-ink-fallback-close"
              onClick={onDismissTouchFallbackHint}
              aria-label="关闭提示"
            >
              <X size={13} />
            </button>
          )}
        </div>
      )}

      {isCollapsed ? (
        <div className="pl-ink-dock-fab-group">
          <button
            type="button"
            className={`pl-ink-dock-fab ${
              isScrollOnly ? 'is-scroll-only' : tool !== 'off' ? 'is-active' : ''
            }`}
            onClick={() => setCollapsed(false)}
            title="展开手写批注工具栏"
            aria-label="展开手写批注工具栏"
          >
            {isScrollOnly ? <Move size={15} /> : <Pen size={15} />}
            <span>{activeToolLabel}</span>
            {!isScrollOnly && tool !== 'off' && (
              <span
                className="pl-ink-fab-swatch"
                style={{ background: tool === 'highlighter' ? highlighterColor : penColor }}
              />
            )}
            <ChevronUp size={14} />
          </button>
          <button
            type="button"
            className={`pl-ink-dock-fab is-scratchpad ${scratchpadOpen ? 'is-active' : ''}`}
            onClick={onToggleScratchpad}
            title="推公式草稿纸"
            aria-label="切换推公式草稿纸"
          >
            <NotebookPen size={15} />
            <span>草稿纸</span>
            {scratchpadStrokeCount > 0 && (
              <span className="pl-ink-badge">{scratchpadStrokeCount}</span>
            )}
          </button>
        </div>
      ) : (
        <div className="pl-ink-dock" role="toolbar" aria-label="手写批注工具栏">
          <div className="pl-ink-dock-row">
            <button
              type="button"
              className={`pl-ink-dock-btn ${
                tool === 'pen' ? (isScrollOnly ? 'is-paused' : 'is-active') : ''
              }`}
              aria-pressed={tool === 'pen' && !isScrollOnly}
              onClick={() => toggleTool('pen')}
              title={
                isScrollOnly
                  ? '钢笔（点击自动退出纯滑并恢复钢笔书写）'
                  : '钢笔批注（再次点击退出书写）'
              }
            >
              <Pen size={15} />
              <span className="pl-ink-btn-label">钢笔</span>
            </button>

            <button
              type="button"
              className={`pl-ink-dock-btn ${
                tool === 'highlighter' ? (isScrollOnly ? 'is-paused' : 'is-active') : ''
              }`}
              aria-pressed={tool === 'highlighter' && !isScrollOnly}
              onClick={() => toggleTool('highlighter')}
              title={
                isScrollOnly
                  ? '荧光笔（点击自动退出纯滑并恢复荧光笔）'
                  : '自由荧光笔（支持水平自动拉直）'
              }
            >
              <Highlighter size={15} />
              <span className="pl-ink-btn-label">荧光笔</span>
            </button>

            <button
              type="button"
              className={`pl-ink-dock-btn ${
                tool === 'eraser' ? (isScrollOnly ? 'is-paused' : 'is-active') : ''
              }`}
              aria-pressed={tool === 'eraser' && !isScrollOnly}
              onClick={() => toggleTool('eraser')}
              title={
                isScrollOnly
                  ? '橡皮（点击自动退出纯滑并启用橡皮）'
                  : '笔画橡皮（划过即擦除整笔）'
              }
            >
              <Eraser size={15} />
              <span className="pl-ink-btn-label">橡皮</span>
            </button>

            <button
              type="button"
              className={`pl-ink-dock-btn ${
                tool === 'lasso' ? (isScrollOnly ? 'is-paused' : 'is-active') : ''
              }`}
              aria-pressed={tool === 'lasso' && !isScrollOnly}
              onClick={() => toggleTool('lasso')}
              title={
                isScrollOnly
                  ? '圈问（点击自动退出纯滑并启用套索）'
                  : '套索圈选：直接把论文区域与手写笔迹带入 AI 对话或记入笔记'
              }
            >
              <Lasso size={15} />
              <span className="pl-ink-btn-label">圈问</span>
            </button>

            <span className="pl-ink-divider" aria-hidden="true" />

            <button
              type="button"
              className="pl-ink-dock-btn is-icon-only"
              disabled={!canUndo}
              onClick={onUndo}
              title="撤销上一笔"
              aria-label="撤销"
            >
              <Undo2 size={15} />
            </button>

            <button
              type="button"
              className="pl-ink-dock-btn is-icon-only"
              disabled={!canRedo}
              onClick={onRedo}
              title="重做"
              aria-label="重做"
            >
              <Redo2 size={15} />
            </button>

            <button
              type="button"
              className={`pl-ink-dock-btn is-icon-only ${!inkVisible ? 'is-muted-active' : ''}`}
              aria-pressed={!inkVisible}
              onClick={onToggleInkVisible}
              title={inkVisible ? '隐藏全部手写墨迹' : '显示手写墨迹'}
              aria-label={inkVisible ? '隐藏墨迹' : '显示墨迹'}
            >
              {inkVisible ? <Eye size={15} /> : <EyeOff size={15} />}
            </button>

            <div className="pl-ink-clear-wrap" ref={clearWrapRef}>
              <button
                type="button"
                className={`pl-ink-dock-btn is-icon-only ${clearMenuOpen ? 'is-danger-active' : ''}`}
                disabled={!hasAnyInk}
                aria-expanded={clearMenuOpen}
                aria-haspopup="menu"
                onClick={handleClearMenuToggle}
                title={hasAnyInk ? '清空手写墨迹选项' : '当前暂无可清空的笔迹'}
                aria-label="清空手写墨迹"
              >
                <Trash2 size={14} />
              </button>

              {clearMenuOpen && (
                <div className="pl-ink-clear-menu" role="menu" aria-label="清空手写墨迹选项">
                  <button
                    type="button"
                    role="menuitem"
                    className={`pl-ink-clear-menu-item ${
                      pendingClearTarget === 'page' ? 'is-confirm' : ''
                    }`}
                    disabled={pageStrokeCount <= 0}
                    onClick={() => handleClearMenuAction('page')}
                  >
                    <span className="pl-ink-clear-menu-item-label">
                      {pendingClearTarget === 'page'
                        ? `再次点击确认清 P.${currentPageNum}`
                        : `清空当前页 P.${currentPageNum}`}
                    </span>
                    <span className="pl-ink-clear-menu-badge">{pageStrokeCount}</span>
                  </button>

                  {onClearAllPdf && (
                    <button
                      type="button"
                      role="menuitem"
                      className={`pl-ink-clear-menu-item is-danger ${
                        pendingClearTarget === 'all_pdf' ? 'is-confirm' : ''
                      }`}
                      disabled={pdfTotalCount <= 0}
                      onClick={() => handleClearMenuAction('all_pdf')}
                    >
                      <span className="pl-ink-clear-menu-item-label">
                        {pendingClearTarget === 'all_pdf'
                          ? `再次点击确认清空整篇 (${pdfTotalCount})`
                          : '清空整篇 PDF 笔迹'}
                      </span>
                      <span className="pl-ink-clear-menu-badge">{pdfTotalCount}</span>
                    </button>
                  )}

                  {onClearAllPaper && scratchpadTotalCount > 0 && (
                    <button
                      type="button"
                      role="menuitem"
                      className={`pl-ink-clear-menu-item is-danger ${
                        pendingClearTarget === 'all_paper' ? 'is-confirm' : ''
                      }`}
                      onClick={() => handleClearMenuAction('all_paper')}
                    >
                      <span className="pl-ink-clear-menu-item-label">
                        {pendingClearTarget === 'all_paper'
                          ? `再次点击确认清空全部 (${paperTotalCount})`
                          : `清空整篇（含草稿纸）`}
                      </span>
                      <span className="pl-ink-clear-menu-badge">共 {paperTotalCount} 笔</span>
                    </button>
                  )}

                  <div className="pl-ink-clear-menu-hint">清空后可点击撤销恢复</div>
                </div>
              )}
            </div>

            <span className="pl-ink-divider" aria-hidden="true" />

            <div
              className="pl-ink-mode-segment"
              role="radiogroup"
              aria-label="触控笔与滑动输入模式"
              data-ink-mode-segment="true"
            >
              <button
                type="button"
                role="radio"
                aria-checked={inputMode === 'pen_only'}
                className={`pl-ink-mode-seg-btn ${inputMode === 'pen_only' ? 'is-active' : ''}`}
                onClick={() => onInputModeChange('pen_only')}
                title="笔写指滚：触控笔书写，手指原生滚动与双指缩放（配备侧边按住笔滑浮钮）"
                data-ink-mode="pen_only"
              >
                <PenTool size={13} />
                <span className="pl-ink-mode-full">笔写指滚</span>
                <span className="pl-ink-mode-short">笔写</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={inputMode === 'scroll_only'}
                className={`pl-ink-mode-seg-btn is-scroll ${
                  inputMode === 'scroll_only' ? 'is-active' : ''
                }`}
                onClick={() => onInputModeChange('scroll_only')}
                title="纯滑：触控笔与手指均直接滑动，不落笔且保留笔迹与点击联动"
                data-ink-mode="scroll_only"
              >
                <Move size={13} />
                <span>纯滑</span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={inputMode === 'all_pointers'}
                className={`pl-ink-mode-seg-btn is-amber ${
                  inputMode === 'all_pointers' ? 'is-active' : ''
                }`}
                onClick={() => onInputModeChange('all_pointers')}
                title="通用笔：被动电容笔与手指均可书写，双指缩放"
                data-ink-mode="all_pointers"
              >
                <Hand size={13} />
                <span className="pl-ink-mode-full">通用笔</span>
                <span className="pl-ink-mode-short">通用</span>
              </button>
            </div>

            <button
              type="button"
              className={`pl-ink-dock-btn is-scratchpad-btn ${scratchpadOpen ? 'is-active' : ''}`}
              aria-pressed={scratchpadOpen}
              onClick={onToggleScratchpad}
              title={`打开/关闭第 ${currentPageNum} 页推公式草稿纸`}
            >
              <NotebookPen size={14} />
              <span>草稿纸</span>
              {scratchpadStrokeCount > 0 && (
                <span className="pl-ink-badge">{scratchpadStrokeCount}</span>
              )}
            </button>

            <button
              type="button"
              className="pl-ink-dock-btn is-icon-only"
              onClick={() => setCollapsed(true)}
              title="折叠手写工具栏"
              aria-label="折叠手写工具栏"
            >
              <ChevronDown size={15} />
            </button>
          </div>

          {showStyleRow && (
            <div className="pl-ink-dock-subrow">
              <div className="pl-ink-palette" role="radiogroup" aria-label="墨水颜色">
                {activeColorPresets.map((preset) => (
                  <button
                    key={preset.hex}
                    type="button"
                    role="radio"
                    aria-checked={activeColor.toLowerCase() === preset.hex.toLowerCase()}
                    className={`pl-ink-color-dot ${
                      activeColor.toLowerCase() === preset.hex.toLowerCase() ? 'is-selected' : ''
                    } ${tool === 'highlighter' ? 'is-highlighter' : ''}`}
                    style={{ '--pl-swatch': preset.hex } as React.CSSProperties}
                    onClick={() => handleSelectColor(preset.hex)}
                    title={preset.label}
                    aria-label={preset.label}
                  />
                ))}
              </div>

              <span className="pl-ink-divider" aria-hidden="true" />

              <div className="pl-ink-widths" role="radiogroup" aria-label="笔迹粗细">
                {INK_WIDTH_PRESETS.map((preset) => (
                  <button
                    key={preset.key}
                    type="button"
                    role="radio"
                    aria-checked={widthPreset === preset.key}
                    className={`pl-ink-width-btn ${widthPreset === preset.key ? 'is-selected' : ''}`}
                    onClick={() => onWidthPresetChange(preset.key)}
                    title={`粗细：${preset.label}`}
                    aria-label={`粗细 ${preset.label}`}
                  >
                    <span
                      className="pl-ink-width-dot"
                      style={{ width: preset.dotPx, height: preset.dotPx }}
                    />
                    <span>{preset.label}</span>
                  </button>
                ))}
              </div>

              {tool === 'highlighter' && (
                <>
                  <span className="pl-ink-divider" aria-hidden="true" />
                  <button
                    type="button"
                    className={`pl-ink-chip-btn ${straightenHighlighter ? 'is-active' : ''}`}
                    aria-pressed={straightenHighlighter}
                    onClick={() => onStraightenHighlighterChange(!straightenHighlighter)}
                    title="水平划过时自动拉直为整齐荧光条"
                  >
                    <Ruler size={13} />
                    <span>拉直</span>
                  </button>
                </>
              )}

              <button
                type="button"
                className="pl-ink-exit-btn"
                onClick={() => onToolChange('off')}
                title="退出书写，恢复点击选中与长按速记"
              >
                完成
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
