import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
  BookmarkPlus,
  Eraser,
  Expand,
  Focus,
  Grid2x2,
  Grip,
  Hand,
  Highlighter,
  Lasso,
  Minimize2,
  Move,
  Pen,
  PenTool,
  Redo2,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { Box, InkPoint, InkStrokeCreateInput, InkStrokeItem, InkTool } from '../research/api';
import {
  buildStrokeSvgPath,
  clamp01,
  clampGroupTranslation,
  compositeCanvasWithInk,
  computeEffectiveStrokeWidth,
  computeStrokeBbox,
  computeStrokesUnionBox,
  createStrokeId,
  drawStrokeOnCanvas,
  hitTestStroke,
  maybeStraightenHighlighter,
  selectStrokesInLasso,
  simplifyStrokePoints,
  smoothTimedSamples,
  translateStrokesGroup,
  type TimedInkSample,
} from '../utils/inkGeometry';
import {
  HIGHLIGHTER_COLOR_PRESETS,
  HIGHLIGHTER_DEFAULT_OPACITY,
  INK_WIDTH_PRESETS,
  PEN_COLOR_PRESETS,
  PEN_DEFAULT_OPACITY,
  type InkWidthPreset,
} from './InkFloatingToolbar';
import type { InkInputMode } from './InkPageOverlay';

export type ScratchpadPattern = 'dots' | 'grid' | 'blank';
export type ScratchpadTool = 'pen' | 'highlighter' | 'eraser' | 'lasso' | 'pan';

export const SCRATCHPAD_BOARD_SIZE = 2400;
const MIN_SCALE = 0.35;
const MAX_SCALE = 3.0;
const ZOOM_STEP = 1.25;
const SCRATCHPAD_PATTERN_KEY = 'paperlens_scratchpad_pattern_v1';

const BOARD_WIDTH_TABLE: Record<InkWidthPreset, { pen: number; highlighter: number }> = {
  thin: { pen: 0.00075, highlighter: 0.0067 },
  medium: { pen: 0.00125, highlighter: 0.0092 },
  thick: { pen: 0.0021, highlighter: 0.0125 },
};

function resolveBoardStrokeStyle(
  tool: InkTool,
  penColor: string,
  highlighterColor: string,
  widthPreset: InkWidthPreset,
): { color: string; width: number; opacity: number } {
  const entry = BOARD_WIDTH_TABLE[widthPreset] ?? BOARD_WIDTH_TABLE.medium;
  if (tool === 'highlighter') {
    return {
      color: highlighterColor,
      width: entry.highlighter,
      opacity: HIGHLIGHTER_DEFAULT_OPACITY,
    };
  }
  return {
    color: penColor,
    width: entry.pen,
    opacity: PEN_DEFAULT_OPACITY,
  };
}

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

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

interface CameraState {
  offsetX: number;
  offsetY: number;
  scale: number;
}

function clampScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale));
}

function clampCamera(cam: CameraState, vw: number, vh: number): CameraState {
  const scale = clampScale(cam.scale);
  const scaledSize = SCRATCHPAD_BOARD_SIZE * scale;
  const margin = Math.min(120, Math.min(vw, vh) * 0.35);

  const centerOffsetX = (vw - scaledSize) * 0.5;
  const centerOffsetY = (vh - scaledSize) * 0.5;

  const minX = Math.min(centerOffsetX, margin - scaledSize);
  const maxX = Math.max(centerOffsetX, vw - margin);
  const minY = Math.min(centerOffsetY, margin - scaledSize);
  const maxY = Math.max(centerOffsetY, vh - margin);

  return {
    scale,
    offsetX: Math.max(minX, Math.min(maxX, cam.offsetX)),
    offsetY: Math.max(minY, Math.min(maxY, cam.offsetY)),
  };
}

function buildCenteredCamera(vw: number, vh: number, scale = 1): CameraState {
  const safeScale = clampScale(scale);
  return clampCamera(
    {
      scale: safeScale,
      offsetX: vw * 0.5 - SCRATCHPAD_BOARD_SIZE * 0.5 * safeScale,
      offsetY: vh * 0.5 - SCRATCHPAD_BOARD_SIZE * 0.5 * safeScale,
    },
    vw,
    vh,
  );
}

function buildFitStrokesCamera(
  strokes: readonly InkStrokeItem[],
  vw: number,
  vh: number,
  maxAutoScale = 1.6,
): CameraState {
  if (strokes.length === 0 || vw <= 0 || vh <= 0) {
    return buildCenteredCamera(vw, vh, 1);
  }
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const s of strokes) {
    if (s.bbox[0] < minX) minX = s.bbox[0];
    if (s.bbox[1] < minY) minY = s.bbox[1];
    if (s.bbox[2] > maxX) maxX = s.bbox[2];
    if (s.bbox[3] > maxY) maxY = s.bbox[3];
  }
  const contentW = Math.max(60, (maxX - minX) * SCRATCHPAD_BOARD_SIZE);
  const contentH = Math.max(60, (maxY - minY) * SCRATCHPAD_BOARD_SIZE);
  const pad = 56;
  const availW = Math.max(120, vw - pad * 2);
  const availH = Math.max(120, vh - pad * 2);
  const targetScale = clampScale(Math.min(maxAutoScale, availW / contentW, availH / contentH));
  const centerX = ((minX + maxX) * 0.5) * SCRATCHPAD_BOARD_SIZE;
  const centerY = ((minY + maxY) * 0.5) * SCRATCHPAD_BOARD_SIZE;
  return clampCamera(
    {
      scale: targetScale,
      offsetX: vw * 0.5 - centerX * targetScale,
      offsetY: vh * 0.5 - centerY * targetScale,
    },
    vw,
    vh,
  );
}

type ActiveGesture =
  | { kind: 'draw'; pointerId: number; tool: InkTool }
  | { kind: 'erase'; pointerId: number }
  | { kind: 'lasso_draw'; pointerId: number }
  | {
      kind: 'move_selection';
      pointerId: number;
      startNormX: number;
      startNormY: number;
      curDx: number;
      curDy: number;
      snapshot: InkStrokeItem[];
    }
  | {
      kind: 'pan';
      pointerId: number;
      startClientX: number;
      startClientY: number;
      startOffsetX: number;
      startOffsetY: number;
    }
  | {
      kind: 'pinch';
      startDist: number;
      startMidX: number;
      startMidY: number;
      startCamera: CameraState;
    };

export interface PageScratchpadPanelProps {
  paperId: string;
  pageNum: number;
  strokes: InkStrokeItem[];
  inputMode: InkInputMode;
  penScrollHold?: boolean;
  penColor?: string;
  highlighterColor?: string;
  widthPreset?: InkWidthPreset;
  straightenHighlighter?: boolean;
  canUndo?: boolean;
  canRedo?: boolean;
  variant?: 'embedded' | 'drawer';
  onCommitStroke: (stroke: InkStrokeCreateInput) => void;
  onDeleteStroke: (strokeId: string) => void;
  onUpdateStrokes?: (nextStrokes: InkStrokeItem[], prevStrokes: InkStrokeItem[]) => void;
  onDeleteStrokes?: (strokeIds: string[]) => void;
  onClearPage: (pageNum: number) => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onInputModeChange?: (mode: InkInputMode) => void;
  onPenScrollGesture?: () => void;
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
  penScrollHold = false,
  penColor: propPenColor,
  highlighterColor: propHighlighterColor,
  widthPreset: propWidthPreset,
  straightenHighlighter = true,
  canUndo = false,
  canRedo = false,
  variant = 'embedded',
  onCommitStroke,
  onDeleteStroke,
  onUpdateStrokes,
  onDeleteStrokes,
  onClearPage,
  onUndo,
  onRedo,
  onInputModeChange,
  onPenScrollGesture,
  onAskScratchpad,
  onSaveScratchpadToNote,
  onClose,
  className,
}) => {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const activeCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [pattern, setPattern] = useState<ScratchpadPattern>(() => loadScratchpadPattern());
  const [localTool, setLocalTool] = useState<ScratchpadTool>('pen');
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
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [spacePanning, setSpacePanning] = useState(false);
  const [isPanningVisual, setIsPanningVisual] = useState(false);
  const [eraserCursor, setEraserCursor] = useState<{ x: number; y: number } | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [dragDeltaNorm, setDragDeltaNorm] = useState<{ dx: number; dy: number }>({ dx: 0, dy: 0 });
  const [isMovingSelection, setIsMovingSelection] = useState(false);

  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({
    width: 560,
    height: 640,
  });
  const [camera, setCamera] = useState<CameraState>(() => buildCenteredCamera(560, 640, 1));

  const cameraRef = useRef(camera);
  cameraRef.current = camera;
  const viewportSizeRef = useRef(viewportSize);
  viewportSizeRef.current = viewportSize;

  // Remember viewport camera per paper+page across page switches.
  const pageCameraCacheRef = useRef<Map<string, CameraState>>(new Map());
  const userTouchedPageRef = useRef<Set<string>>(new Set());
  const initializedPageKeyRef = useRef<string>('');
  const prevStrokeCountForPageRef = useRef<number>(0);

  const gestureRef = useRef<ActiveGesture | null>(null);
  const activeTouchesRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const samplesRef = useRef<TimedInkSample[]>([]);
  const lassoPointsRef = useRef<Array<[number, number]>>([]);
  const deletedInGestureRef = useRef<Set<string>>(new Set());
  const lastEraserPointRef = useRef<[number, number] | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const isHoveredRef = useRef(false);

  const pageKey = `${paperId}:${pageNum}`;

  const pageStrokes = useMemo(
    () => strokes.filter((s) => s.layer === 'scratchpad' && s.page_num === pageNum),
    [strokes, pageNum],
  );
  const pageStrokesRef = useRef(pageStrokes);
  pageStrokesRef.current = pageStrokes;

  const selectedStrokes = useMemo(
    () => pageStrokes.filter((s) => selectedIds.has(s.id)),
    [pageStrokes, selectedIds],
  );

  // Sync external color/width updates when user picks in main toolbar.
  useEffect(() => {
    if (propPenColor) setLocalPenColor(propPenColor);
  }, [propPenColor]);

  useEffect(() => {
    if (propHighlighterColor) setLocalHlColor(propHighlighterColor);
  }, [propHighlighterColor]);

  useEffect(() => {
    if (propWidthPreset) setLocalWidthPreset(propWidthPreset);
  }, [propWidthPreset]);

  // Prune selectedIds if strokes were undone/deleted externally.
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const validIds = new Set(pageStrokes.map((s) => s.id));
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (validIds.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [pageStrokes]);

  // Clear selection when leaving lasso tool or changing page/paper.
  useEffect(() => {
    if (localTool !== 'lasso') {
      setSelectedIds((prev) => (prev.size > 0 ? new Set() : prev));
    }
  }, [localTool]);

  useEffect(() => {
    setSelectedIds(new Set());
    setConfirmClear(false);
  }, [paperId, pageNum]);

  useEffect(() => {
    setConfirmClear(false);
  }, [pageStrokes.length]);

  useEffect(() => {
    if (!confirmClear) return;
    const timer = window.setTimeout(() => setConfirmClear(false), 3500);
    return () => window.clearTimeout(timer);
  }, [confirmClear]);

  // Release viewport-sized transient <canvas> immediately (iPadOS Safari memory safety).
  const releaseActiveCanvas = useCallback((): void => {
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    const canvas = activeCanvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      if (ctx && canvas.width > 0 && canvas.height > 0) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
      canvas.width = 0;
      canvas.height = 0;
    }
  }, []);

  const cancelActiveGesture = useCallback((): void => {
    gestureRef.current = null;
    activeTouchesRef.current.clear();
    samplesRef.current = [];
    lassoPointsRef.current = [];
    deletedInGestureRef.current.clear();
    lastEraserPointRef.current = null;
    setEraserCursor(null);
    setIsPanningVisual(false);
    setIsMovingSelection(false);
    setDragDeltaNorm({ dx: 0, dy: 0 });
    releaseActiveCanvas();
  }, [releaseActiveCanvas]);

  useEffect(() => {
    cancelActiveGesture();
  }, [paperId, pageNum, localTool, isFullscreen, cancelActiveGesture]);

  useEffect(() => {
    if (!penScrollHold) {
      return;
    }
    const cur = gestureRef.current;
    if (cur && (cur.kind === 'draw' || cur.kind === 'erase' || cur.kind === 'lasso_draw')) {
      cancelActiveGesture();
    }
  }, [penScrollHold, cancelActiveGesture]);

  useEffect(() => () => releaseActiveCanvas(), [releaseActiveCanvas]);

  const applyCamera = useCallback(
    (next: CameraState, markTouched = true): void => {
      const { width: vw, height: vh } = viewportSizeRef.current;
      const clamped = clampCamera(next, vw, vh);
      cameraRef.current = clamped;
      pageCameraCacheRef.current.set(pageKey, clamped);
      if (markTouched) {
        userTouchedPageRef.current.add(pageKey);
      }
      setCamera(clamped);
    },
    [pageKey],
  );

  // Measure viewport & keep visual center stable across split-pane resize and fullscreen toggle.
  useLayoutEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const syncSize = (): void => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const prev = viewportSizeRef.current;
      const changed = Math.abs(prev.width - rect.width) >= 1 || Math.abs(prev.height - rect.height) >= 1;
      if (!changed) return;

      viewportSizeRef.current = { width: rect.width, height: rect.height };
      setViewportSize({ width: rect.width, height: rect.height });

      if (initializedPageKeyRef.current === pageKey) {
        // Shift offset so the point currently at viewport center stays centered.
        const cur = cameraRef.current;
        const shifted = clampCamera(
          {
            scale: cur.scale,
            offsetX: cur.offsetX + (rect.width - prev.width) * 0.5,
            offsetY: cur.offsetY + (rect.height - prev.height) * 0.5,
          },
          rect.width,
          rect.height,
        );
        cameraRef.current = shifted;
        pageCameraCacheRef.current.set(pageKey, shifted);
        setCamera(shifted);
      } else {
        const cached = pageCameraCacheRef.current.get(pageKey);
        const initial =
          cached ??
          (pageStrokesRef.current.length > 0
            ? buildFitStrokesCamera(pageStrokesRef.current, rect.width, rect.height, 1.0)
            : buildCenteredCamera(rect.width, rect.height, 1));
        initializedPageKeyRef.current = pageKey;
        prevStrokeCountForPageRef.current = pageStrokesRef.current.length;
        cameraRef.current = initial;
        pageCameraCacheRef.current.set(pageKey, initial);
        setCamera(initial);
      }
    };

    syncSize();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(syncSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, [pageKey, isFullscreen]);

  // Restore cached camera or initialize fresh camera on page/paper switch.
  useEffect(() => {
    if (initializedPageKeyRef.current === pageKey) return;
    const { width: vw, height: vh } = viewportSizeRef.current;
    if (vw <= 0 || vh <= 0) return;
    const cached = pageCameraCacheRef.current.get(pageKey);
    const initial =
      cached ??
      (pageStrokes.length > 0
        ? buildFitStrokesCamera(pageStrokes, vw, vh, 1.0)
        : buildCenteredCamera(vw, vh, 1));
    initializedPageKeyRef.current = pageKey;
    prevStrokeCountForPageRef.current = pageStrokes.length;
    cameraRef.current = initial;
    pageCameraCacheRef.current.set(pageKey, initial);
    setCamera(initial);
  }, [pageKey, pageStrokes]);

  // If saved strokes arrive asynchronously after initial mount before user moved camera, frame them once.
  useEffect(() => {
    const prevCount = prevStrokeCountForPageRef.current;
    prevStrokeCountForPageRef.current = pageStrokes.length;
    if (
      prevCount === 0 &&
      pageStrokes.length > 0 &&
      !userTouchedPageRef.current.has(pageKey) &&
      viewportSizeRef.current.width > 0
    ) {
      const fitted = buildFitStrokesCamera(
        pageStrokes,
        viewportSizeRef.current.width,
        viewportSizeRef.current.height,
        1.0,
      );
      cameraRef.current = fitted;
      pageCameraCacheRef.current.set(pageKey, fitted);
      setCamera(fitted);
    }
  }, [pageKey, pageStrokes]);

  const zoomAtViewportPoint = useCallback(
    (anchorX: number, anchorY: number, nextScaleRaw: number): void => {
      const cur = cameraRef.current;
      const nextScale = clampScale(nextScaleRaw);
      if (Math.abs(nextScale - cur.scale) < 0.001) return;
      const boardX = (anchorX - cur.offsetX) / cur.scale;
      const boardY = (anchorY - cur.offsetY) / cur.scale;
      applyCamera({
        scale: nextScale,
        offsetX: anchorX - boardX * nextScale,
        offsetY: anchorY - boardY * nextScale,
      });
    },
    [applyCamera],
  );

  const handleZoomIn = useCallback((): void => {
    const { width: vw, height: vh } = viewportSizeRef.current;
    zoomAtViewportPoint(vw * 0.5, vh * 0.5, cameraRef.current.scale * ZOOM_STEP);
  }, [zoomAtViewportPoint]);

  const handleZoomOut = useCallback((): void => {
    const { width: vw, height: vh } = viewportSizeRef.current;
    zoomAtViewportPoint(vw * 0.5, vh * 0.5, cameraRef.current.scale / ZOOM_STEP);
  }, [zoomAtViewportPoint]);

  const handleResetZoom = useCallback((): void => {
    const { width: vw, height: vh } = viewportSizeRef.current;
    zoomAtViewportPoint(vw * 0.5, vh * 0.5, 1.0);
  }, [zoomAtViewportPoint]);

  const handleFitAll = useCallback((): void => {
    const { width: vw, height: vh } = viewportSizeRef.current;
    const fitted = buildFitStrokesCamera(pageStrokesRef.current, vw, vh, 1.6);
    applyCamera(fitted);
  }, [applyCamera]);

  const screenToViewport = useCallback((clientX: number, clientY: number): [number, number] | null => {
    const el = viewportRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return [clientX - rect.left, clientY - rect.top];
  }, []);

  const screenToBoardNorm = useCallback((clientX: number, clientY: number): [number, number] | null => {
    const vp = screenToViewport(clientX, clientY);
    if (!vp) return null;
    const cur = cameraRef.current;
    const bx = (vp[0] - cur.offsetX) / cur.scale;
    const by = (vp[1] - cur.offsetY) / cur.scale;
    return [clamp01(bx / SCRATCHPAD_BOARD_SIZE), clamp01(by / SCRATCHPAD_BOARD_SIZE)];
  }, [screenToViewport]);

  const activeStyle = resolveBoardStrokeStyle(
    localTool === 'highlighter' ? 'highlighter' : 'pen',
    localPenColor,
    localHlColor,
    localWidthPreset,
  );

  const paintTransientCanvas = useCallback((): void => {
    rafIdRef.current = null;
    const canvas = activeCanvasRef.current;
    if (!canvas || canvas.width === 0 || canvas.height === 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const cw = canvas.width;
    const ch = canvas.height;
    const { width: vw } = viewportSizeRef.current;
    const dpr = vw > 0 ? cw / vw : 1;
    const cur = cameraRef.current;

    ctx.clearRect(0, 0, cw, ch);

    const normToCanvas = (nx: number, ny: number): [number, number] => [
      (cur.offsetX + nx * SCRATCHPAD_BOARD_SIZE * cur.scale) * dpr,
      (cur.offsetY + ny * SCRATCHPAD_BOARD_SIZE * cur.scale) * dpr,
    ];

    const gesture = gestureRef.current;
    if (!gesture) return;

    if (gesture.kind === 'lasso_draw') {
      const pts = lassoPointsRef.current;
      if (pts.length < 2) return;

      ctx.save();
      ctx.fillStyle = 'rgba(37, 99, 235, 0.08)';
      ctx.strokeStyle = 'rgba(37, 99, 235, 0.85)';
      ctx.lineWidth = Math.max(1.5, 1.8 * dpr);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.setLineDash([6 * dpr, 4 * dpr]);
      ctx.beginPath();
      const first = pts[0];
      if (first) {
        const [fx, fy] = normToCanvas(first[0], first[1]);
        ctx.moveTo(fx, fy);
        for (let i = 1; i < pts.length; i += 1) {
          const pt = pts[i];
          if (!pt) continue;
          const [px, py] = normToCanvas(pt[0], pt[1]);
          ctx.lineTo(px, py);
        }
        ctx.closePath();
      }
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      return;
    }

    if (gesture.kind === 'draw') {
      const rawSamples = samplesRef.current;
      if (rawSamples.length === 0) return;
      const livePoints: InkPoint[] = smoothTimedSamples(rawSamples, gesture.tool, {
        minStepNorm: 0.0003,
        velocityScale: 3,
      });
      drawStrokeOnCanvas(
        ctx,
        livePoints,
        {
          tool: gesture.tool,
          color: activeStyle.color,
          widthPx: Math.max(1, activeStyle.width * SCRATCHPAD_BOARD_SIZE * cur.scale * dpr),
          opacity: activeStyle.opacity,
        },
        normToCanvas,
      );
    }
  }, [activeStyle.color, activeStyle.opacity, activeStyle.width]);

  const scheduleCanvasPaint = useCallback((): void => {
    if (rafIdRef.current !== null) return;
    rafIdRef.current = window.requestAnimationFrame(paintTransientCanvas);
  }, [paintTransientCanvas]);

  const sizeTransientCanvasToViewport = useCallback((): void => {
    const canvas = activeCanvasRef.current;
    const el = viewportRef.current;
    if (!canvas || !el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(rect.width * dpr));
    canvas.height = Math.max(1, Math.round(rect.height * dpr));
  }, []);

  const runEraserSweep = useCallback(
    (nx: number, ny: number): void => {
      const curScale = cameraRef.current.scale;
      const eraserRadius = Math.max(0.004, 14 / (SCRATCHPAD_BOARD_SIZE * curScale));
      const prev = lastEraserPointRef.current;
      const testPoints: Array<[number, number]> = [[nx, ny]];

      if (prev) {
        const dist = Math.hypot(nx - prev[0], ny - prev[1]);
        const steps = Math.min(20, Math.floor(dist / Math.max(0.002, eraserRadius * 0.5)));
        for (let s = 1; s < steps; s += 1) {
          const t = s / steps;
          testPoints.push([prev[0] + (nx - prev[0]) * t, prev[1] + (ny - prev[1]) * t]);
        }
      }
      lastEraserPointRef.current = [nx, ny];

      for (const stroke of pageStrokesRef.current) {
        if (deletedInGestureRef.current.has(stroke.id)) continue;
        for (const [tx, ty] of testPoints) {
          if (hitTestStroke(stroke, tx, ty, eraserRadius, 1)) {
            deletedInGestureRef.current.add(stroke.id);
            onDeleteStroke(stroke.id);
            break;
          }
        }
      }
    },
    [onDeleteStroke],
  );

  // Non-passive touchstart/touchmove & wheel listeners for silky iPad pinch/pan and desktop Ctrl+Wheel zoom.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;

    const handleTouch = (e: TouchEvent): void => {
      if (e.target instanceof Element && e.target.closest('[data-ink-ui="true"]')) {
        return;
      }
      e.preventDefault();
    };

    const handleWheel = (e: WheelEvent): void => {
      if (e.target instanceof Element && e.target.closest('[data-ink-ui="true"]')) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();

      const rect = el.getBoundingClientRect();
      const vx = e.clientX - rect.left;
      const vy = e.clientY - rect.top;

      if (e.ctrlKey || e.metaKey) {
        const clampedDelta = Math.max(-180, Math.min(180, e.deltaY));
        const factor = Math.exp(-clampedDelta * 0.0045);
        zoomAtViewportPoint(vx, vy, cameraRef.current.scale * factor);
        return;
      }

      const cur = cameraRef.current;
      const panDx = e.shiftKey && Math.abs(e.deltaX) < 1 ? e.deltaY : e.deltaX;
      const panDy = e.shiftKey && Math.abs(e.deltaX) < 1 ? 0 : e.deltaY;
      applyCamera({
        scale: cur.scale,
        offsetX: cur.offsetX - panDx,
        offsetY: cur.offsetY - panDy,
      });
    };

    el.addEventListener('touchstart', handleTouch, { passive: false });
    el.addEventListener('touchmove', handleTouch, { passive: false });
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      el.removeEventListener('touchstart', handleTouch);
      el.removeEventListener('touchmove', handleTouch);
      el.removeEventListener('wheel', handleWheel);
    };
  }, [applyCamera, zoomAtViewportPoint, isFullscreen]);

  // Keyboard shortcuts: Space-pan (when hovered/fullscreen), Escape (clear selection / exit fullscreen), Delete selection.
  const handleDeleteSelection = useCallback((): void => {
    if (selectedIds.size === 0) return;
    const ids = Array.from(selectedIds);
    setSelectedIds(new Set());
    if (onDeleteStrokes) {
      onDeleteStrokes(ids);
    } else {
      for (const id of ids) {
        onDeleteStroke(id);
      }
    }
  }, [onDeleteStroke, onDeleteStrokes, selectedIds]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (isTypingTarget(e.target)) return;
      if (e.code === 'Space' && (isHoveredRef.current || isFullscreen)) {
        e.preventDefault();
        setSpacePanning(true);
        return;
      }
      if (e.key === 'Escape') {
        if (selectedIds.size > 0) {
          e.preventDefault();
          e.stopPropagation();
          setSelectedIds(new Set());
          return;
        }
        if (isFullscreen) {
          e.preventDefault();
          e.stopPropagation();
          setIsFullscreen(false);
        }
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedIds.size > 0) {
        e.preventDefault();
        handleDeleteSelection();
      }
    };
    const onKeyUp = (e: KeyboardEvent): void => {
      if (e.code === 'Space') {
        setSpacePanning(false);
      }
    };
    const onBlur = (): void => {
      setSpacePanning(false);
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [handleDeleteSelection, isFullscreen, selectedIds.size]);

  const startPinchIfTwoTouches = useCallback((): boolean => {
    if (activeTouchesRef.current.size < 2) {
      return false;
    }
    const entries = Array.from(activeTouchesRef.current.values());
    const t0 = entries[0];
    const t1 = entries[1];
    if (!t0 || !t1) return false;

    // Cancel any active stroke/lasso/move cleanly before entering 2-finger pinch+pan (preserve activeTouchesRef!).
    gestureRef.current = null;
    samplesRef.current = [];
    lassoPointsRef.current = [];
    deletedInGestureRef.current.clear();
    lastEraserPointRef.current = null;
    setEraserCursor(null);
    setIsMovingSelection(false);
    setDragDeltaNorm({ dx: 0, dy: 0 });
    releaseActiveCanvas();

    const startDist = Math.max(12, Math.hypot(t1.x - t0.x, t1.y - t0.y));
    const startMidX = (t0.x + t1.x) * 0.5;
    const startMidY = (t0.y + t1.y) * 0.5;
    gestureRef.current = {
      kind: 'pinch',
      startDist,
      startMidX,
      startMidY,
      startCamera: { ...cameraRef.current },
    };
    setIsPanningVisual(true);
    return true;
  }, [releaseActiveCanvas]);

  const selectionBboxNorm = useMemo<Box | null>(() => {
    if (selectedStrokes.length === 0) return null;
    let minX = 1;
    let minY = 1;
    let maxX = 0;
    let maxY = 0;
    for (const s of selectedStrokes) {
      if (s.bbox[0] < minX) minX = s.bbox[0];
      if (s.bbox[1] < minY) minY = s.bbox[1];
      if (s.bbox[2] > maxX) maxX = s.bbox[2];
      if (s.bbox[3] > maxY) maxY = s.bbox[3];
    }
    return [
      clamp01(minX + dragDeltaNorm.dx),
      clamp01(minY + dragDeltaNorm.dy),
      clamp01(maxX + dragDeltaNorm.dx),
      clamp01(maxY + dragDeltaNorm.dy),
    ];
  }, [dragDeltaNorm.dx, dragDeltaNorm.dy, selectedStrokes]);

  const selectionRectVp = useMemo<{ left: number; top: number; width: number; height: number } | null>(() => {
    if (!selectionBboxNorm) return null;
    const pad = 8;
    const x0 = camera.offsetX + selectionBboxNorm[0] * SCRATCHPAD_BOARD_SIZE * camera.scale - pad;
    const y0 = camera.offsetY + selectionBboxNorm[1] * SCRATCHPAD_BOARD_SIZE * camera.scale - pad;
    const x1 = camera.offsetX + selectionBboxNorm[2] * SCRATCHPAD_BOARD_SIZE * camera.scale + pad;
    const y1 = camera.offsetY + selectionBboxNorm[3] * SCRATCHPAD_BOARD_SIZE * camera.scale + pad;
    return {
      left: x0,
      top: y0,
      width: Math.max(24, x1 - x0),
      height: Math.max(24, y1 - y0),
    };
  }, [camera.offsetX, camera.offsetY, camera.scale, selectionBboxNorm]);

  const handleViewportPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>): void => {
      if (e.target instanceof Element && e.target.closest('[data-ink-ui="true"]')) {
        return;
      }

      const vp = screenToViewport(e.clientX, e.clientY);
      if (!vp) return;

      if (e.pointerType === 'touch') {
        activeTouchesRef.current.set(e.pointerId, { x: vp[0], y: vp[1] });
        if (activeTouchesRef.current.size >= 2) {
          e.preventDefault();
          e.stopPropagation();
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // Synthetic test PointerEvents may not support pointer capture.
          }
          startPinchIfTwoTouches();
          return;
        }
      }

      // Middle-mouse button, explicit pan tool, Space-pan, scroll_only mode, temporary penScrollHold,
      // OR single-finger touch in pen_only mode -> pan!
      const isMiddleMouse = e.button === 1;
      const isSingleFingerPan = e.pointerType === 'touch' && inputMode === 'pen_only';
      const isScrollOnlyOrHold =
        inputMode === 'scroll_only' || (inputMode === 'pen_only' && penScrollHold);
      const shouldPan =
        isMiddleMouse || isSingleFingerPan || isScrollOnlyOrHold || localTool === 'pan' || spacePanning;

      if (!shouldPan && e.button > 0) {
        return;
      }

      e.preventDefault();
      e.stopPropagation();
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic test PointerEvents may not support pointer capture.
      }

      if (shouldPan) {
        gestureRef.current = {
          kind: 'pan',
          pointerId: e.pointerId,
          startClientX: e.clientX,
          startClientY: e.clientY,
          startOffsetX: cameraRef.current.offsetX,
          startOffsetY: cameraRef.current.offsetY,
        };
        setIsPanningVisual(true);
        return;
      }

      const normPt = screenToBoardNorm(e.clientX, e.clientY);
      if (!normPt) return;

      // Mark page as interacted so future updates don't snap camera away.
      userTouchedPageRef.current.add(pageKey);

      if (localTool === 'eraser') {
        gestureRef.current = { kind: 'erase', pointerId: e.pointerId };
        deletedInGestureRef.current.clear();
        lastEraserPointRef.current = null;
        setEraserCursor({ x: vp[0], y: vp[1] });
        runEraserSweep(normPt[0], normPt[1]);
        return;
      }

      if (localTool === 'lasso') {
        // Check if pressing inside the existing selection box -> drag-to-move!
        if (
          selectionRectVp &&
          selectedStrokes.length > 0 &&
          vp[0] >= selectionRectVp.left &&
          vp[0] <= selectionRectVp.left + selectionRectVp.width &&
          vp[1] >= selectionRectVp.top &&
          vp[1] <= selectionRectVp.top + selectionRectVp.height
        ) {
          gestureRef.current = {
            kind: 'move_selection',
            pointerId: e.pointerId,
            startNormX: normPt[0],
            startNormY: normPt[1],
            curDx: 0,
            curDy: 0,
            snapshot: selectedStrokes,
          };
          setIsMovingSelection(true);
          setDragDeltaNorm({ dx: 0, dy: 0 });
          return;
        }

        // Otherwise start a fresh lasso selection loop.
        setSelectedIds(new Set());
        gestureRef.current = { kind: 'lasso_draw', pointerId: e.pointerId };
        lassoPointsRef.current = [normPt];
        sizeTransientCanvasToViewport();
        paintTransientCanvas();
        return;
      }

      // Pen or Highlighter draw on viewport-sized transient canvas.
      const drawTool: InkTool = localTool === 'highlighter' ? 'highlighter' : 'pen';
      gestureRef.current = { kind: 'draw', pointerId: e.pointerId, tool: drawTool };
      samplesRef.current = [
        {
          x: normPt[0],
          y: normPt[1],
          pressure: Number.isFinite(e.pressure) ? e.pressure : 0.5,
          t: performance.now(),
        },
      ];
      sizeTransientCanvasToViewport();
      paintTransientCanvas();
    },
    [
      inputMode,
      localTool,
      pageKey,
      paintTransientCanvas,
      penScrollHold,
      runEraserSweep,
      screenToBoardNorm,
      screenToViewport,
      selectedStrokes,
      selectionRectVp,
      sizeTransientCanvasToViewport,
      spacePanning,
      startPinchIfTwoTouches,
    ],
  );

  const handleViewportPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>): void => {
      const vp = screenToViewport(e.clientX, e.clientY);
      if (e.pointerType === 'touch' && vp && activeTouchesRef.current.has(e.pointerId)) {
        activeTouchesRef.current.set(e.pointerId, { x: vp[0], y: vp[1] });
      }

      const gesture = gestureRef.current;
      if (!gesture) return;

      if (gesture.kind === 'pinch') {
        if (activeTouchesRef.current.size < 2) return;
        e.preventDefault();
        e.stopPropagation();
        const entries = Array.from(activeTouchesRef.current.values());
        const t0 = entries[0];
        const t1 = entries[1];
        if (!t0 || !t1) return;

        const curDist = Math.max(12, Math.hypot(t1.x - t0.x, t1.y - t0.y));
        const curMidX = (t0.x + t1.x) * 0.5;
        const curMidY = (t0.y + t1.y) * 0.5;
        const nextScale = clampScale(gesture.startCamera.scale * (curDist / gesture.startDist));
        const boardMidX =
          (gesture.startMidX - gesture.startCamera.offsetX) / gesture.startCamera.scale;
        const boardMidY =
          (gesture.startMidY - gesture.startCamera.offsetY) / gesture.startCamera.scale;

        applyCamera({
          scale: nextScale,
          offsetX: curMidX - boardMidX * nextScale,
          offsetY: curMidY - boardMidY * nextScale,
        });
        return;
      }

      if (gesture.pointerId !== e.pointerId) return;

      e.preventDefault();
      e.stopPropagation();

      if (gesture.kind === 'pan') {
        const dx = e.clientX - gesture.startClientX;
        const dy = e.clientY - gesture.startClientY;
        if (penScrollHold && Math.hypot(dx, dy) >= 2) {
          onPenScrollGesture?.();
        }
        applyCamera({
          scale: cameraRef.current.scale,
          offsetX: gesture.startOffsetX + dx,
          offsetY: gesture.startOffsetY + dy,
        });
        return;
      }

      if (gesture.kind === 'move_selection') {
        const normPt = screenToBoardNorm(e.clientX, e.clientY);
        if (!normPt) return;
        const rawDx = normPt[0] - gesture.startNormX;
        const rawDy = normPt[1] - gesture.startNormY;
        const [clampedDx, clampedDy] = clampGroupTranslation(gesture.snapshot, rawDx, rawDy);
        gesture.curDx = clampedDx;
        gesture.curDy = clampedDy;
        setDragDeltaNorm({ dx: clampedDx, dy: clampedDy });
        return;
      }

      const rawEvent = e.nativeEvent;
      const coalesced =
        typeof rawEvent.getCoalescedEvents === 'function' ? rawEvent.getCoalescedEvents() : null;
      const events: readonly PointerEvent[] =
        coalesced && coalesced.length > 0 ? coalesced : [rawEvent];

      if (gesture.kind === 'erase') {
        if (vp) setEraserCursor({ x: vp[0], y: vp[1] });
        for (const ev of events) {
          const normPt = screenToBoardNorm(ev.clientX, ev.clientY);
          if (normPt) runEraserSweep(normPt[0], normPt[1]);
        }
        return;
      }

      if (gesture.kind === 'lasso_draw') {
        for (const ev of events) {
          const normPt = screenToBoardNorm(ev.clientX, ev.clientY);
          if (normPt) {
            const prev = lassoPointsRef.current[lassoPointsRef.current.length - 1];
            if (
              !prev ||
              Math.hypot(normPt[0] - prev[0], normPt[1] - prev[1]) >= 0.0012
            ) {
              lassoPointsRef.current.push(normPt);
            }
          }
        }
        scheduleCanvasPaint();
        return;
      }

      const now = performance.now();
      for (let i = 0; i < events.length; i += 1) {
        const ev = events[i];
        if (!ev) continue;
        const normPt = screenToBoardNorm(ev.clientX, ev.clientY);
        if (!normPt) continue;
        samplesRef.current.push({
          x: normPt[0],
          y: normPt[1],
          pressure: Number.isFinite(ev.pressure) ? ev.pressure : 0.5,
          t: Number.isFinite(ev.timeStamp) && ev.timeStamp > 0 ? ev.timeStamp : now + i * 0.5,
        });
      }
      scheduleCanvasPaint();
    },
    [
      applyCamera,
      onPenScrollGesture,
      penScrollHold,
      runEraserSweep,
      scheduleCanvasPaint,
      screenToBoardNorm,
      screenToViewport,
    ],
  );

  const finalizeGesture = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean): void => {
      if (e.pointerType === 'touch') {
        activeTouchesRef.current.delete(e.pointerId);
      }

      const gesture = gestureRef.current;
      if (!gesture) return;

      if (gesture.kind === 'pinch') {
        if (activeTouchesRef.current.size < 2) {
          gestureRef.current = null;
          setIsPanningVisual(false);
        }
        return;
      }

      if (gesture.pointerId !== e.pointerId) return;

      e.preventDefault();
      e.stopPropagation();

      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore release errors on synthetic events.
      }

      const finalSamples = samplesRef.current;
      const finalLassoPoints = lassoPointsRef.current;

      // Always release viewport transient <canvas> immediately on stroke end.
      cancelActiveGesture();

      if (cancelled) return;

      if (gesture.kind === 'pan' || gesture.kind === 'erase') {
        return;
      }

      if (gesture.kind === 'move_selection') {
        if (Math.abs(gesture.curDx) > 0.0004 || Math.abs(gesture.curDy) > 0.0004) {
          const moved = translateStrokesGroup(gesture.snapshot, gesture.curDx, gesture.curDy);
          onUpdateStrokes?.(moved, gesture.snapshot);
        }
        return;
      }

      if (gesture.kind === 'lasso_draw') {
        const matched = selectStrokesInLasso(pageStrokesRef.current, finalLassoPoints);
        if (matched.length > 0) {
          setSelectedIds(new Set(matched.map((s) => s.id)));
        } else {
          setSelectedIds(new Set());
        }
        return;
      }

      if (finalSamples.length === 0) return;

      const inkTool = gesture.tool;
      const smoothed = smoothTimedSamples(finalSamples, inkTool, {
        minStepNorm: 0.0003,
        velocityScale: 3,
      });
      let processed = simplifyStrokePoints(smoothed, inkTool === 'highlighter' ? 0.0008 : 0.0004);
      if (inkTool === 'highlighter') {
        processed = maybeStraightenHighlighter(processed, straightenHighlighter);
      }
      if (processed.length === 0) return;

      const style = resolveBoardStrokeStyle(inkTool, localPenColor, localHlColor, localWidthPreset);
      const bbox = computeStrokeBbox(processed);
      onCommitStroke({
        id: createStrokeId(),
        page_num: pageNum,
        layer: 'scratchpad',
        tool: inkTool,
        color: style.color,
        width: Math.max(0.0004, Math.min(0.08, Number(style.width.toFixed(5)))),
        opacity: Math.max(0.05, Math.min(1, Number(style.opacity.toFixed(3)))),
        points: processed,
        bbox,
      });
    },
    [
      cancelActiveGesture,
      localHlColor,
      localPenColor,
      localWidthPreset,
      onCommitStroke,
      onUpdateStrokes,
      pageNum,
      straightenHighlighter,
    ],
  );

  const handlePatternChange = (next: ScratchpadPattern): void => {
    setPattern(next);
    persistScratchpadPattern(next);
  };

  const buildBoardDataUrl = useCallback(
    (targetStrokes: readonly InkStrokeItem[]): string | null => {
      if (targetStrokes.length === 0) return null;
      const cropBox = computeStrokesUnionBox(targetStrokes, 0.025, 0.14);
      return compositeCanvasWithInk(null, targetStrokes, cropBox, {
        background: '#ffffff',
        pattern,
        pageWidthPx: SCRATCHPAD_BOARD_SIZE,
        pageHeightPx: SCRATCHPAD_BOARD_SIZE,
        maxDimension: 1280,
      });
    },
    [pattern],
  );

  const handleAsk = (): void => {
    const dataUrl = buildBoardDataUrl(pageStrokes);
    if (!dataUrl) return;
    onAskScratchpad(pageNum, dataUrl);
  };

  const handleAskSelection = (): void => {
    const dataUrl = buildBoardDataUrl(selectedStrokes);
    if (!dataUrl) return;
    onAskScratchpad(pageNum, dataUrl);
  };

  const handleSaveToNote = (): void => {
    const dataUrl = buildBoardDataUrl(pageStrokes);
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
    setSelectedIds(new Set());
    onClearPage(pageNum);
  };

  // Precompute SVG paths on the 2400×2400 board, split by selection state for 60fps drag transforms.
  const renderedPaths = useMemo(() => {
    type PathEntry = { id: string; d: string; color: string; strokeWidth: number; opacity: number };
    const hlStatic: PathEntry[] = [];
    const hlSelected: PathEntry[] = [];
    const penStatic: PathEntry[] = [];
    const penSelected: PathEntry[] = [];

    for (const stroke of pageStrokes) {
      if (stroke.points.length === 0) continue;
      const d = buildStrokeSvgPath(stroke.points, SCRATCHPAD_BOARD_SIZE, SCRATCHPAD_BOARD_SIZE);
      if (!d) continue;
      const item: PathEntry = {
        id: stroke.id,
        d,
        color: stroke.color,
        strokeWidth: computeEffectiveStrokeWidth(stroke, SCRATCHPAD_BOARD_SIZE),
        opacity: stroke.opacity,
      };
      const isSelected = selectedIds.has(stroke.id);
      if (stroke.tool === 'highlighter') {
        if (isSelected) hlSelected.push(item);
        else hlStatic.push(item);
      } else {
        if (isSelected) penSelected.push(item);
        else penStatic.push(item);
      }
    }
    return { hlStatic, hlSelected, penStatic, penSelected };
  }, [pageStrokes, selectedIds]);

  const colorPresets =
    localTool === 'highlighter' ? HIGHLIGHTER_COLOR_PRESETS : PEN_COLOR_PRESETS;
  const activeColor = localTool === 'highlighter' ? localHlColor : localPenColor;
  const hasStrokes = pageStrokes.length > 0;
  const zoomPercent = Math.round(camera.scale * 100);
  const dragTransform =
    Math.abs(dragDeltaNorm.dx) > 0 || Math.abs(dragDeltaNorm.dy) > 0
      ? `translate(${(dragDeltaNorm.dx * SCRATCHPAD_BOARD_SIZE).toFixed(2)} ${(dragDeltaNorm.dy * SCRATCHPAD_BOARD_SIZE).toFixed(2)})`
      : undefined;

  // Position the selection action mini-bar inside the viewport without clipping.
  const selectionBarPos = useMemo<{ left: number; top: number } | null>(() => {
    if (!selectionRectVp || isMovingSelection) return null;
    const estBarW = 280;
    const estBarH = 38;
    const margin = 10;
    const vw = viewportSize.width;
    const vh = viewportSize.height;
    const centerX = selectionRectVp.left + selectionRectVp.width * 0.5;
    const left = Math.max(margin, Math.min(centerX - estBarW * 0.5, vw - estBarW - margin));
    const preferBelow = selectionRectVp.top + selectionRectVp.height + 10 + estBarH <= vh - margin;
    const rawTop = preferBelow
      ? selectionRectVp.top + selectionRectVp.height + 10
      : selectionRectVp.top - estBarH - 10;
    const top = Math.max(margin, Math.min(rawTop, vh - estBarH - margin));
    return { left, top };
  }, [isMovingSelection, selectionRectVp, viewportSize.height, viewportSize.width]);

  const isScrollPanActive =
    inputMode === 'scroll_only' || (inputMode === 'pen_only' && penScrollHold);

  const viewportCursorClass =
    isPanningVisual || isMovingSelection
      ? 'is-grabbing'
      : localTool === 'pan' || spacePanning || isScrollPanActive
        ? 'is-pan-cursor'
        : localTool === 'eraser'
          ? 'is-eraser-cursor'
          : 'is-draw-cursor';

  const panelNode = (
    <section
      className={[
        'pl-scratchpad-panel',
        isFullscreen ? 'is-fullscreen' : `is-${variant}`,
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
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

          <button
            type="button"
            className={`pl-scratchpad-action-btn is-icon-compact ${isFullscreen ? 'is-active' : ''}`}
            onClick={() => setIsFullscreen((prev) => !prev)}
            title={isFullscreen ? '还原分栏视图 (Esc)' : '全屏展开超大草稿画布'}
            aria-label={isFullscreen ? '还原草稿纸' : '全屏展开草稿纸'}
          >
            {isFullscreen ? <Minimize2 size={14} /> : <Expand size={14} />}
            <span>{isFullscreen ? '还原' : '全屏'}</span>
          </button>

          {onClose && !isFullscreen && (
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
            aria-label="钢笔"
          >
            <Pen size={13} />
          </button>
          <button
            type="button"
            className={`pl-scratchpad-mini-btn ${localTool === 'highlighter' ? 'is-active' : ''}`}
            aria-pressed={localTool === 'highlighter'}
            onClick={() => setLocalTool('highlighter')}
            title="荧光笔"
            aria-label="荧光笔"
          >
            <Highlighter size={13} />
          </button>
          <button
            type="button"
            className={`pl-scratchpad-mini-btn ${localTool === 'eraser' ? 'is-active' : ''}`}
            aria-pressed={localTool === 'eraser'}
            onClick={() => setLocalTool('eraser')}
            title="笔画橡皮"
            aria-label="笔画橡皮"
          >
            <Eraser size={13} />
          </button>
          <button
            type="button"
            className={`pl-scratchpad-mini-btn ${localTool === 'lasso' ? 'is-active' : ''}`}
            aria-pressed={localTool === 'lasso'}
            onClick={() => setLocalTool('lasso')}
            title="套索选中：圈选笔迹并拖动排版、局部转 LaTeX 或批量删除"
            aria-label="套索选中"
          >
            <Lasso size={13} />
          </button>
          <button
            type="button"
            className={`pl-scratchpad-mini-btn ${localTool === 'pan' ? 'is-active' : ''}`}
            aria-pressed={localTool === 'pan'}
            onClick={() => setLocalTool('pan')}
            title="抓手平移画布（也可按住空格拖动，或双指缩放平移）"
            aria-label="抓手平移"
          >
            <Move size={13} />
          </button>

          <span className="pl-ink-divider" aria-hidden="true" />

          {(localTool === 'pen' || localTool === 'highlighter') && (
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
          <div className="pl-sp-zoom-group" role="group" aria-label="画布缩放控制">
            <button
              type="button"
              className="pl-scratchpad-mini-btn"
              disabled={camera.scale <= MIN_SCALE + 0.01}
              onClick={handleZoomOut}
              title="缩小画布"
              aria-label="缩小"
            >
              <ZoomOut size={13} />
            </button>
            <button
              type="button"
              className="pl-sp-zoom-readout"
              onClick={handleResetZoom}
              title="点击重置为 100%"
              aria-label={`当前缩放 ${zoomPercent}%，点击重置为 100%`}
            >
              {zoomPercent}%
            </button>
            <button
              type="button"
              className="pl-scratchpad-mini-btn"
              disabled={camera.scale >= MAX_SCALE - 0.01}
              onClick={handleZoomIn}
              title="放大画布"
              aria-label="放大"
            >
              <ZoomIn size={13} />
            </button>
            <button
              type="button"
              className="pl-sp-fit-btn"
              onClick={handleFitAll}
              title={hasStrokes ? '缩放并居中全部草稿笔迹' : '回到画布中心 (100%)'}
            >
              <Focus size={12} />
              <span>适应全部</span>
            </button>
          </div>

          {onInputModeChange && (
            <button
              type="button"
              className={`pl-scratchpad-mode-btn ${
                inputMode === 'all_pointers'
                  ? 'is-amber'
                  : inputMode === 'scroll_only'
                    ? 'is-scroll-only'
                    : ''
              }`}
              onClick={() => {
                const nextMode: InkInputMode =
                  inputMode === 'pen_only'
                    ? 'scroll_only'
                    : inputMode === 'scroll_only'
                      ? 'all_pointers'
                      : 'pen_only';
                onInputModeChange(nextMode);
              }}
              title={
                inputMode === 'pen_only'
                  ? '笔写指滚：触控笔书写，单指拖动画布，双指缩放（点击切为纯滑）'
                  : inputMode === 'scroll_only'
                    ? '纯滑：触控笔与手指均直接拖动画布、不落笔（点击切为通用笔）'
                    : '通用笔：手指或被动电容笔均可书写，双指缩放平移（点击切回笔写指滚）'
              }
            >
              {inputMode === 'pen_only' ? (
                <PenTool size={12} />
              ) : inputMode === 'scroll_only' ? (
                <Move size={12} />
              ) : (
                <Hand size={12} />
              )}
              <span>
                {inputMode === 'pen_only'
                  ? '笔写'
                  : inputMode === 'scroll_only'
                    ? '纯滑'
                    : '通用笔'}
              </span>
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

      <div className="pl-scratchpad-canvas-wrap">
        <div
          ref={viewportRef}
          className={`pl-sp-viewport ${viewportCursorClass}`}
          data-scratchpad-viewport="true"
          data-scratchpad-page={pageNum}
          data-scratchpad-scale={camera.scale.toFixed(2)}
          onPointerEnter={() => {
            isHoveredRef.current = true;
          }}
          onPointerLeave={() => {
            isHoveredRef.current = false;
          }}
          onPointerDown={handleViewportPointerDown}
          onPointerMove={handleViewportPointerMove}
          onPointerUp={(e) => finalizeGesture(e, false)}
          onPointerCancel={(e) => finalizeGesture(e, true)}
        >
          <div
            className={`pl-sp-board is-pattern-${pattern}`}
            style={{
              width: SCRATCHPAD_BOARD_SIZE,
              height: SCRATCHPAD_BOARD_SIZE,
              transform: `translate3d(${camera.offsetX.toFixed(2)}px, ${camera.offsetY.toFixed(2)}px, 0) scale(${camera.scale.toFixed(4)})`,
            }}
          >
            {(renderedPaths.hlStatic.length > 0 || renderedPaths.hlSelected.length > 0) && (
              <svg
                className="pl-ink-svg pl-ink-svg-highlighter is-scratchpad-layer"
                viewBox={`0 0 ${SCRATCHPAD_BOARD_SIZE} ${SCRATCHPAD_BOARD_SIZE}`}
                width={SCRATCHPAD_BOARD_SIZE}
                height={SCRATCHPAD_BOARD_SIZE}
                aria-hidden="true"
              >
                {renderedPaths.hlStatic.map((s) => (
                  <path
                    key={s.id}
                    d={s.d}
                    fill="none"
                    stroke={s.color}
                    strokeWidth={s.strokeWidth}
                    strokeOpacity={s.opacity}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                ))}
                {renderedPaths.hlSelected.length > 0 && (
                  <g transform={dragTransform}>
                    {renderedPaths.hlSelected.map((s) => (
                      <path
                        key={s.id}
                        d={s.d}
                        fill="none"
                        stroke={s.color}
                        strokeWidth={s.strokeWidth}
                        strokeOpacity={s.opacity}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    ))}
                  </g>
                )}
              </svg>
            )}

            {(renderedPaths.penStatic.length > 0 || renderedPaths.penSelected.length > 0) && (
              <svg
                className="pl-ink-svg pl-ink-svg-pen is-scratchpad-layer"
                viewBox={`0 0 ${SCRATCHPAD_BOARD_SIZE} ${SCRATCHPAD_BOARD_SIZE}`}
                width={SCRATCHPAD_BOARD_SIZE}
                height={SCRATCHPAD_BOARD_SIZE}
                aria-hidden="true"
              >
                {renderedPaths.penStatic.map((s) => (
                  <path
                    key={s.id}
                    d={s.d}
                    fill="none"
                    stroke={s.color}
                    strokeWidth={s.strokeWidth}
                    strokeOpacity={s.opacity}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                ))}
                {renderedPaths.penSelected.length > 0 && (
                  <g transform={dragTransform}>
                    {renderedPaths.penSelected.map((s) => (
                      <path
                        key={s.id}
                        d={s.d}
                        fill="none"
                        stroke={s.color}
                        strokeWidth={s.strokeWidth}
                        strokeOpacity={s.opacity}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    ))}
                  </g>
                )}
              </svg>
            )}
          </div>

          {!hasStrokes && (
            <div className="pl-scratchpad-empty-hint" aria-hidden="true">
              <span>第 P.{pageNum} 页超大无边推公式画布（2400×2400）</span>
              <small>
                双指缩放平移 · 笔写模式下单指拖动画布 · 套索可圈选拖动排版与局部转 LaTeX
              </small>
            </div>
          )}

          {/* Viewport-sized transient canvas ONLY (never 2400×2400); released to 0x0 on pointerup */}
          <canvas
            ref={activeCanvasRef}
            width={0}
            height={0}
            className={`pl-sp-active-canvas is-scratchpad-layer is-${localTool}-tool`}
            aria-hidden="true"
          />

          {eraserCursor && localTool === 'eraser' && (
            <div
              className="pl-ink-eraser-cursor"
              style={{ left: eraserCursor.x, top: eraserCursor.y }}
              aria-hidden="true"
            />
          )}

          {selectionRectVp && selectedStrokes.length > 0 && (
            <div
              className={`pl-sp-selection-box ${isMovingSelection ? 'is-dragging' : ''}`}
              data-scratchpad-selection-box="true"
              style={{
                left: selectionRectVp.left,
                top: selectionRectVp.top,
                width: selectionRectVp.width,
                height: selectionRectVp.height,
              }}
              title="按住选框内部拖动可整体移动选中笔迹"
            >
              <span className="pl-sp-selection-count">{selectedStrokes.length} 笔</span>
            </div>
          )}

          {selectionBarPos && selectedStrokes.length > 0 && (
            <div
              className="pl-sp-selection-bar"
              role="toolbar"
              aria-label="选中笔迹操作"
              data-ink-ui="true"
              style={{ left: selectionBarPos.left, top: selectionBarPos.top }}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className="pl-ink-lasso-btn is-primary"
                onClick={handleAskSelection}
              >
                <Sparkles size={13} />
                <span>AI 识别选区</span>
              </button>
              <button
                type="button"
                className="pl-ink-lasso-btn is-danger"
                onClick={handleDeleteSelection}
              >
                <Trash2 size={13} />
                <span>删除选中</span>
              </button>
              <button
                type="button"
                className="pl-ink-lasso-btn is-cancel"
                onClick={() => setSelectedIds(new Set())}
                aria-label="取消选中"
              >
                <X size={13} />
                <span>取消</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </section>
  );

  if (isFullscreen && typeof document !== 'undefined') {
    return createPortal(panelNode, document.body);
  }
  return panelNode;
};
