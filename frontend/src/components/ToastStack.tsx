import React from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import type { ToastMessage } from '../types/paper';

interface ToastStackProps {
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
}

export const ToastStack: React.FC<ToastStackProps> = ({ toasts, onDismiss }) => {
  if (toasts.length === 0) {
    return null;
  }

  return (
    <div className="toast-stack" role="region" aria-label="系统通知">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast-item kind-${toast.kind}`} role="status">
          <div className="toast-icon">
            {toast.kind === 'success' && <CheckCircle2 size={16} />}
            {toast.kind === 'error' && <AlertCircle size={16} />}
            {toast.kind === 'warning' && <AlertTriangle size={16} />}
            {toast.kind === 'info' && <Info size={16} />}
          </div>
          <div className="toast-content">
            <strong>{toast.title}</strong>
            {toast.detail && <p>{toast.detail}</p>}
          </div>
          <button
            type="button"
            className="toast-close"
            onClick={() => onDismiss(toast.id)}
            aria-label="关闭通知"
          >
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
};
