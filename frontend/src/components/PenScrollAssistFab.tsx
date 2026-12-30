import React, { useCallback, useEffect, useRef, useState } from 'react';
import { GripHorizontal, Hand, Move } from 'lucide-react';
import type { InkInputMode } from './InkPageOverlay';

export interface PenScrollFabPosition {
  side: 'left' | 'right';
  topPercent: number;
}

const FAB_POS_STORAGE_KEY = 'paperlens_pen_scroll_fab_pos_v1';
const DEFAULT_FAB_POS: PenScrollFabPosition = {
  side: 'left',
  topPercent: 52,
};

const MIN_TOP_PERCENT = 16;
const MAX_TOP_PERCENT = 78;
const TAP_MAX_DURATION_MS = 280;
const UNLOCK_TAP_MAX_DURATION_MS = 650;
const TAP_MAX_MOVE_PX = 12;

function clampTopPercent(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_FAB_POS.topPercent;
  }
  return Math.max(MIN_TOP_PERCENT, Math.min(MAX_TOP_PERCENT, Math.round(value * 10) / 10));
}

function loadFabPosition(): PenScrollFabPosition {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_FAB_POS };
  }
  try {
    const raw = window.localStorage.getItem(FAB_POS_STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_FAB_POS };
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return { ...DEFAULT_FAB_POS };
    }
    const rec = parsed as Record<string, unknown>;
    const side = rec.side === 'right' ? 'right' : 'left';
    const topPercent =
      typeof rec.topPercent === 'number'
        ? clampTopPercent(rec.topPercent)
        : DEFAULT_FAB_POS.topPercent;
    return { side, topPercent };
  } catch {
    return { ...DEFAULT_FAB_POS };
  }
}

function persistFabPosition(pos: PenScrollFabPosition): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(FAB_POS_STORAGE_KEY, JSON.stringify(pos));
  } catch {
    // Ignore storage quota or private mode errors cleanly.
  }
}

export interface PenScrollAssistFabProps {
  inputMode: InkInputMode;
  isHolding: boolean;
  visible: boolean;
  hasScrolledDuringHoldRef: React.MutableRefObject<boolean>;
  onHoldChange: (holding: boolean) => void;
  onToggleScrollLock: () => void;
  className?: string;
}

interface MainPressSession {
  pointerId: number;
  startX: number;
  startY: number;
  startTime: number;
  wasScrollLocked: boolean;
  startedHold: boolean;
}

interface GripDragSession {
  pointerId: number;
  containerRect: DOMRect;
  offsetYInFab: number;
}

export const PenScrollAssistFab: React.FC<PenScrollAssistFabProps> = ({
  inputMode,
  isHolding,
  visible,
  hasScrolledDuringHoldRef,
  onHoldChange,
  onToggleScrollLock,
  className,
}) => {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const mainBtnRef = useRef<HTMLButtonElement | null>(null);
  const mainPressRef = useRef<MainPressSession | null>(null);
  const gripDragRef = useRef<GripDragSession | null>(null);

  const [pos, setPos] = useState<PenScrollFabPosition>(loadFabPosition);
  const [dragPreview, setDragPreview] = useState<{
    left: number;
    top: number;
    side: 'left' | 'right';
  } | null>(null);

  const isScrollLocked = inputMode === 'scroll_only';

  // Ensure hold state never gets stuck when hidden, blurred, or page switches.
  useEffect(() => {
    if (!visible && mainPressRef.current) {
      const wasHolding = mainPressRef.current.startedHold;
      mainPressRef.current = null;
      if (wasHolding) {
        onHoldChange(false);
      }
    }
  }, [visible, onHoldChange]);

  useEffect(() => {
    const releaseIfNeeded = (): void => {
      if (mainPressRef.current?.startedHold) {
        mainPressRef.current = null;
        onHoldChange(false);
      }
    };
    window.addEventListener('blur', releaseIfNeeded);
    return () => {
      window.removeEventListener('blur', releaseIfNeeded);
      releaseIfNeeded();
    };
  }, [onHoldChange]);

  // Prevent iPadOS Safari multi-touch gestures / callouts on the main hold area itself.
  useEffect(() => {
    const btn = mainBtnRef.current;
    if (!btn || !visible) {
      return;
    }
    const blockTouchDefault = (e: TouchEvent): void => {
      e.preventDefault();
    };
    btn.addEventListener('touchstart', blockTouchDefault, { passive: false });
    btn.addEventListener('touchmove', blockTouchDefault, { passive: false });
    return () => {
      btn.removeEventListener('touchstart', blockTouchDefault);
      btn.removeEventListener('touchmove', blockTouchDefault);
    };
  }, [visible]);

  const handleMainPointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>): void => {
      if (e.button > 0) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic test PointerEvents may not support pointer capture.
      }

      hasScrolledDuringHoldRef.current = false;
      const startedHold = inputMode === 'pen_only';
      mainPressRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startTime: performance.now(),
        wasScrollLocked: inputMode === 'scroll_only',
        startedHold,
      };
      if (startedHold) {
        onHoldChange(true);
      }
    },
    [hasScrolledDuringHoldRef, inputMode, onHoldChange],
  );

  const finalizeMainPress = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>, cancelled: boolean): void => {
      const session = mainPressRef.current;
      if (!session || session.pointerId !== e.pointerId) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Safe to ignore on synthetic events.
      }

      mainPressRef.current = null;
      if (session.startedHold) {
        onHoldChange(false);
      }

      if (cancelled) {
        return;
      }

      const elapsed = performance.now() - session.startTime;
      const moveDist = Math.hypot(e.clientX - session.startX, e.clientY - session.startY);
      const scrolled = hasScrolledDuringHoldRef.current;

      if (session.wasScrollLocked) {
        if (moveDist <= TAP_MAX_MOVE_PX && elapsed <= UNLOCK_TAP_MAX_DURATION_MS) {
          onToggleScrollLock();
        }
        return;
      }

      // In pen_only mode: only a quick tap without pen scrolling locks into scroll_only.
      // Holding longer or scrolling with the pen simply returns cleanly to writing on release.
      if (!scrolled && moveDist <= TAP_MAX_MOVE_PX && elapsed <= TAP_MAX_DURATION_MS) {
        onToggleScrollLock();
      }
    },
    [hasScrolledDuringHoldRef, onHoldChange, onToggleScrollLock],
  );

  const handleGripPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>): void => {
      if (e.button > 0) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();

      const wrapEl = wrapRef.current;
      const parentEl = wrapEl?.offsetParent instanceof HTMLElement ? wrapEl.offsetParent : null;
      if (!wrapEl || !parentEl) {
        return;
      }

      const containerRect = parentEl.getBoundingClientRect();
      const wrapRect = wrapEl.getBoundingClientRect();
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Safe to ignore on synthetic events.
      }

      gripDragRef.current = {
        pointerId: e.pointerId,
        containerRect,
        offsetYInFab: e.clientY - wrapRect.top,
      };
      setDragPreview({
        left: wrapRect.left - containerRect.left,
        top: wrapRect.top - containerRect.top,
        side: pos.side,
      });
    },
    [pos.side],
  );

  const handleGripPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>): void => {
    const drag = gripDragRef.current;
    const wrapEl = wrapRef.current;
    if (!drag || drag.pointerId !== e.pointerId || !wrapEl) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();

    const fabW = wrapEl.offsetWidth || 44;
    const fabH = wrapEl.offsetHeight || 72;
    const relX = e.clientX - drag.containerRect.left - fabW * 0.5;
    const relY = e.clientY - drag.containerRect.top - drag.offsetYInFab;
    const clampedLeft = Math.max(8, Math.min(drag.containerRect.width - fabW - 8, relX));
    const minTop = drag.containerRect.height * (MIN_TOP_PERCENT / 100) - fabH * 0.5;
    const maxTop = drag.containerRect.height * (MAX_TOP_PERCENT / 100) - fabH * 0.5;
    const clampedTop = Math.max(minTop, Math.min(maxTop, relY));
    const centerX = clampedLeft + fabW * 0.5;
    const nextSide: 'left' | 'right' = centerX >= drag.containerRect.width * 0.5 ? 'right' : 'left';

    setDragPreview({
      left: clampedLeft,
      top: clampedTop,
      side: nextSide,
    });
  }, []);

  const finalizeGripDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean): void => {
      const drag = gripDragRef.current;
      const wrapEl = wrapRef.current;
      if (!drag || drag.pointerId !== e.pointerId) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Safe to ignore on synthetic events.
      }

      gripDragRef.current = null;
      if (!cancelled && wrapEl && drag.containerRect.height > 0) {
        const fabW = wrapEl.offsetWidth || 44;
        const fabH = wrapEl.offsetHeight || 72;
        const relX = e.clientX - drag.containerRect.left;
        const relCenterY = e.clientY - drag.containerRect.top - drag.offsetYInFab + fabH * 0.5;
        const nextSide: 'left' | 'right' =
          relX >= drag.containerRect.width * 0.5 ? 'right' : 'left';
        const nextTopPercent = clampTopPercent((relCenterY / drag.containerRect.height) * 100);
        const nextPos: PenScrollFabPosition = { side: nextSide, topPercent: nextTopPercent };
        setPos(nextPos);
        persistFabPosition(nextPos);
        // Keep fabW referenced cleanly for readability if needed later.
        void fabW;
      }
      setDragPreview(null);
    },
    [],
  );

  if (!visible) {
    return null;
  }

  const activeSide = dragPreview ? dragPreview.side : pos.side;
  const wrapStyle: React.CSSProperties = dragPreview
    ? {
        left: `${Math.round(dragPreview.left)}px`,
        top: `${Math.round(dragPreview.top)}px`,
        right: 'auto',
        transform: 'none',
      }
    : {
        top: `${pos.topPercent}%`,
      };

  const label = isHolding ? '滑动中' : isScrollLocked ? '纯滑中' : '笔滑';
  const tooltip = isScrollLocked
    ? '当前已锁定「纯滑」：笔与手均滑动，轻点切回笔写指滚'
    : '按住不放：Apple Pencil 临时变滑动（松手秒回书写）｜轻点：锁定纯滑模式';

  return (
    <div
      ref={wrapRef}
      className={[
        'pl-pen-scroll-fab',
        activeSide === 'right' ? 'is-right' : 'is-left',
        isHolding ? 'is-holding' : '',
        isScrollLocked ? 'is-locked' : '',
        dragPreview ? 'is-dragging' : '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={wrapStyle}
      data-pen-scroll-fab="true"
      data-pen-scroll-side={activeSide}
      data-pen-scroll-state={isHolding ? 'holding' : isScrollLocked ? 'locked' : 'idle'}
      data-no-canvas-pointer="true"
      data-no-longpress="true"
      onClick={(e) => e.stopPropagation()}
    >
      <div
        className="pl-pen-scroll-fab-grip"
        role="presentation"
        title="拖动可调整上下高度或切换左右侧贴边"
        data-pen-scroll-grip="true"
        onPointerDown={handleGripPointerDown}
        onPointerMove={handleGripPointerMove}
        onPointerUp={(e) => finalizeGripDrag(e, false)}
        onPointerCancel={(e) => finalizeGripDrag(e, true)}
      >
        <GripHorizontal size={13} />
      </div>

      <button
        ref={mainBtnRef}
        type="button"
        className="pl-pen-scroll-fab-main"
        aria-pressed={isHolding || isScrollLocked}
        aria-label={tooltip}
        title={tooltip}
        data-pen-scroll-trigger="true"
        onPointerDown={handleMainPointerDown}
        onPointerUp={(e) => finalizeMainPress(e, false)}
        onPointerCancel={(e) => finalizeMainPress(e, true)}
        onContextMenu={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onToggleScrollLock();
          }
        }}
      >
        {isHolding || isScrollLocked ? <Move size={16} /> : <Hand size={16} />}
        <span className="pl-pen-scroll-fab-label">{label}</span>
      </button>
    </div>
  );
};
