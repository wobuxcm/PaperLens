import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MessageCircleQuestion, ScanLine, StickyNote, X } from 'lucide-react';
import type {
  Box,
  InkLayer,
  InkPoint,
  InkStrokeCreateInput,
  InkStrokeItem,
  InkTool,
} from '../research/api';
import {
  buildStrokeSvgPath,
  clamp01,
  compositeCanvasWithInk,
  computeEffectiveStrokeWidth,
  computeLassoBox,
  computeStrokeBbox,
  createStrokeId,
  drawStrokeOnCanvas,
  hitTestStroke,
  maybeStraightenHighlighter,
  simplifyStrokePoints,
  smoothTimedSamples,
  type TimedInkSample,
} from '../utils/inkGeometry';

export type InkActiveTool = 'off' | 'pen' | 'highlighter' | 'eraser' | 'lasso';
export type InkInputMode = 'pen_only' | 'all_pointers' | 'scroll_only';
export type InkLassoActionType = 'ask' | 'quicknote' | 'recognition';

export interface InkLassoActionPayload {
  pageNum: number;
  bbox: Box;
  annotatedImageUrl: string | null;
}

export interface InkPageOverlayProps {
  paperId: string;
  pageNum: number;
  layer: InkLayer;
  strokes: InkStrokeItem[];
  tool: InkActiveTool;
  color: string;
  width: number;
  opacity: number;
  inputMode: InkInputMode;
  penScrollHold?: boolean;
  straightenHighlighter?: boolean;
  visible?: boolean;
  sourceCanvasRef?: React.RefObject<HTMLCanvasElement | null>;
  getSourceCanvas?: () => HTMLCanvasElement | null;
  scratchpadPattern?: 'dots' | 'grid' | 'blank';
  onCommitStroke: (stroke: InkStrokeCreateInput) => void;
  onDeleteStroke: (strokeId: string) => void;
  onLassoAction?: (action: InkLassoActionType, payload: InkLassoActionPayload) => void;
  onTouchFallbackHint?: () => void;
  onPenScrollGesture?: () => void;
  onDrawingChange?: (isDrawing: boolean) => void;
  className?: string;
}

interface SafariTouch extends Touch {
  readonly touchType?: 'direct' | 'stylus';
}

function isStylusTouch(touch: Touch): boolean {
  const candidate = touch as SafariTouch;
  return candidate.touchType === 'stylus';
}

function findScrollContainer(el: HTMLElement | null): HTMLElement | null {
  let cur = el?.parentElement ?? null;
  while (cur) {
    const style = window.getComputedStyle(cur);
    const overflowY = style.overflowY;
    const overflowX = style.overflowX;
    if (
      overflowY === 'auto' ||
      overflowY === 'scroll' ||
      overflowX === 'auto' ||
      overflowX === 'scroll'
    ) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return document.scrollingElement instanceof HTMLElement ? document.scrollingElement : null;
}

interface TouchFallbackCandidate {
  pointerId: number;
  startX: number;
  startY: number;
  startTime: number;
  scrollEl: HTMLElement | null;
  startScrollTop: number;
  startScrollLeft: number;
}

interface LassoPopoverPosition {
  left: number;
  top: number;
}

interface PenScrollDragState {
  pointerId: number;
  scrollEl: HTMLElement | null;
  lastX: number;
  lastY: number;
  lastTime: number;
  vx: number;
  vy: number;
  moved: boolean;
}

const LASSO_POPOVER_EST_WIDTH = 430;
const LASSO_POPOVER_EST_HEIGHT = 48;
const VIEWPORT_MARGIN = 12;

const InkPageOverlayInner: React.FC<InkPageOverlayProps> = ({
  paperId,
  pageNum,
  layer,
  strokes,
  tool,
  color,
  width,
  opacity,
  inputMode,
  penScrollHold = false,
  straightenHighlighter = true,
  visible = true,
  sourceCanvasRef,
  getSourceCanvas,
  scratchpadPattern,
  onCommitStroke,
  onDeleteStroke,
  onLassoAction,
  onTouchFallbackHint,
  onPenScrollGesture,
  onDrawingChange,
  className,
}) => {
  const interactiveRef = useRef<HTMLDivElement | null>(null);
  const activeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({
    width: 720,
    height: 980,
  });
  const [lassoBox, setLassoBox] = useState<Box | null>(null);
  const [lassoPopoverPos, setLassoPopoverPos] = useState<LassoPopoverPosition | null>(null);
  const [eraserCursor, setEraserCursor] = useState<{ x: number; y: number } | null>(null);
  const [isPenScrollingVisual, setIsPenScrollingVisual] = useState(false);

  const activePointerIdRef = useRef<number | null>(null);
  const isDrawingRef = useRef(false);
  const samplesRef = useRef<TimedInkSample[]>([]);
  const lassoPointsRef = useRef<Array<[number, number]>>([]);
  const deletedInGestureRef = useRef<Set<string>>(new Set());
  const lastEraserPointRef = useRef<[number, number] | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const penScrollDragRef = useRef<PenScrollDragState | null>(null);
  const momentumRafRef = useRef<number | null>(null);

  const touchCandidateRef = useRef<TouchFallbackCandidate | null>(null);
  const recentShortTouchTimesRef = useRef<number[]>([]);
  const lastFallbackHintAtRef = useRef(0);

  const strokesRef = useRef(strokes);
  strokesRef.current = strokes;

  const isToolInteractive = visible && tool !== 'off' && inputMode !== 'scroll_only';
  const isPenScrollActive = isToolInteractive && inputMode === 'pen_only' && penScrollHold;
  const needsTransientCanvas =
    isToolInteractive && (tool === 'pen' || tool === 'highlighter' || tool === 'lasso');

  // Measure stage dimensions so SVG strokes stay circular/isotropic under preserveAspectRatio="none".
  useLayoutEffect(() => {
    const el = interactiveRef.current;
    if (!el) return;
    const updateSize = (): void => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setStageSize((prev) =>
          Math.abs(prev.width - rect.width) < 1 && Math.abs(prev.height - rect.height) < 1
            ? prev
            : { width: rect.width, height: rect.height },
        );
      }
    };
    updateSize();
    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver(updateSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Immediately release transient canvas GPU memory (critical for iPadOS Safari ~256MB cap).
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

  const stopScrollMomentum = useCallback((): void => {
    if (momentumRafRef.current !== null) {
      window.cancelAnimationFrame(momentumRafRef.current);
      momentumRafRef.current = null;
    }
  }, []);

  const resetActiveGesture = useCallback((): void => {
    activePointerIdRef.current = null;
    penScrollDragRef.current = null;
    setIsPenScrollingVisual(false);
    if (isDrawingRef.current) {
      isDrawingRef.current = false;
      onDrawingChange?.(false);
    }
    samplesRef.current = [];
    lassoPointsRef.current = [];
    deletedInGestureRef.current.clear();
    lastEraserPointRef.current = null;
    setEraserCursor(null);
    releaseActiveCanvas();
  }, [onDrawingChange, releaseActiveCanvas]);

  // Reset gesture & lasso selection cleanly on tool/page/paper/mode switch or unmount.
  useEffect(() => {
    resetActiveGesture();
    if (tool !== 'lasso' || inputMode === 'scroll_only') {
      setLassoBox(null);
    }
  }, [paperId, pageNum, tool, visible, inputMode, isPenScrollActive, resetActiveGesture]);

  useEffect(
    () => () => {
      stopScrollMomentum();
      releaseActiveCanvas();
    },
    [releaseActiveCanvas, stopScrollMomentum],
  );

  // Compute clamped viewport coordinates for the portaled lasso action popover.
  const updateLassoPopoverPosition = useCallback(
    (box: Box | null): void => {
      if (!box) {
        setLassoPopoverPos(null);
        return;
      }
      const el = interactiveRef.current;
      if (!el) {
        setLassoPopoverPos(null);
        return;
      }
      const rect = el.getBoundingClientRect();
      const boxCenterX = rect.left + ((box[0] + box[2]) * 0.5) * rect.width;
      const boxBottomY = rect.top + box[3] * rect.height;
      const boxTopY = rect.top + box[1] * rect.height;
      const vw = window.innerWidth;
      const vh = window.innerHeight;

      const left = Math.max(
        VIEWPORT_MARGIN,
        Math.min(boxCenterX - LASSO_POPOVER_EST_WIDTH * 0.5, vw - LASSO_POPOVER_EST_WIDTH - VIEWPORT_MARGIN),
      );
      const preferBelow = boxBottomY + 10 + LASSO_POPOVER_EST_HEIGHT <= vh - VIEWPORT_MARGIN;
      const rawTop = preferBelow ? boxBottomY + 10 : boxTopY - LASSO_POPOVER_EST_HEIGHT - 10;
      const top = Math.max(VIEWPORT_MARGIN, Math.min(rawTop, vh - LASSO_POPOVER_EST_HEIGHT - VIEWPORT_MARGIN));

      setLassoPopoverPos({ left, top });
    },
    [],
  );

  useEffect(() => {
    if (!lassoBox) {
      setLassoPopoverPos(null);
      return;
    }
    updateLassoPopoverPosition(lassoBox);
    const onReflow = (): void => updateLassoPopoverPosition(lassoBox);
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setLassoBox(null);
      }
    };
    window.addEventListener('scroll', onReflow, true);
    window.addEventListener('resize', onReflow);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('scroll', onReflow, true);
      window.removeEventListener('resize', onReflow);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [lassoBox, updateLassoPopoverPosition]);

  // Critical iPadOS Safari palm-rejection & stylus scroll prevention via non-passive touch listeners.
  useEffect(() => {
    const el = interactiveRef.current;
    if (!el || !isToolInteractive) {
      return;
    }

    const handleTouchStartOrMove = (e: TouchEvent): void => {
      if (e.target instanceof Element && e.target.closest('[data-ink-ui="true"]')) {
        return;
      }

      if (inputMode === 'pen_only') {
        // Prevent Safari scrolling / Scribble ONLY for stylus touches; let direct finger touches scroll & pinch-zoom natively.
        let hasStylus = false;
        for (let i = 0; i < e.changedTouches.length; i += 1) {
          const touch = e.changedTouches.item(i);
          if (touch && isStylusTouch(touch)) {
            hasStylus = true;
            break;
          }
        }
        if (!hasStylus) {
          for (let i = 0; i < e.touches.length; i += 1) {
            const touch = e.touches.item(i);
            if (touch && isStylusTouch(touch)) {
              hasStylus = true;
              break;
            }
          }
        }
        if (hasStylus) {
          e.preventDefault();
        }
        return;
      }

      // all_pointers mode: single-touch draws without scrolling; 2+ fingers cancel active stroke so pinch-zoom still works.
      if (e.touches.length === 1) {
        e.preventDefault();
      } else if (e.touches.length >= 2 && isDrawingRef.current) {
        resetActiveGesture();
      }
    };

    el.addEventListener('touchstart', handleTouchStartOrMove, { passive: false });
    el.addEventListener('touchmove', handleTouchStartOrMove, { passive: false });
    return () => {
      el.removeEventListener('touchstart', handleTouchStartOrMove);
      el.removeEventListener('touchmove', handleTouchStartOrMove);
    };
  }, [inputMode, isToolInteractive, resetActiveGesture]);

  const toNormalized = useCallback((clientX: number, clientY: number): [number, number] | null => {
    const el = interactiveRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return [
      clamp01((clientX - rect.left) / rect.width),
      clamp01((clientY - rect.top) / rect.height),
    ];
  }, []);

  const paintTransientCanvas = useCallback((): void => {
    rafIdRef.current = null;
    const canvas = activeCanvasRef.current;
    if (!canvas || canvas.width === 0 || canvas.height === 0) {
      return;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const cw = canvas.width;
    const ch = canvas.height;
    ctx.clearRect(0, 0, cw, ch);

    if (tool === 'lasso') {
      const pts = lassoPointsRef.current;
      if (pts.length < 2) return;

      const box = computeLassoBox(pts);
      ctx.save();
      if (box) {
        const bx = box[0] * cw;
        const by = box[1] * ch;
        const bw = (box[2] - box[0]) * cw;
        const bh = (box[3] - box[1]) * ch;
        ctx.fillStyle = 'rgba(37, 99, 235, 0.08)';
        ctx.fillRect(bx, by, bw, bh);
        ctx.strokeStyle = 'rgba(37, 99, 235, 0.78)';
        ctx.lineWidth = Math.max(1.5, cw * 0.0022);
        ctx.setLineDash([Math.max(6, cw * 0.01), Math.max(4, cw * 0.007)]);
        ctx.strokeRect(bx, by, bw, bh);
      }

      ctx.setLineDash([]);
      ctx.strokeStyle = 'rgba(37, 99, 235, 0.55)';
      ctx.lineWidth = Math.max(1.5, cw * 0.002);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      const first = pts[0];
      if (first) {
        ctx.moveTo(first[0] * cw, first[1] * ch);
        for (let i = 1; i < pts.length; i += 1) {
          const pt = pts[i];
          if (pt) ctx.lineTo(pt[0] * cw, pt[1] * ch);
        }
      }
      ctx.stroke();
      ctx.restore();
      return;
    }

    if (tool !== 'pen' && tool !== 'highlighter') {
      return;
    }
    const rawSamples = samplesRef.current;
    if (rawSamples.length === 0) {
      return;
    }
    const livePoints: InkPoint[] = smoothTimedSamples(rawSamples, tool);
    drawStrokeOnCanvas(
      ctx,
      livePoints,
      {
        tool,
        color,
        widthPx: Math.max(1, width * cw),
        opacity,
      },
      (nx, ny) => [nx * cw, ny * ch],
    );
  }, [color, opacity, tool, width]);

  const scheduleCanvasPaint = useCallback((): void => {
    if (rafIdRef.current !== null) {
      return;
    }
    rafIdRef.current = window.requestAnimationFrame(paintTransientCanvas);
  }, [paintTransientCanvas]);

  const runEraserSweep = useCallback(
    (nx: number, ny: number): void => {
      const aspectRatio = stageSize.width > 0 ? stageSize.height / stageSize.width : 1;
      const eraserRadius = Math.max(0.016, 14 / Math.max(320, stageSize.width));
      const prev = lastEraserPointRef.current;
      const testPoints: Array<[number, number]> = [[nx, ny]];

      if (prev) {
        const dist = Math.hypot(nx - prev[0], (ny - prev[1]) * aspectRatio);
        const steps = Math.min(18, Math.floor(dist / 0.008));
        for (let s = 1; s < steps; s += 1) {
          const t = s / steps;
          testPoints.push([prev[0] + (nx - prev[0]) * t, prev[1] + (ny - prev[1]) * t]);
        }
      }
      lastEraserPointRef.current = [nx, ny];

      const currentStrokes = strokesRef.current;
      for (const stroke of currentStrokes) {
        if (deletedInGestureRef.current.has(stroke.id)) {
          continue;
        }
        for (const [tx, ty] of testPoints) {
          if (hitTestStroke(stroke, tx, ty, eraserRadius, aspectRatio)) {
            deletedInGestureRef.current.add(stroke.id);
            onDeleteStroke(stroke.id);
            break;
          }
        }
      }
    },
    [onDeleteStroke, stageSize.height, stageSize.width],
  );

  const shouldAcceptPointer = useCallback(
    (pointerType: string): boolean => {
      if (inputMode === 'scroll_only') {
        return false;
      }
      if (inputMode === 'all_pointers') {
        return true;
      }
      // pen_only ("笔写指滚"): reject finger/palm touches so iPadOS scrolls & pinches natively;
      // active styluses ('pen') and desktop/trackpad mice ('mouse') continue to write cleanly.
      return pointerType !== 'touch';
    },
    [inputMode],
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>): void => {
      if (!isToolInteractive) {
        return;
      }
      if (e.target instanceof Element && e.target.closest('[data-ink-ui="true"]')) {
        return;
      }
      if (e.button > 0) {
        return;
      }

      // While holding the side Pen-Scroll Assist FAB in pen_only mode, drive the scroll
      // container directly from stylus/mouse deltas to bypass WebKit's multi-touch native scroll lock.
      if (isPenScrollActive) {
        if (!shouldAcceptPointer(e.pointerType)) {
          return;
        }
        if (penScrollDragRef.current !== null && penScrollDragRef.current.pointerId !== e.pointerId) {
          return;
        }
        stopScrollMomentum();
        e.preventDefault();
        e.stopPropagation();
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // Synthetic test PointerEvents may not support pointer capture; safe to ignore.
        }
        const scrollEl = findScrollContainer(interactiveRef.current);
        penScrollDragRef.current = {
          pointerId: e.pointerId,
          scrollEl,
          lastX: e.clientX,
          lastY: e.clientY,
          lastTime: performance.now(),
          vx: 0,
          vy: 0,
          moved: false,
        };
        setIsPenScrollingVisual(true);
        return;
      }

      // In pen_only mode, track short non-scrolling touch attempts to suggest switching to all_pointers
      // for passive capacitive third-party styluses that report pointerType === 'touch'.
      if (!shouldAcceptPointer(e.pointerType)) {
        if (e.pointerType === 'touch' && onTouchFallbackHint) {
          const scrollEl = findScrollContainer(interactiveRef.current);
          touchCandidateRef.current = {
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            startTime: performance.now(),
            scrollEl,
            startScrollTop: scrollEl?.scrollTop ?? 0,
            startScrollLeft: scrollEl?.scrollLeft ?? 0,
          };
        }
        return;
      }

      stopScrollMomentum();

      if (activePointerIdRef.current !== null && activePointerIdRef.current !== e.pointerId) {
        return;
      }

      const pt = toNormalized(e.clientX, e.clientY);
      if (!pt) {
        return;
      }

      e.preventDefault();
      e.stopPropagation();

      if (lassoBox) {
        setLassoBox(null);
      }

      activePointerIdRef.current = e.pointerId;
      isDrawingRef.current = true;
      onDrawingChange?.(true);

      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic test PointerEvents may not support pointer capture; safe to ignore.
      }

      if (tool === 'eraser') {
        deletedInGestureRef.current.clear();
        lastEraserPointRef.current = null;
        const rect = e.currentTarget.getBoundingClientRect();
        setEraserCursor({ x: e.clientX - rect.left, y: e.clientY - rect.top });
        runEraserSweep(pt[0], pt[1]);
        return;
      }

      // Size transient active <canvas> synchronously right as stroke begins.
      const canvas = activeCanvasRef.current;
      const el = interactiveRef.current;
      if (canvas && el) {
        const rect = el.getBoundingClientRect();
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.max(1, Math.round(rect.width * dpr));
        canvas.height = Math.max(1, Math.round(rect.height * dpr));
      }

      if (tool === 'lasso') {
        lassoPointsRef.current = [pt];
        paintTransientCanvas();
        return;
      }

      samplesRef.current = [
        {
          x: pt[0],
          y: pt[1],
          pressure: Number.isFinite(e.pressure) ? e.pressure : 0.5,
          t: performance.now(),
        },
      ];
      paintTransientCanvas();
    },
    [
      isPenScrollActive,
      isToolInteractive,
      lassoBox,
      onDrawingChange,
      onTouchFallbackHint,
      paintTransientCanvas,
      runEraserSweep,
      shouldAcceptPointer,
      stopScrollMomentum,
      toNormalized,
      tool,
    ],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>): void => {
      const scrollDrag = penScrollDragRef.current;
      if (scrollDrag && scrollDrag.pointerId === e.pointerId) {
        e.preventDefault();
        e.stopPropagation();
        const dx = e.clientX - scrollDrag.lastX;
        const dy = e.clientY - scrollDrag.lastY;
        const now = performance.now();
        const dt = Math.max(4, now - scrollDrag.lastTime);

        if (scrollDrag.scrollEl) {
          scrollDrag.scrollEl.scrollTop -= dy;
          scrollDrag.scrollEl.scrollLeft -= dx;
        }
        scrollDrag.vx = scrollDrag.vx * 0.45 + (dx / dt) * 0.55;
        scrollDrag.vy = scrollDrag.vy * 0.45 + (dy / dt) * 0.55;
        scrollDrag.lastX = e.clientX;
        scrollDrag.lastY = e.clientY;
        scrollDrag.lastTime = now;

        if (!scrollDrag.moved && Math.hypot(dx, dy) >= 2) {
          scrollDrag.moved = true;
          onPenScrollGesture?.();
        }
        return;
      }

      if (!isDrawingRef.current || activePointerIdRef.current !== e.pointerId) {
        return;
      }

      e.preventDefault();
      e.stopPropagation();

      const rawEvent = e.nativeEvent;
      const coalesced =
        typeof rawEvent.getCoalescedEvents === 'function' ? rawEvent.getCoalescedEvents() : null;
      const events: readonly PointerEvent[] =
        coalesced && coalesced.length > 0 ? coalesced : [rawEvent];

      if (tool === 'eraser') {
        const rect = e.currentTarget.getBoundingClientRect();
        setEraserCursor({ x: e.clientX - rect.left, y: e.clientY - rect.top });
        for (const ev of events) {
          const pt = toNormalized(ev.clientX, ev.clientY);
          if (pt) {
            runEraserSweep(pt[0], pt[1]);
          }
        }
        return;
      }

      if (tool === 'lasso') {
        for (const ev of events) {
          const pt = toNormalized(ev.clientX, ev.clientY);
          if (pt) {
            lassoPointsRef.current.push(pt);
          }
        }
        scheduleCanvasPaint();
        return;
      }

      const now = performance.now();
      for (let i = 0; i < events.length; i += 1) {
        const ev = events[i];
        if (!ev) continue;
        const pt = toNormalized(ev.clientX, ev.clientY);
        if (!pt) continue;
        samplesRef.current.push({
          x: pt[0],
          y: pt[1],
          pressure: Number.isFinite(ev.pressure) ? ev.pressure : 0.5,
          t: Number.isFinite(ev.timeStamp) && ev.timeStamp > 0 ? ev.timeStamp : now + i * 0.5,
        });
      }
      scheduleCanvasPaint();
    },
    [onPenScrollGesture, runEraserSweep, scheduleCanvasPaint, toNormalized, tool],
  );

  const finalizeStroke = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean): void => {
      const scrollDrag = penScrollDragRef.current;
      if (scrollDrag && scrollDrag.pointerId === e.pointerId) {
        e.preventDefault();
        e.stopPropagation();
        try {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        } catch {
          // Ignore release errors on synthetic events.
        }
        penScrollDragRef.current = null;
        setIsPenScrollingVisual(false);

        const elapsedSinceLastMove = performance.now() - scrollDrag.lastTime;
        const speed = Math.hypot(scrollDrag.vx, scrollDrag.vy);
        if (!cancelled && scrollDrag.scrollEl && elapsedSinceLastMove < 90 && speed > 0.08) {
          const targetScrollEl = scrollDrag.scrollEl;
          let vx = Math.max(-3.5, Math.min(3.5, scrollDrag.vx));
          let vy = Math.max(-3.5, Math.min(3.5, scrollDrag.vy));
          let prevTs = performance.now();

          const stepMomentum = (ts: number): void => {
            const frameDt = Math.min(32, Math.max(4, ts - prevTs));
            prevTs = ts;
            const prevTop = targetScrollEl.scrollTop;
            const prevLeft = targetScrollEl.scrollLeft;
            targetScrollEl.scrollTop -= vy * frameDt;
            targetScrollEl.scrollLeft -= vx * frameDt;
            const decay = Math.pow(0.92, frameDt / 16);
            vx *= decay;
            vy *= decay;
            const movedScroll =
              Math.abs(targetScrollEl.scrollTop - prevTop) > 0.1 ||
              Math.abs(targetScrollEl.scrollLeft - prevLeft) > 0.1;
            if (!movedScroll || Math.hypot(vx, vy) < 0.03) {
              momentumRafRef.current = null;
              return;
            }
            momentumRafRef.current = window.requestAnimationFrame(stepMomentum);
          };
          stopScrollMomentum();
          momentumRafRef.current = window.requestAnimationFrame(stepMomentum);
        }
        return;
      }

      // Check touch fallback candidate when user was rejected in pen_only mode.
      const candidate = touchCandidateRef.current;
      if (candidate && candidate.pointerId === e.pointerId) {
        touchCandidateRef.current = null;
        if (!cancelled && inputMode === 'pen_only' && onTouchFallbackHint) {
          const now = performance.now();
          const elapsed = now - candidate.startTime;
          const dist = Math.hypot(e.clientX - candidate.startX, e.clientY - candidate.startY);
          const scrollDy = Math.abs((candidate.scrollEl?.scrollTop ?? 0) - candidate.startScrollTop);
          const scrollDx = Math.abs((candidate.scrollEl?.scrollLeft ?? 0) - candidate.startScrollLeft);
          if (elapsed < 950 && dist >= 6 && dist <= 180 && scrollDy < 4 && scrollDx < 4) {
            const recent = recentShortTouchTimesRef.current.filter((t) => now - t < 9000);
            recent.push(now);
            recentShortTouchTimesRef.current = recent;
            if (recent.length >= 2 && now - lastFallbackHintAtRef.current > 25000) {
              lastFallbackHintAtRef.current = now;
              recentShortTouchTimesRef.current = [];
              onTouchFallbackHint();
            }
          }
        }
      }

      if (!isDrawingRef.current || activePointerIdRef.current !== e.pointerId) {
        return;
      }

      e.preventDefault();
      e.stopPropagation();

      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore release errors on synthetic events.
      }

      const finalTool = tool;
      const finalSamples = samplesRef.current;
      const finalLassoPoints = lassoPointsRef.current;

      // Always release active canvas memory immediately when stroke finishes.
      resetActiveGesture();

      if (cancelled) {
        return;
      }

      if (finalTool === 'lasso') {
        const box = computeLassoBox(finalLassoPoints);
        if (box) {
          setLassoBox(box);
        }
        return;
      }

      if (finalTool !== 'pen' && finalTool !== 'highlighter') {
        return;
      }

      if (finalSamples.length === 0) {
        return;
      }

      const inkTool: InkTool = finalTool;
      const smoothed = smoothTimedSamples(finalSamples, inkTool);
      let processed = simplifyStrokePoints(smoothed, inkTool === 'highlighter' ? 0.002 : 0.0014);
      if (inkTool === 'highlighter') {
        processed = maybeStraightenHighlighter(processed, straightenHighlighter);
      }
      if (processed.length === 0) {
        return;
      }

      const bbox = computeStrokeBbox(processed);
      onCommitStroke({
        id: createStrokeId(),
        page_num: pageNum,
        layer,
        tool: inkTool,
        color,
        width: Math.max(0.0005, Math.min(0.08, Number(width.toFixed(5)))),
        opacity: Math.max(0.05, Math.min(1, Number(opacity.toFixed(3)))),
        points: processed,
        bbox,
      });
    },
    [
      color,
      inputMode,
      layer,
      onCommitStroke,
      onTouchFallbackHint,
      opacity,
      pageNum,
      resetActiveGesture,
      stopScrollMomentum,
      straightenHighlighter,
      tool,
      width,
    ],
  );

  const handleLassoAction = useCallback(
    (action: InkLassoActionType): void => {
      if (!lassoBox) return;
      const sourceCanvas = sourceCanvasRef?.current ?? getSourceCanvas?.() ?? null;
      const annotatedImageUrl = compositeCanvasWithInk(sourceCanvas, strokesRef.current, lassoBox, {
        background: '#ffffff',
        pattern: layer === 'scratchpad' ? scratchpadPattern : undefined,
        pageWidthPx: stageSize.width,
        pageHeightPx: stageSize.height,
      });
      const currentBox = lassoBox;
      setLassoBox(null);
      onLassoAction?.(action, {
        pageNum,
        bbox: currentBox,
        annotatedImageUrl,
      });
    },
    [
      getSourceCanvas,
      lassoBox,
      layer,
      onLassoAction,
      pageNum,
      scratchpadPattern,
      sourceCanvasRef,
      stageSize.height,
      stageSize.width,
    ],
  );

  const { highlighterPaths, penPaths } = useMemo(() => {
    const hl: Array<{ id: string; d: string; color: string; strokeWidth: number; opacity: number }> = [];
    const pen: Array<{ id: string; d: string; color: string; strokeWidth: number; opacity: number }> = [];
    for (const stroke of strokes) {
      if (stroke.points.length === 0) continue;
      const d = buildStrokeSvgPath(stroke.points, 1000, 1000);
      if (!d) continue;
      const item = {
        id: stroke.id,
        d,
        color: stroke.color,
        strokeWidth: computeEffectiveStrokeWidth(stroke, stageSize.width),
        opacity: stroke.opacity,
      };
      if (stroke.tool === 'highlighter') {
        hl.push(item);
      } else {
        pen.push(item);
      }
    }
    return { highlighterPaths: hl, penPaths: pen };
  }, [strokes, stageSize.width]);

  const layerModifier = layer === 'pdf' ? 'is-pdf-layer' : 'is-scratchpad-layer';
  const interactiveClasses = [
    'pl-ink-interactive-layer',
    layerModifier,
    isToolInteractive ? `is-active is-tool-${tool}` : 'is-idle',
    isToolInteractive ? (inputMode === 'pen_only' ? 'is-pen-only' : 'is-all-pointers') : '',
    isPenScrollActive ? 'is-pen-scroll-hold' : '',
    isPenScrollingVisual ? 'is-pen-scrolling' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <>
      {visible && highlighterPaths.length > 0 && (
        <svg
          className={`pl-ink-svg pl-ink-svg-highlighter ${layerModifier}`}
          viewBox="0 0 1000 1000"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          {highlighterPaths.map((s) => (
            <path
              key={s.id}
              d={s.d}
              fill="none"
              stroke={s.color}
              strokeWidth={s.strokeWidth}
              strokeOpacity={s.opacity}
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
      )}

      {visible && penPaths.length > 0 && (
        <svg
          className={`pl-ink-svg pl-ink-svg-pen ${layerModifier}`}
          viewBox="0 0 1000 1000"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          {penPaths.map((s) => (
            <path
              key={s.id}
              d={s.d}
              fill="none"
              stroke={s.color}
              strokeWidth={s.strokeWidth}
              strokeOpacity={s.opacity}
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
      )}

      {needsTransientCanvas && (
        <canvas
          ref={activeCanvasRef}
          width={0}
          height={0}
          className={`pl-ink-active-canvas ${layerModifier} is-${tool}-tool`}
          aria-hidden="true"
        />
      )}

      <div
        ref={interactiveRef}
        className={interactiveClasses}
        data-ink-layer={layer}
        data-ink-page={pageNum}
        data-no-longpress={isToolInteractive ? 'true' : undefined}
        data-no-canvas-pointer={isToolInteractive ? 'true' : undefined}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => finalizeStroke(e, false)}
        onPointerCancel={(e) => finalizeStroke(e, true)}
      >
        {eraserCursor && tool === 'eraser' && (
          <div
            className="pl-ink-eraser-cursor"
            style={{ left: eraserCursor.x, top: eraserCursor.y }}
            aria-hidden="true"
          />
        )}

        {lassoBox && (
          <div
            className="pl-ink-lasso-box"
            style={{
              left: `${(lassoBox[0] * 100).toFixed(3)}%`,
              top: `${(lassoBox[1] * 100).toFixed(3)}%`,
              width: `${((lassoBox[2] - lassoBox[0]) * 100).toFixed(3)}%`,
              height: `${((lassoBox[3] - lassoBox[1]) * 100).toFixed(3)}%`,
            }}
          />
        )}
      </div>

      {lassoBox &&
        lassoPopoverPos &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="pl-ink-lasso-popover"
            role="toolbar"
            aria-label="圈选区域操作"
            data-ink-ui="true"
            data-no-longpress="true"
            data-no-canvas-pointer="true"
            style={{ left: lassoPopoverPos.left, top: lassoPopoverPos.top }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="pl-ink-lasso-btn is-primary"
              onClick={() => handleLassoAction('ask')}
            >
              <MessageCircleQuestion size={14} />
              <span>问 AI（含手写图）</span>
            </button>
            <button
              type="button"
              className="pl-ink-lasso-btn"
              onClick={() => handleLassoAction('quicknote')}
            >
              <StickyNote size={14} />
              <span>速记 / 记笔记</span>
            </button>
            <button
              type="button"
              className="pl-ink-lasso-btn"
              onClick={() => handleLassoAction('recognition')}
            >
              <ScanLine size={14} />
              <span>框选解析 / OCR</span>
            </button>
            <button
              type="button"
              className="pl-ink-lasso-btn is-cancel"
              onClick={() => setLassoBox(null)}
              aria-label="取消圈选"
              title="取消 (Esc)"
            >
              <X size={14} />
              <span>取消</span>
            </button>
          </div>,
          document.body,
        )}
    </>
  );
};

export const InkPageOverlay = React.memo(InkPageOverlayInner);
