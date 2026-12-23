import { useEffect, useRef, type ReactNode } from 'react';
import { AlertCircle, Loader2, X } from 'lucide-react';
import type { ModelConfig } from './api';

export const statusNames = { unread: '未读', reading: '在读', read: '已读' } as const;

export function Dialog({ title, icon, description, children, onClose, size = '', actions, preventClose = false }: {
  title: string; description?: string; icon: ReactNode; children: ReactNode; actions?: ReactNode;
  size?: string; onClose: () => void; preventClose?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const protect = useRef(preventClose);
  protect.current = preventClose;
  useEffect(() => {
    const el = ref.current;
    const prev = document.activeElement;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        if (!protect.current) closeRef.current();
      }
      if (e.key === 'Tab' && el) {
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
      if (prev instanceof HTMLElement && prev.isConnected) prev.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div className="modal-backdrop pl-backdrop" onClick={(e) => {
      if (!preventClose && e.target === e.currentTarget) onClose();
    }}>
      <div className={`pl-dialog ${size}`} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={ref}>
        <header className="pl-head">
          <div className="pl-emblem">{icon}</div>
          <div className="pl-heading">
            <h2>{title}</h2>
            {description && <p title={description}>{description}</p>}
          </div>
          {actions}
          <button type="button" className="pl-icon" aria-label="关闭" onClick={onClose} disabled={preventClose}><X size={18} /></button>
        </header>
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
