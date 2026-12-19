import { useEffect } from 'react';
import { Icon } from './Icon';

export interface ToastItem {
  id: string;
  kind: 'info' | 'success' | 'warning' | 'error';
  message: string;
  detail?: string;
  timeout?: number;
  /** One button, for example to undo what the card reports. */
  action?: { label: string; run: () => void };
}

export function ToastStack({ toasts, onDismiss }: { toasts: ToastItem[]; onDismiss: (id: string) => void }) {
  return (
    <div className="lat-toasts" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <Toast key={toast.id} toast={toast} onDismiss={onDismiss} />
      ))}
    </div>
  );
}

function Toast({ toast, onDismiss }: { toast: ToastItem; onDismiss: (id: string) => void }) {
  useEffect(() => {
    if (toast.kind === 'error' || toast.timeout === 0) return;
    const timer = setTimeout(() => onDismiss(toast.id), toast.timeout ?? (toast.action ? 12_000 : 6000));
    return () => clearTimeout(timer);
  }, [toast, onDismiss]);

  return (
    <div className={`lat-toast ${toast.kind}`}>
      <Icon name={toast.kind} size={15} style={{ marginTop: 1 }} />
      <div style={{ minWidth: 0 }}>
        <div>{toast.message}</div>
        {toast.detail && <div className="detail">{toast.detail}</div>}
      </div>
      {toast.action && (
        <button
          type="button"
          className="lat-btn"
          onClick={() => {
            onDismiss(toast.id);
            toast.action?.run();
          }}
        >
          {toast.action.label}
        </button>
      )}
      <button
        type="button"
        className="lat-iconbtn x"
        onClick={() => onDismiss(toast.id)}
        aria-label="Dismiss"
      >
        <Icon name="close" size={11} />
      </button>
    </div>
  );
}
