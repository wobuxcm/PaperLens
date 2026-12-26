import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export type LongPressPointerType = 'touch' | 'pen';

export interface LongPressTriggerDetail<TPayload = undefined> {
  clientX: number;
  clientY: number;
  pointerType: LongPressPointerType;
  target: EventTarget | null;
  payload: TPayload;
}

export interface LongPressRingState {
  visible: boolean;
  x: number;
  y: number;
  durationMs: number;
  key: number;
}

export interface UseLongPressOptions<TPayload = undefined> {
  disabled?: boolean;
  delayMs?: number;
  ringDelayMs?: number;
  moveThresholdPx?: number;
  onTrigger: (detail: LongPressTriggerDetail<TPayload>) => void;
}

export interface LongPressBindHandlers {
  onPointerDown: (e: React.PointerEvent<Element>) => void;
  onPointerMove: (e: React.PointerEvent<Element>) => void;
  onPointerUp: (e: React.PointerEvent<Element>) => void;
  onPointerCancel: (e: React.PointerEvent<Element>) => void;
  onPointerLeave: (e: React.PointerEvent<Element>) => void;
}

export interface UseLongPressResult<TPayload = undefined> {
  ring: LongPressRingState;
  isPressing: boolean;
  cancel: () => void;
  consumeSuppressedClick: () => boolean;
  start: (
    event: React.PointerEvent<Element> | PointerEvent,
    ...args: TPayload extends undefined ? [payload?: TPayload] : [payload: TPayload]
  ) => void;
  bind: (
    ...args: TPayload extends undefined ? [payload?: TPayload] : [payload: TPayload]
  ) => LongPressBindHandlers;
}

const DEFAULT_DELAY_MS = 450;
const DEFAULT_RING_DELAY_MS = 150;
const DEFAULT_MOVE_THRESHOLD_PX = 8;
const CLICK_SUPPRESS_WINDOW_MS = 420;
const CLICK_SUPPRESS_RADIUS_PX = 28;

const INITIAL_RING_STATE: LongPressRingState = {
  visible: false,
  x: 0,
  y: 0,
  durationMs: DEFAULT_DELAY_MS - DEFAULT_RING_DELAY_MS,
  key: 0,
};

function isTouchOrPen(pointerType: string): pointerType is LongPressPointerType {
  return pointerType === 'touch' || pointerType === 'pen';
}

function shouldIgnoreTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  return Boolean(
    target.closest('[data-no-longpress="true"], input, textarea, select, [contenteditable="true"]'),
  );
}

function triggerSubtleHaptic(): void {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') {
    return;
  }
  const activation: { readonly hasBeenActive?: boolean } | undefined = navigator.userActivation;
  // Chrome logs a console intervention error if vibrate() runs before sticky user activation.
  if (activation?.hasBeenActive !== true) {
    return;
  }
  try {
    navigator.vibrate(12);
  } catch {
    // Vibration is optional and unsupported on Safari; ignore safely.
  }
}

interface ActivePressSession<TPayload> {
  pointerId: number;
  pointerType: LongPressPointerType;
  startX: number;
  startY: number;
  target: EventTarget | null;
  payload: TPayload;
  triggered: boolean;
}

interface ClickSuppressionState {
  active: boolean;
  until: number;
  x: number;
  y: number;
}

export function useLongPress<TPayload = undefined>(
  options: UseLongPressOptions<TPayload>,
): UseLongPressResult<TPayload> {
  const {
    disabled = false,
    delayMs = DEFAULT_DELAY_MS,
    ringDelayMs = DEFAULT_RING_DELAY_MS,
    moveThresholdPx = DEFAULT_MOVE_THRESHOLD_PX,
    onTrigger,
  } = options;

  const [ring, setRing] = useState<LongPressRingState>(INITIAL_RING_STATE);
  const [isPressing, setIsPressing] = useState(false);

  const onTriggerRef = useRef(onTrigger);
  onTriggerRef.current = onTrigger;

  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  const sessionRef = useRef<ActivePressSession<TPayload> | null>(null);
  const triggerTimerRef = useRef<number | null>(null);
  const ringTimerRef = useRef<number | null>(null);
  const ringKeyRef = useRef(0);
  const suppressRef = useRef<ClickSuppressionState>({
    active: false,
    until: 0,
    x: 0,
    y: 0,
  });

  const clearTimers = useCallback((): void => {
    if (triggerTimerRef.current !== null) {
      window.clearTimeout(triggerTimerRef.current);
      triggerTimerRef.current = null;
    }
    if (ringTimerRef.current !== null) {
      window.clearTimeout(ringTimerRef.current);
      ringTimerRef.current = null;
    }
  }, []);

  const hideRing = useCallback((): void => {
    setRing((prev) => (prev.visible ? { ...prev, visible: false } : prev));
  }, []);

  const cancel = useCallback((): void => {
    clearTimers();
    sessionRef.current = null;
    setIsPressing(false);
    hideRing();
  }, [clearTimers, hideRing]);

  useEffect(() => {
    if (disabled) {
      cancel();
    }
  }, [disabled, cancel]);

  const armClickSuppression = useCallback((x: number, y: number): void => {
    suppressRef.current = {
      active: true,
      until: performance.now() + CLICK_SUPPRESS_WINDOW_MS,
      x,
      y,
    };
  }, []);

  const consumeSuppressedClick = useCallback((): boolean => {
    const state = suppressRef.current;
    if (!state.active) {
      return false;
    }
    state.active = false;
    return performance.now() <= state.until;
  }, []);

  useEffect(() => {
    const handleWindowPointerDown = (e: PointerEvent): void => {
      const session = sessionRef.current;
      if (!session) {
        return;
      }
      // Second finger (pinch-zoom) cancels long-press immediately.
      if (e.pointerId !== session.pointerId) {
        cancel();
      }
    };

    const handleWindowPointerMove = (e: PointerEvent): void => {
      const session = sessionRef.current;
      if (!session || e.pointerId !== session.pointerId) {
        return;
      }
      const dx = e.clientX - session.startX;
      const dy = e.clientY - session.startY;
      if (dx * dx + dy * dy > moveThresholdPx * moveThresholdPx) {
        cancel();
      }
    };

    const handleWindowPointerEnd = (e: PointerEvent): void => {
      const session = sessionRef.current;
      if (!session || e.pointerId !== session.pointerId) {
        return;
      }
      if (session.triggered) {
        armClickSuppression(session.startX, session.startY);
      }
      cancel();
    };

    const handleWindowScroll = (): void => {
      if (sessionRef.current) {
        cancel();
      }
    };

    const handleWindowClickCapture = (e: MouseEvent): void => {
      const state = suppressRef.current;
      if (!state.active) {
        return;
      }
      if (performance.now() > state.until) {
        state.active = false;
        return;
      }
      // Never swallow an intentional click inside an already-opened QuickNotePopover or dialog.
      if (e.target instanceof Element && e.target.closest('.quick-note-popover, [role="dialog"]')) {
        state.active = false;
        return;
      }
      const dx = e.clientX - state.x;
      const dy = e.clientY - state.y;
      if (dx * dx + dy * dy <= CLICK_SUPPRESS_RADIUS_PX * CLICK_SUPPRESS_RADIUS_PX) {
        state.active = false;
        e.preventDefault();
        e.stopPropagation();
      }
    };

    const handleWindowContextMenuCapture = (e: MouseEvent): void => {
      const state = suppressRef.current;
      const session = sessionRef.current;
      // Suppress only synthetic iPadOS touch/pen contextmenu immediately around our triggered long-press.
      const isActiveTouchSession = session !== null && session.triggered;
      const isRecentTouchTrigger = state.active && performance.now() <= state.until;
      if (!isActiveTouchSession && !isRecentTouchTrigger) {
        return;
      }
      const dx = e.clientX - (session?.startX ?? state.x);
      const dy = e.clientY - (session?.startY ?? state.y);
      if (dx * dx + dy * dy <= CLICK_SUPPRESS_RADIUS_PX * CLICK_SUPPRESS_RADIUS_PX) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    window.addEventListener('pointerdown', handleWindowPointerDown, true);
    window.addEventListener('pointermove', handleWindowPointerMove, true);
    window.addEventListener('pointerup', handleWindowPointerEnd, true);
    window.addEventListener('pointercancel', handleWindowPointerEnd, true);
    window.addEventListener('scroll', handleWindowScroll, true);
    window.addEventListener('click', handleWindowClickCapture, true);
    window.addEventListener('contextmenu', handleWindowContextMenuCapture, true);

    return () => {
      window.removeEventListener('pointerdown', handleWindowPointerDown, true);
      window.removeEventListener('pointermove', handleWindowPointerMove, true);
      window.removeEventListener('pointerup', handleWindowPointerEnd, true);
      window.removeEventListener('pointercancel', handleWindowPointerEnd, true);
      window.removeEventListener('scroll', handleWindowScroll, true);
      window.removeEventListener('click', handleWindowClickCapture, true);
      window.removeEventListener('contextmenu', handleWindowContextMenuCapture, true);
    };
  }, [armClickSuppression, cancel, moveThresholdPx]);

  useEffect(() => () => clearTimers(), [clearTimers]);

  const start = useCallback(
    (
      event: React.PointerEvent<Element> | PointerEvent,
      ...args: TPayload extends undefined ? [payload?: TPayload] : [payload: TPayload]
    ): void => {
      if (disabledRef.current) {
        return;
      }
      if (!isTouchOrPen(event.pointerType)) {
        return;
      }
      if (event.isPrimary === false) {
        cancel();
        return;
      }
      if (event.button > 0) {
        return;
      }
      if (shouldIgnoreTarget(event.target)) {
        return;
      }

      clearTimers();
      const payload = args[0] as TPayload;
      const startX = event.clientX;
      const startY = event.clientY;
      const session: ActivePressSession<TPayload> = {
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        startX,
        startY,
        target: event.target,
        payload,
        triggered: false,
      };
      sessionRef.current = session;
      setIsPressing(true);

      const safeRingDelay = Math.max(0, Math.min(ringDelayMs, delayMs));
      const fillDuration = Math.max(80, delayMs - safeRingDelay);

      ringTimerRef.current = window.setTimeout(() => {
        if (sessionRef.current !== session || disabledRef.current) {
          return;
        }
        ringKeyRef.current += 1;
        setRing({
          visible: true,
          x: session.startX,
          y: session.startY,
          durationMs: fillDuration,
          key: ringKeyRef.current,
        });
      }, safeRingDelay);

      triggerTimerRef.current = window.setTimeout(() => {
        if (sessionRef.current !== session || disabledRef.current) {
          return;
        }
        session.triggered = true;
        armClickSuppression(session.startX, session.startY);
        hideRing();
        setIsPressing(false);
        triggerSubtleHaptic();
        onTriggerRef.current({
          clientX: session.startX,
          clientY: session.startY,
          pointerType: session.pointerType,
          target: session.target,
          payload: session.payload,
        });
      }, delayMs);
    },
    [armClickSuppression, cancel, clearTimers, delayMs, hideRing, ringDelayMs],
  );

  const bind = useCallback(
    (
      ...args: TPayload extends undefined ? [payload?: TPayload] : [payload: TPayload]
    ): LongPressBindHandlers => ({
      onPointerDown: (e: React.PointerEvent<Element>) => {
        start(e, ...args);
      },
      onPointerMove: (e: React.PointerEvent<Element>) => {
        const session = sessionRef.current;
        if (!session || e.pointerId !== session.pointerId) {
          return;
        }
        const dx = e.clientX - session.startX;
        const dy = e.clientY - session.startY;
        if (dx * dx + dy * dy > moveThresholdPx * moveThresholdPx) {
          cancel();
        }
      },
      onPointerUp: (e: React.PointerEvent<Element>) => {
        const session = sessionRef.current;
        if (!session || e.pointerId !== session.pointerId) {
          return;
        }
        if (session.triggered) {
          armClickSuppression(session.startX, session.startY);
        }
        cancel();
      },
      onPointerCancel: (e: React.PointerEvent<Element>) => {
        const session = sessionRef.current;
        if (session && e.pointerId === session.pointerId) {
          cancel();
        }
      },
      onPointerLeave: (e: React.PointerEvent<Element>) => {
        const session = sessionRef.current;
        if (session && e.pointerId === session.pointerId && !session.triggered) {
          cancel();
        }
      },
    }),
    [armClickSuppression, cancel, moveThresholdPx, start],
  );

  return {
    ring,
    isPressing,
    cancel,
    consumeSuppressedClick,
    start,
    bind,
  };
}

export interface LongPressRingProps {
  state: LongPressRingState;
}

const RING_SIZE = 46;
const RING_RADIUS = 18;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export const LongPressRing: React.FC<LongPressRingProps> = ({ state }) => {
  if (!state.visible || typeof document === 'undefined') {
    return null;
  }

  const ringStyle: React.CSSProperties & Record<string, string | number> = {
    left: state.x,
    top: state.y,
    '--pl-lp-duration': `${state.durationMs}ms`,
    '--pl-lp-circumference': RING_CIRCUMFERENCE.toFixed(2),
  };

  return createPortal(
    React.createElement(
      'div',
      {
        key: state.key,
        className: 'pl-longpress-ring',
        style: ringStyle,
        'aria-hidden': 'true',
      },
      React.createElement(
        'svg',
        {
          width: RING_SIZE,
          height: RING_SIZE,
          viewBox: `0 0 ${RING_SIZE} ${RING_SIZE}`,
        },
        React.createElement('circle', {
          className: 'pl-longpress-ring-track',
          cx: RING_SIZE / 2,
          cy: RING_SIZE / 2,
          r: RING_RADIUS,
          fill: 'none',
          strokeWidth: 3,
        }),
        React.createElement('circle', {
          className: 'pl-longpress-ring-arc',
          cx: RING_SIZE / 2,
          cy: RING_SIZE / 2,
          r: RING_RADIUS,
          fill: 'none',
          strokeWidth: 3,
          strokeLinecap: 'round',
          strokeDasharray: RING_CIRCUMFERENCE.toFixed(2),
          strokeDashoffset: RING_CIRCUMFERENCE.toFixed(2),
        }),
      ),
    ),
    document.body,
  );
};
