import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { AlertCircle, Loader2, Maximize2, PanelRight, X } from 'lucide-react';
import type { ModelConfig } from './api';

export const statusNames = { unread: '未读', reading: '在读', read: '已读' } as const;

export type DockMode = 'docked' | 'modal';

export interface DockPrefs {
  mode: DockMode;
  width: number;
}

export const DEFAULT_DOCK_STORAGE_KEY = 'paperlens_tool_dock_prefs_v1';
export const DEFAULT_DOCK_WIDTH = 480;
export const MIN_DOCK_WIDTH = 380;
export const MAX_DOCK_WIDTH = 720;

type DockPanelStyle = CSSProperties & {
  '--pl-dock-width': string;
};

function clampDockWidth(width: number): number {
  return Math.max(MIN_DOCK_WIDTH, Math.min(MAX_DOCK_WIDTH, Math.round(width)));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function loadDockPrefs(
  storageKey: string = DEFAULT_DOCK_STORAGE_KEY,
  defaultDocked: boolean = true,
): DockPrefs {
  const fallback: DockPrefs = {
    mode: defaultDocked ? 'docked' : 'modal',
    width: DEFAULT_DOCK_WIDTH,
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
    const widthValue = parsed['width'];
    const mode: DockMode = modeValue === 'docked' || modeValue === 'modal'
      ? modeValue
      : fallback.mode;
    const width = typeof widthValue === 'number' && Number.isFinite(widthValue)
      ? clampDockWidth(widthValue)
      : fallback.width;
    return { mode, width };
  } catch {
    return fallback;
  }
}

export function saveDockPrefs(
  prefs: DockPrefs,
  storageKey: string = DEFAULT_DOCK_STORAGE_KEY,
): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    const payload: DockPrefs = {
      mode: prefs.mode,
      width: clampDockWidth(prefs.width),
    };
    window.localStorage.setItem(storageKey, JSON.stringify(payload));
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
  dockable?: boolean;
  defaultDocked?: boolean;
  dockStorageKey?: string;
  onDockModeChange?: (mode: DockMode) => void;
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
  dockable = false,
  defaultDocked = true,
  dockStorageKey = DEFAULT_DOCK_STORAGE_KEY,
  onDockModeChange,
}: DialogProps) {
  const [dockMode, setDockMode] = useState<DockMode>(() => (
    dockable ? loadDockPrefs(dockStorageKey, defaultDocked).mode : 'modal'
  ));
  const [dockWidth, setDockWidth] = useState<number>(() => (
    dockable ? loadDockPrefs(dockStorageKey, defaultDocked).width : DEFAULT_DOCK_WIDTH
  ));
  const [isResizing, setIsResizing] = useState(false);

  const isDocked = dockable && dockMode === 'docked';
  const modalRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const protect = useRef(preventClose);
  protect.current = preventClose;
  const dockWidthRef = useRef(dockWidth);
  dockWidthRef.current = dockWidth;
  const dragStateRef = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);

  useEffect(() => {
    const el = isDocked ? dockRef.current : modalRef.current;
    const prev = document.activeElement;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        if (isDocked) {
          const active = document.activeElement;
          if (!el || !(active instanceof Node) || !el.contains(active)) {
            return;
          }
        }
        e.preventDefault();
        e.stopPropagation();
        if (!protect.current) closeRef.current();
      }
      if (!isDocked && e.key === 'Tab' && el) {
        const focusable = [...el.querySelectorAll<HTMLElement>('input,textarea,button,select,a,[tabindex="0"]')]
          .filter((i) => !i.hasAttribute('disabled') && i.getClientRects().length);
        const first = focusable[0], last = focusable[focusable.length - 1];
        if (first && last && document.activeElement === (e.shiftKey ? first : last)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
      }
    };
    window.addEventListener('keydown', key, true);
    (el?.querySelector<HTMLElement>('[data-initial-focus]') ?? el)?.focus({ preventScroll: true });
    return () => {
      window.removeEventListener('keydown', key, true);
      if (prev instanceof HTMLElement && prev.isConnected) {
        if (!isDocked || (el && document.activeElement instanceof Node && el.contains(document.activeElement))) {
          prev.focus({ preventScroll: true });
        }
      }
    };
  }, [isDocked]);

  const toggleDockMode = () => {
    if (!dockable) return;
    const nextMode: DockMode = dockMode === 'docked' ? 'modal' : 'docked';
    setDockMode(nextMode);
    saveDockPrefs({ mode: nextMode, width: dockWidthRef.current }, dockStorageKey);
    onDockModeChange?.(nextMode);
  };

  const handleResizerPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startWidth: dockWidthRef.current,
    };
    setIsResizing(true);
  };

  const handleResizerPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    const nextWidth = clampDockWidth(drag.startWidth + (drag.startX - e.clientX));
    dockWidthRef.current = nextWidth;
    setDockWidth(nextWidth);
  };

  const finishResize = (e: PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    dragStateRef.current = null;
    setIsResizing(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    saveDockPrefs({ mode: 'docked', width: dockWidthRef.current }, dockStorageKey);
  };

  const handleResizerDoubleClick = () => {
    dockWidthRef.current = DEFAULT_DOCK_WIDTH;
    setDockWidth(DEFAULT_DOCK_WIDTH);
    saveDockPrefs({ mode: 'docked', width: DEFAULT_DOCK_WIDTH }, dockStorageKey);
  };

  const header = (
    <header className="pl-head">
      <div className="pl-emblem">{icon}</div>
      <div className="pl-heading">
        <h2>{title}</h2>
        {description && <p title={description}>{description}</p>}
      </div>
      {actions}
      {dockable && (
        <button
          type="button"
          className="pl-icon pl-dock-toggle"
          aria-label={isDocked ? '切换居中大窗' : '停靠到右侧边栏'}
          title={isDocked ? '切换居中大窗' : '停靠到右侧边栏'}
          onClick={toggleDockMode}
        >
          {isDocked ? <Maximize2 size={16} /> : <PanelRight size={16} />}
        </button>
      )}
      <button type="button" className="pl-icon" aria-label="关闭" onClick={onClose} disabled={preventClose}>
        <X size={18} />
      </button>
    </header>
  );

  if (isDocked) {
    const dockStyle: DockPanelStyle = {
      '--pl-dock-width': `${dockWidth}px`,
    };
    return (
      <aside
        className={`pl-dock-panel ${size} ${isResizing ? 'is-resizing' : ''}`.trim()}
        role="complementary"
        aria-label={title}
        tabIndex={-1}
        style={dockStyle}
        ref={dockRef}
      >
        <div
          className="pl-dock-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="拖拽调整面板宽度"
          aria-valuemin={MIN_DOCK_WIDTH}
          aria-valuemax={MAX_DOCK_WIDTH}
          aria-valuenow={dockWidth}
          onPointerDown={handleResizerPointerDown}
          onPointerMove={handleResizerPointerMove}
          onPointerUp={finishResize}
          onPointerCancel={finishResize}
          onDoubleClick={handleResizerDoubleClick}
        />
        {header}
        {children}
      </aside>
    );
  }

  return (
    <div className="modal-backdrop pl-backdrop" onClick={(e) => {
      if (!preventClose && e.target === e.currentTarget) onClose();
    }}>
      <div className={`pl-dialog ${size}`} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={modalRef}>
        {header}
        {children}
      </div>
    </div>
  );
}

export const ErrorLine = ({ message }: { message: string }) => message
  ? <p className="pl-error" role="alert"><AlertCircle size={15} />{message}</p> : null;
export const Busy = ({ text = '正在读取…' }: { text?: string }) =>
  <span className="pl-busy"><Loader2 className="spin" size={15}/>{text}</span>;

export function ModelHint({ auth, onSettings, scope }: { auth: ModelConfig | null; onSettings: () => void; scope: string }) {
  return <div className="pl-model-hint">
    {auth
      ? <span>仅点击 AI 按钮后发送{scope}至 {auth.model || '所选模型'}，按服务商计费。</span>
      : <span>当前仅使用本地资料。配置模型后可使用 AI 提炼或问答。</span>}
    <button type="button" className="pl-link" onClick={onSettings}>API 设置</button>
  </div>;
}
