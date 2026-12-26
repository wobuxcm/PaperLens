import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookmarkPlus,
  Eraser,
  Grid2x2,
  Grip,
  Hand,
  Highlighter,
  Pen,
  PenTool,
  Redo2,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import type { InkStrokeCreateInput, InkStrokeItem } from '../research/api';
import { compositeCanvasWithInk, computeStrokesUnionBox } from '../utils/inkGeometry';
import {
  HIGHLIGHTER_COLOR_PRESETS,
  INK_WIDTH_PRESETS,
  PEN_COLOR_PRESETS,
  resolveInkStrokeStyle,
  type InkWidthPreset,
} from './InkFloatingToolbar';
import { InkPageOverlay, type InkInputMode } from './InkPageOverlay';

export type ScratchpadPattern = 'dots' | 'grid' | 'blank';
type ScratchpadLocalTool = 'pen' | 'highlighter' | 'eraser';

const SCRATCHPAD_PATTERN_KEY = 'paperlens_scratchpad_pattern_v1';

export function loadScratchpadPattern(): ScratchpadPattern {
  if (typeof window === 'undefined') {
    return 'dots';
  }
  try {
    const raw = window.localStorage.getItem(SCRATCHPAD_PATTERN_KEY);
    if (raw === 'dots' || raw === 'grid' || raw === 'blank') {
      return raw;
    }
    return 'dots';
  } catch {
    return 'dots';
  }
}

export function persistScratchpadPattern(pattern: ScratchpadPattern): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(SCRATCHPAD_PATTERN_KEY, pattern);
  } catch {
    // Ignore storage errors cleanly.
  }
}

export interface PageScratchpadPanelProps {
  paperId: string;
  pageNum: number;
  strokes: InkStrokeItem[];
  inputMode: InkInputMode;
  penColor?: string;
  highlighterColor?: string;
  widthPreset?: InkWidthPreset;
  straightenHighlighter?: boolean;
  canUndo?: boolean;
  canRedo?: boolean;
  variant?: 'embedded' | 'drawer';
  onCommitStroke: (stroke: InkStrokeCreateInput) => void;
  onDeleteStroke: (strokeId: string) => void;
  onClearPage: (pageNum: number) => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onInputModeChange?: (mode: InkInputMode) => void;
  onAskScratchpad: (pageNum: number, dataUrl: string) => void;
  onSaveScratchpadToNote: (pageNum: number, dataUrl: string) => void;
  onClose?: () => void;
  className?: string;
}

export const PageScratchpadPanel: React.FC<PageScratchpadPanelProps> = ({
  paperId,
  pageNum,
  strokes,
  inputMode,
  penColor: propPenColor,
  highlighterColor: propHighlighterColor,
  widthPreset: propWidthPreset,
  straightenHighlighter = true,
  canUndo = false,
  canRedo = false,
  variant = 'embedded',
  onCommitStroke,
  onDeleteStroke,
  onClearPage,
  onUndo,
  onRedo,
  onInputModeChange,
  onAskScratchpad,
  onSaveScratchpadToNote,
  onClose,
  className,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [pattern, setPattern] = useState<ScratchpadPattern>(() => loadScratchpadPattern());
  const [localTool, setLocalTool] = useState<ScratchpadLocalTool>('pen');
  const [localPenColor, setLocalPenColor] = useState<string>(
    propPenColor ?? PEN_COLOR_PRESETS[0]?.hex ?? '#1e293b',
  );
  const [localHlColor, setLocalHlColor] = useState<string>(
    propHighlighterColor ?? HIGHLIGHTER_COLOR_PRESETS[0]?.hex ?? '#facc15',
  );
  const [localWidthPreset, setLocalWidthPreset] = useState<InkWidthPreset>(
    propWidthPreset ?? 'medium',
  );
  const [confirmClear, setConfirmClear] = useState(false);
  const [showFallbackBanner, setShowFallbackBanner] = useState(false);

  // Sync external color/width updates when user picks a color in the main toolbar.
  useEffect(() => {
    if (propPenColor) {
      setLocalPenColor(propPenColor);
    }
  }, [propPenColor]);

  useEffect(() => {
    if (propHighlighterColor) {
      setLocalHlColor(propHighlighterColor);
    }
  }, [propHighlighterColor]);

  useEffect(() => {
    if (propWidthPreset) {
      setLocalWidthPreset(propWidthPreset);
    }
  }, [propWidthPreset]);

  const pageStrokes = useMemo(
    () => strokes.filter((s) => s.layer === 'scratchpad' && s.page_num === pageNum),
    [strokes, pageNum],
  );

  useEffect(() => {
    setConfirmClear(false);
  }, [pageNum, pageStrokes.length]);

  useEffect(() => {
    if (!confirmClear) return;
    const timer = window.setTimeout(() => setConfirmClear(false), 3500);
    return () => window.clearTimeout(timer);
  }, [confirmClear]);

  useEffect(() => {
    if (inputMode === 'all_pointers') {
      setShowFallbackBanner(false);
    }
  }, [inputMode]);

  const handlePatternChange = (next: ScratchpadPattern): void => {
    setPattern(next);
    persistScratchpadPattern(next);
  };

  const buildScratchpadDataUrl = useCallback((): string | null => {
    if (pageStrokes.length === 0) {
      return null;
    }
    const rect = stageRef.current?.getBoundingClientRect();
    const pageWidthPx = rect && rect.width > 100 ? Math.round(rect.width * 2) : 1000;
    const pageHeightPx = rect && rect.height > 100 ? Math.round(rect.height * 2) : 1280;
    const cropBox = computeStrokesUnionBox(pageStrokes, 0.06, 0.42);
    return compositeCanvasWithInk(null, pageStrokes, cropBox, {
      background: '#ffffff',
      pattern,
      pageWidthPx,
      pageHeightPx,
      maxDimension: 1280,
    });
  }, [pageStrokes, pattern]);

  const handleAsk = (): void => {
    const dataUrl = buildScratchpadDataUrl();
    if (!dataUrl) return;
    onAskScratchpad(pageNum, dataUrl);
  };

  const handleSaveToNote = (): void => {
    const dataUrl = buildScratchpadDataUrl();
    if (!dataUrl) return;
    onSaveScratchpadToNote(pageNum, dataUrl);
  };

  const handleClear = (): void => {
    if (pageStrokes.length === 0) return;
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    setConfirmClear(false);
    onClearPage(pageNum);
  };

  const activeStyle = resolveInkStrokeStyle(
    localTool === 'highlighter' ? 'highlighter' : 'pen',
    localPenColor,
    localHlColor,
    localWidthPreset,
  );
  const colorPresets =
    localTool === 'highlighter' ? HIGHLIGHTER_COLOR_PRESETS : PEN_COLOR_PRESETS;
  const activeColor = localTool === 'highlighter' ? localHlColor : localPenColor;

  const hasStrokes = pageStrokes.length > 0;

  return (
    <section
      className={`pl-scratchpad-panel is-${variant} ${className ?? ''}`}
      aria-label={`第 ${pageNum} 页推公式草稿纸`}
      data-no-canvas-pointer="true"
      data-no-longpress="true"
    >
      <header className="pl-scratchpad-header">
        <div className="pl-scratchpad-title-group">
          <span className="pl-scratchpad-page-pill">P.{pageNum}</span>
          <strong className="pl-scratchpad-title">推公式草稿纸</strong>
          <span className="pl-scratchpad-count">{pageStrokes.length} 笔</span>
        </div>

        <div className="pl-scratchpad-actions">
          <button
            type="button"
            className="pl-scratchpad-action-btn is-primary"
            disabled={!hasStrokes}
            onClick={handleAsk}
            title="将本页草稿导出为高清白底图并交给 AI 识别公式 / 转为 LaTeX"
          >
            <Sparkles size={13} />
            <span>草稿问 AI / 转 LaTeX</span>
          </button>

          <button
            type="button"
            className="pl-scratchpad-action-btn"
            disabled={!hasStrokes}
            onClick={handleSaveToNote}
            title="将本页推导草稿记入当前论文笔记"
          >
            <BookmarkPlus size={13} />
            <span>截图入笔记</span>
          </button>

          <button
            type="button"
            className={`pl-scratchpad-action-btn ${confirmClear ? 'is-danger-confirm' : ''}`}
            disabled={!hasStrokes}
            onClick={handleClear}
            title={confirmClear ? '再次点击确认清空本页草稿' : '清空本页草稿'}
          >
            <Trash2 size={13} />
            <span>{confirmClear ? '确认清空?' : '清空本页草稿'}</span>
          </button>

          {onClose && (
            <button
              type="button"
              className="pl-scratchpad-close-btn"
              onClick={onClose}
              aria-label="关闭草稿纸"
              title="关闭草稿纸"
            >
              <X size={15} />
            </button>
          )}
        </div>
      </header>

      <div className="pl-scratchpad-subbar">
        <div className="pl-scratchpad-toolgroup" role="toolbar" aria-label="草稿纸画笔工具">
          <button
            type="button"
            className={`pl-scratchpad-mini-btn ${localTool === 'pen' ? 'is-active' : ''}`}
            aria-pressed={localTool === 'pen'}
            onClick={() => setLocalTool('pen')}
            title="钢笔"
          >
            <Pen size={13} />
          </button>
          <button
            type="button"
            className={`pl-scratchpad-mini-btn ${localTool === 'highlighter' ? 'is-active' : ''}`}
            aria-pressed={localTool === 'highlighter'}
            onClick={() => setLocalTool('highlighter')}
            title="荧光笔"
          >
            <Highlighter size={13} />
          </button>
          <button
            type="button"
            className={`pl-scratchpad-mini-btn ${localTool === 'eraser' ? 'is-active' : ''}`}
            aria-pressed={localTool === 'eraser'}
            onClick={() => setLocalTool('eraser')}
            title="笔画橡皮"
          >
            <Eraser size={13} />
          </button>

          <span className="pl-ink-divider" aria-hidden="true" />

          {localTool !== 'eraser' && (
            <>
              <div className="pl-ink-palette is-compact">
                {colorPresets.map((preset) => (
                  <button
                    key={preset.hex}
                    type="button"
                    className={`pl-ink-color-dot is-sm ${
                      activeColor.toLowerCase() === preset.hex.toLowerCase() ? 'is-selected' : ''
                    } ${localTool === 'highlighter' ? 'is-highlighter' : ''}`}
                    style={{ '--pl-swatch': preset.hex } as React.CSSProperties}
                    onClick={() => {
                      if (localTool === 'highlighter') {
                        setLocalHlColor(preset.hex);
                      } else {
                        setLocalPenColor(preset.hex);
                      }
                    }}
                    title={preset.label}
                    aria-label={preset.label}
                  />
                ))}
              </div>

              <div className="pl-ink-widths is-compact">
                {INK_WIDTH_PRESETS.map((preset) => (
                  <button
                    key={preset.key}
                    type="button"
                    className={`pl-ink-width-btn is-sm ${
                      localWidthPreset === preset.key ? 'is-selected' : ''
                    }`}
                    onClick={() => setLocalWidthPreset(preset.key)}
                    title={`粗细：${preset.label}`}
                    aria-label={`粗细 ${preset.label}`}
                  >
                    <span
                      className="pl-ink-width-dot"
                      style={{ width: preset.dotPx, height: preset.dotPx }}
                    />
                  </button>
                ))}
              </div>

              <span className="pl-ink-divider" aria-hidden="true" />
            </>
          )}

          {onUndo && (
            <button
              type="button"
              className="pl-scratchpad-mini-btn"
              disabled={!canUndo}
              onClick={onUndo}
              title="撤销"
              aria-label="撤销"
            >
              <Undo2 size={13} />
            </button>
          )}
          {onRedo && (
            <button
              type="button"
              className="pl-scratchpad-mini-btn"
              disabled={!canRedo}
              onClick={onRedo}
              title="重做"
              aria-label="重做"
            >
              <Redo2 size={13} />
            </button>
          )}
        </div>

        <div className="pl-scratchpad-right-controls">
          {onInputModeChange && (
            <button
              type="button"
              className={`pl-scratchpad-mode-btn ${inputMode === 'all_pointers' ? 'is-amber' : ''}`}
              onClick={() =>
                onInputModeChange(inputMode === 'pen_only' ? 'all_pointers' : 'pen_only')
              }
              title={
                inputMode === 'pen_only'
                  ? '笔写指滚：触控笔书写，手指滑动'
                  : '通用笔：手指或被动电容笔均可书写'
              }
            >
              {inputMode === 'pen_only' ? <PenTool size={12} /> : <Hand size={12} />}
              <span>{inputMode === 'pen_only' ? '笔写' : '通用笔'}</span>
            </button>
          )}

          <div className="pl-scratchpad-pattern-group" role="radiogroup" aria-label="草稿纸底纹">
            <button
              type="button"
              role="radio"
              aria-checked={pattern === 'dots'}
              className={`pl-scratchpad-pattern-btn ${pattern === 'dots' ? 'is-active' : ''}`}
              onClick={() => handlePatternChange('dots')}
              title="点阵底纹"
            >
              <Grip size={12} />
              <span>点阵</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={pattern === 'grid'}
              className={`pl-scratchpad-pattern-btn ${pattern === 'grid' ? 'is-active' : ''}`}
              onClick={() => handlePatternChange('grid')}
              title="方格底纹"
            >
              <Grid2x2 size={12} />
              <span>方格</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={pattern === 'blank'}
              className={`pl-scratchpad-pattern-btn ${pattern === 'blank' ? 'is-active' : ''}`}
              onClick={() => handlePatternChange('blank')}
              title="空白底纹"
            >
              <Square size={12} />
              <span>空白</span>
            </button>
          </div>
        </div>
      </div>

      {showFallbackBanner && inputMode === 'pen_only' && onInputModeChange && (
        <div className="pl-scratchpad-fallback-bar" role="status">
          <button
            type="button"
            className="pl-ink-fallback-action"
            onClick={() => {
              onInputModeChange('all_pointers');
              setShowFallbackBanner(false);
            }}
          >
            第三方触控笔无法落笔？点此切为「通用笔 / 手指可写」
          </button>
          <button
            type="button"
            className="pl-ink-fallback-close"
            onClick={() => setShowFallbackBanner(false)}
            aria-label="关闭提示"
          >
            <X size={13} />
          </button>
        </div>
      )}

      <div className="pl-scratchpad-canvas-wrap">
        <div ref={stageRef} className={`pl-scratchpad-stage is-pattern-${pattern}`}>
          {!hasStrokes && (
            <div className="pl-scratchpad-empty-hint" aria-hidden="true">
              <span>第 P.{pageNum} 页推公式草稿纸</span>
              <small>直接手写推导过程，自动按页保存 · 支持一键转 LaTeX 问 AI</small>
            </div>
          )}

          <InkPageOverlay
            paperId={paperId}
            pageNum={pageNum}
            layer="scratchpad"
            strokes={pageStrokes}
            tool={localTool}
            color={activeStyle.color}
            width={activeStyle.width}
            opacity={activeStyle.opacity}
            inputMode={inputMode}
            straightenHighlighter={straightenHighlighter}
            scratchpadPattern={pattern}
            visible
            onCommitStroke={onCommitStroke}
            onDeleteStroke={onDeleteStroke}
            onTouchFallbackHint={() => setShowFallbackBanner(true)}
          />
        </div>
      </div>
    </section>
  );
};
