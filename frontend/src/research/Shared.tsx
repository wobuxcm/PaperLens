import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import {
  AlertCircle,
  GripHorizontal,
  Loader2,
  Maximize2,
  Minimize2,
  X,
} from 'lucide-react';
import type { ModelConfig } from './api';

export const statusNames = { unread: '未读', reading: '在读', read: '已读' } as const;

export type FloatMode = 'floating' | 'modal';

export interface FloatPrefs {
  mode: FloatMode;
  width: number;
  height: number;
  x: number | null;
  y: number | null;
}

export const DEFAULT_FLOAT_STORAGE_KEY = 'paperlens_tool_float_prefs_v2';
export const DEFAULT_FLOAT_WIDTH = 480;
export const MIN_FLOAT_WIDTH = 360;
export const MAX_FLOAT_WIDTH = 780;
export const DEFAULT_FLOAT_HEIGHT = 640;
export const MIN_FLOAT_HEIGHT = 360;
export const FLOAT_MIN_VIEWPORT_WIDTH = 820;

const TOP_SAFE_Y = 56;
const EDGE_GAP = 16;

type ResizeEdge = 'w' | 'e' | 's' | 'sw' | 'se';

interface FloatRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface ViewportSize {
  vw: number;
  vh: number;
}

function getViewportSize(): ViewportSize {
  if (typeof window === 'undefined') {
    return { vw: 1440, vh: 900 };
  }
  return { vw: window.innerWidth, vh: window.innerHeight };
}

function getMaxFloatSize(vw: number, vh: number): { maxW: number; maxH: number } {
  const maxW = Math.max(MIN_FLOAT_WIDTH, Math.min(MAX_FLOAT_WIDTH, vw - EDGE_GAP * 2));
  const maxH = Math.max(
    MIN_FLOAT_HEIGHT,
    Math.min(Math.round(vh * 0.88), vh - TOP_SAFE_Y - EDGE_GAP),
  );
  return { maxW, maxH };
}

function clampFloatRect(
  prefs: Pick<FloatPrefs, 'x' | 'y' | 'width' | 'height'>,
  vw: number,
  vh: number,
): FloatRect {
  const { maxW, maxH } = getMaxFloatSize(vw, vh);
  const width = Math.max(Math.min(MIN_FLOAT_WIDTH, maxW), Math.min(maxW, Math.round(prefs.width)));
  const height = Math.max(Math.min(MIN_FLOAT_HEIGHT, maxH), Math.min(maxH, Math.round(prefs.height)));

  const defaultX = Math.max(EDGE_GAP, vw - width - EDGE_GAP);
  const defaultY = Math.max(TOP_SAFE_Y, Math.min(68, vh - height - EDGE_GAP));

  const rawX = prefs.x === null ? defaultX : prefs.x;
  const rawY = prefs.y === null ? defaultY : prefs.y;

  const minX = 8;
  const maxX = Math.max(minX, vw - width - 8);
  const minY = TOP_SAFE_Y - 4;
  const maxY = Math.max(minY, vh - height - 8);

  return {
    x: Math.round(Math.max(minX, Math.min(maxX, rawX))),
    y: Math.round(Math.max(minY, Math.min(maxY, rawY))),
    width,
    height,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function loadFloatPrefs(
  storageKey: string = DEFAULT_FLOAT_STORAGE_KEY,
  defaultFloating: boolean = true,
): FloatPrefs {
  const fallback: FloatPrefs = {
    mode: defaultFloating ? 'floating' : 'modal',
    width: DEFAULT_FLOAT_WIDTH,
    height: DEFAULT_FLOAT_HEIGHT,
    x: null,
    y: null,
  };
  if (typeof window === 'undefined') {
    return fallback;
  }
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) {
      return fallback;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) {
      return fallback;
    }
    const modeValue = parsed['mode'];
    const mode: FloatMode =
      modeValue === 'floating' || modeValue === 'modal'
        ? modeValue
        : modeValue === 'docked'
          ? 'floating'
          : fallback.mode;
    const widthValue = parsed['width'];
    const heightValue = parsed['height'];
    const xValue = parsed['x'];
    const yValue = parsed['y'];
    return {
      mode,
      width:
        typeof widthValue === 'number' && Number.isFinite(widthValue)
          ? Math.max(MIN_FLOAT_WIDTH, Math.min(MAX_FLOAT_WIDTH, Math.round(widthValue)))
          : fallback.width,
      height:
        typeof heightValue === 'number' && Number.isFinite(heightValue)
          ? Math.max(MIN_FLOAT_HEIGHT, Math.round(heightValue))
          : fallback.height,
      x: typeof xValue === 'number' && Number.isFinite(xValue) ? Math.round(xValue) : null,
      y: typeof yValue === 'number' && Number.isFinite(yValue) ? Math.round(yValue) : null,
    };
  } catch {
    return fallback;
  }
}

export function saveFloatPrefs(
  prefs: FloatPrefs,
  storageKey: string = DEFAULT_FLOAT_STORAGE_KEY,
): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

export interface DialogProps {
  title: string;
  description?: string;
  icon: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
  size?: string;
  onClose: () => void;
  preventClose?: boolean;
  floatable?: boolean;
  defaultFloating?: boolean;
  floatStorageKey?: string;
  onFloatModeChange?: (mode: FloatMode) => void;
}

export function Dialog({
  title,
  icon,
  description,
  children,
  onClose,
  size = '',
  actions,
  preventClose = false,
  floatable = false,
  defaultFloating = true,
  floatStorageKey = DEFAULT_FLOAT_STORAGE_KEY,
  onFloatModeChange,
}: DialogProps) {
  const [viewport, setViewport] = useState<ViewportSize>(getViewportSize);
  const [prefs, setPrefs] = useState<FloatPrefs>(() =>
    floatable
      ? loadFloatPrefs(floatStorageKey, defaultFloating)
      : {
          mode: 'modal',
          width: DEFAULT_FLOAT_WIDTH,
          height: DEFAULT_FLOAT_HEIGHT,
          x: null,
          y: null,
        },
  );
  const [interaction, setInteraction] = useState<'none' | 'drag' | 'resize'>('none');

  const isNarrowViewport = viewport.vw < FLOAT_MIN_VIEWPORT_WIDTH;
  const effectiveMode: FloatMode =
    floatable && !isNarrowViewport && prefs.mode === 'floating' ? 'floating' : 'modal';
  const isFloating = effectiveMode === 'floating';
  const rect = clampFloatRect(prefs, viewport.vw, viewport.vh);

  const modalRef = useRef<HTMLDivElement>(null);
  const floatRef = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const protect = useRef(preventClose);
  protect.current = preventClose;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const rectRef = useRef(rect);
  rectRef.current = rect;
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const modeCallbackRef = useRef(onFloatModeChange);
  modeCallbackRef.current = onFloatModeChange;

  const dragRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startX: number;
    startY: number;
  } | null>(null);

  const resizeRef = useRef<{
    pointerId: number;
    edge: ResizeEdge;
    startClientX: number;
    startClientY: number;
    startRect: FloatRect;
  } | null>(null);

  useEffect(() => {
    if (!floatable || typeof window === 'undefined') {
      return;
    }
    const onWindowResize = () => {
      setViewport(getViewportSize());
    };
    window.addEventListener('resize', onWindowResize);
    return () => window.removeEventListener('resize', onWindowResize);
  }, [floatable]);

  useEffect(() => {
    if (floatable) {
      modeCallbackRef.current?.(effectiveMode);
    }
  }, [floatable, effectiveMode]);

  useEffect(() => {
    const el = isFloating ? floatRef.current : modalRef.current;
    const prev = document.activeElement;
    if (!isFloating) {
      (el?.querySelector<HTMLElement>('[data-initial-focus]') ?? el)?.focus();
    } else {
      const initialFocus = el?.querySelector<HTMLElement>('[data-initial-focus]');
      initialFocus?.focus({ preventScroll: true });
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !protect.current) {
        if (isFloating && document.querySelector('.modal-backdrop')) {
          return;
        }
        e.stopPropagation();
        closeRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (prev instanceof HTMLElement && prev.isConnected) {
        if (!isFloating || (el && document.activeElement instanceof Node && el.contains(document.activeElement))) {
          prev.focus({ preventScroll: true });
        }
      }
    };
  }, [isFloating]);

  const toggleFloatMode = () => {
    if (!floatable || isNarrowViewport) return;
    const nextMode: FloatMode = prefsRef.current.mode === 'floating' ? 'modal' : 'floating';
    const nextPrefs: FloatPrefs = { ...prefsRef.current, mode: nextMode };
    prefsRef.current = nextPrefs;
    setPrefs(nextPrefs);
    saveFloatPrefs(nextPrefs, floatStorageKey);
  };

  const resetFloatingGeometry = () => {
    const nextPrefs: FloatPrefs = {
      ...prefsRef.current,
      mode: 'floating',
      width: DEFAULT_FLOAT_WIDTH,
      height: DEFAULT_FLOAT_HEIGHT,
      x: null,
      y: null,
    };
    prefsRef.current = nextPrefs;
    setPrefs(nextPrefs);
    saveFloatPrefs(nextPrefs, floatStorageKey);
  };

  const handleHeaderPointerDown = (e: PointerEvent<HTMLElement>) => {
    if (!isFloating || e.button !== 0 || !e.isPrimary) return;
    if (
      e.target instanceof Element &&
      e.target.closest('button, input, select, textarea, a, [role="button"]')
    ) {
      return;
    }
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without an active browser pointer
    }
    const cur = rectRef.current;
    dragRef.current = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startX: cur.x,
      startY: cur.y,
    };
    setInteraction('drag');
  };

  const handleHeaderPointerMove = (e: PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    const { vw, vh } = viewportRef.current;
    const cur = prefsRef.current;
    const clamped = clampFloatRect(
      {
        width: cur.width,
        height: cur.height,
        x: drag.startX + (e.clientX - drag.startClientX),
        y: drag.startY + (e.clientY - drag.startClientY),
      },
      vw,
      vh,
    );
    const nextPrefs: FloatPrefs = {
      ...cur,
      x: clamped.x,
      y: clamped.y,
      width: clamped.width,
      height: clamped.height,
    };
    prefsRef.current = nextPrefs;
    setPrefs(nextPrefs);
  };

  const finishHeaderDrag = (e: PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    dragRef.current = null;
    setInteraction('none');
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore synthetic release errors
    }
    saveFloatPrefs(prefsRef.current, floatStorageKey);
  };

  const handleHeaderDoubleClick = (e: ReactMouseEvent<HTMLElement>) => {
    if (!isFloating) return;
    if (
      e.target instanceof Element &&
      e.target.closest('button, input, select, textarea, a, [role="button"]')
    ) {
      return;
    }
    resetFloatingGeometry();
  };

  const startResize = (edge: ResizeEdge) => (e: PointerEvent<HTMLDivElement>) => {
    if (!isFloating || e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer errors
    }
    resizeRef.current = {
      pointerId: e.pointerId,
      edge,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startRect: rectRef.current,
    };
    setInteraction('resize');
  };

  const handleResizeMove = (e: PointerEvent<HTMLDivElement>) => {
    const resize = resizeRef.current;
    if (!resize || e.pointerId !== resize.pointerId) return;
    const { vw, vh } = viewportRef.current;
    const { maxW, maxH } = getMaxFloatSize(vw, vh);
    const dx = e.clientX - resize.startClientX;
    const dy = e.clientY - resize.startClientY;
    const sr = resize.startRect;

    let nextX = sr.x;
    let nextWidth = sr.width;
    let nextHeight = sr.height;

    if (resize.edge === 'w' || resize.edge === 'sw') {
      const rightEdge = sr.x + sr.width;
      const candidateWidth = Math.max(MIN_FLOAT_WIDTH, Math.min(maxW, Math.round(sr.width - dx)));
      const clampedX = Math.max(8, rightEdge - candidateWidth);
      nextX = clampedX;
      nextWidth = Math.max(MIN_FLOAT_WIDTH, Math.min(maxW, rightEdge - clampedX));
    }
    if (resize.edge === 'e' || resize.edge === 'se') {
      const maxRightWidth = Math.min(maxW, vw - sr.x - 8);
      nextWidth = Math.max(MIN_FLOAT_WIDTH, Math.min(maxRightWidth, Math.round(sr.width + dx)));
    }
    if (resize.edge === 's' || resize.edge === 'sw' || resize.edge === 'se') {
      const maxBottomHeight = Math.min(maxH, vh - sr.y - 8);
      nextHeight = Math.max(MIN_FLOAT_HEIGHT, Math.min(maxBottomHeight, Math.round(sr.height + dy)));
    }

    const clamped = clampFloatRect(
      { x: nextX, y: sr.y, width: nextWidth, height: nextHeight },
      vw,
      vh,
    );
    const nextPrefs: FloatPrefs = {
      ...prefsRef.current,
      x: clamped.x,
      y: clamped.y,
      width: clamped.width,
      height: clamped.height,
    };
    prefsRef.current = nextPrefs;
    setPrefs(nextPrefs);
  };

  const finishResize = (e: PointerEvent<HTMLDivElement>) => {
    const resize = resizeRef.current;
    if (!resize || e.pointerId !== resize.pointerId) return;
    resizeRef.current = null;
    setInteraction('none');
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore synthetic release errors
    }
    saveFloatPrefs(prefsRef.current, floatStorageKey);
  };

  const header = (
    <header
      className={`pl-head ${isFloating ? 'pl-float-drag-handle' : ''}`.trim()}
      title={isFloating ? '按住拖动移动位置，双击重置默认位置与大小' : undefined}
      onPointerDown={isFloating ? handleHeaderPointerDown : undefined}
      onPointerMove={isFloating ? handleHeaderPointerMove : undefined}
      onPointerUp={isFloating ? finishHeaderDrag : undefined}
      onPointerCancel={isFloating ? finishHeaderDrag : undefined}
      onDoubleClick={isFloating ? handleHeaderDoubleClick : undefined}
    >
      {isFloating && (
        <span className="pl-float-grip" aria-hidden="true">
          <GripHorizontal size={14} />
        </span>
      )}
      <div className="pl-emblem">{icon}</div>
      <div className="pl-heading">
        <h2>{title}</h2>
        {description && <p title={description}>{description}</p>}
      </div>
      {actions}
      {floatable && !isNarrowViewport && (
        <button
          type="button"
          className="pl-icon pl-float-toggle"
          aria-label={isFloating ? '切换居中大窗' : '切换悬浮小窗'}
          title={isFloating ? '切换居中大窗' : '切换悬浮小窗'}
          onClick={toggleFloatMode}
        >
          {isFloating ? <Maximize2 size={16} /> : <Minimize2 size={16} />}
        </button>
      )}
      <button type="button" className="pl-icon" aria-label="关闭" onClick={onClose} disabled={preventClose}>
        <X size={18} />
      </button>
    </header>
  );

  if (isFloating) {
    const floatStyle: CSSProperties = {
      left: `${rect.x}px`,
      top: `${rect.y}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
    };
    return (
      <aside
        className={[
          'pl-float-window',
          size,
          interaction === 'drag' ? 'is-dragging' : '',
          interaction === 'resize' ? 'is-resizing' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        role="dialog"
        aria-modal="false"
        aria-label={title}
        tabIndex={-1}
        style={floatStyle}
        ref={floatRef}
      >
        <div
          className="pl-float-resizer is-w"
          aria-hidden="true"
          onPointerDown={startResize('w')}
          onPointerMove={handleResizeMove}
          onPointerUp={finishResize}
          onPointerCancel={finishResize}
        />
        <div
          className="pl-float-resizer is-e"
          aria-hidden="true"
          onPointerDown={startResize('e')}
          onPointerMove={handleResizeMove}
          onPointerUp={finishResize}
          onPointerCancel={finishResize}
        />
        <div
          className="pl-float-resizer is-s"
          aria-hidden="true"
          onPointerDown={startResize('s')}
          onPointerMove={handleResizeMove}
          onPointerUp={finishResize}
          onPointerCancel={finishResize}
        />
        <div
          className="pl-float-resizer is-sw"
          aria-hidden="true"
          onPointerDown={startResize('sw')}
          onPointerMove={handleResizeMove}
          onPointerUp={finishResize}
          onPointerCancel={finishResize}
        />
        <div
          className="pl-float-resizer is-se"
          role="separator"
          aria-label="拖拽调整悬浮窗大小"
          onPointerDown={startResize('se')}
          onPointerMove={handleResizeMove}
          onPointerUp={finishResize}
          onPointerCancel={finishResize}
        />
        {header}
        {children}
      </aside>
    );
  }

  return (
    <div
      className="modal-backdrop pl-backdrop"
      onClick={(e) => {
        if (!preventClose && e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`pl-dialog ${size}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        ref={modalRef}
      >
        {header}
        {children}
      </div>
    </div>
  );
}

export const ErrorLine = ({ message }: { message: string }) =>
  message ? (
    <p className="pl-error" role="alert">
      <AlertCircle size={15} />
      {message}
    </p>
  ) : null;

export const Busy = ({ text = '正在读取…' }: { text?: string }) => (
  <span className="pl-busy">
    <Loader2 className="spin" size={15} />
    {text}
  </span>
);

export function ModelHint({
  auth,
  onSettings,
  scope,
}: {
  auth: ModelConfig | null;
  onSettings: () => void;
  scope: string;
}) {
  return (
    <div className="pl-model-hint">
      {auth ? (
        <span>
          仅点击 AI 按钮后发送{scope}至 {auth.model || '所选模型'}，按服务商计费。
        </span>
      ) : (
        <span>当前仅使用本地资料。配置模型后可使用 AI 提炼或问答。</span>
      )}
      <button type="button" className="pl-link" onClick={onSettings}>
        API 设置
      </button>
    </div>
  );
}
