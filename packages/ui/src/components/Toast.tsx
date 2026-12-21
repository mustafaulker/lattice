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

export function ToastStack({
  toasts,
  onDismiss,
  onCopy,
}: {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
  /** Offers to copy a card that carries details, such as Git's output. */
  onCopy?: (text: string) => void;
}) {
  // Newest first in a reversed column: it sits at the bottom, and a stack taller than the
  // window scrolls up to the older cards instead of pushing the newest out of sight.
  return (
    <div className="lat-toasts" role="status" aria-live="polite">
      {[...toasts].reverse().map((toast) => (
        <Toast key={toast.id} toast={toast} onDismiss={onDismiss} onCopy={onCopy} />
      ))}
    </div>
  );
}

function Toast({
  toast,
  onDismiss,
  onCopy,
}: {
  toast: ToastItem;
  onDismiss: (id: string) => void;
  onCopy?: (text: string) => void;
}) {
  useEffect(() => {
    if (toast.kind === 'error' || toast.timeout === 0) return;
    const timer = setTimeout(() => onDismiss(toast.id), toast.timeout ?? (toast.action ? 12_000 : 6000));
    return () => clearTimeout(timer);
  }, [toast, onDismiss]);

  return (
    <div className={`lat-toast ${toast.kind}`}>
      <span className="lat-toast-icon">
        <Icon name={toast.kind} size={14} />
      </span>
      <div className="lat-toast-body">
        <div className="lat-toast-message">{toast.message}</div>
        {toast.detail && <div className="lat-toast-detail">{toast.detail}</div>}
      </div>
      {toast.action && (
        <button
          type="button"
          className="lat-btn secondary lat-toast-action"
          onClick={() => {
            onDismiss(toast.id);
            toast.action?.run();
          }}
        >
          {toast.action.label}
        </button>
      )}
      {toast.detail && onCopy && (
        <button
          type="button"
          className="lat-iconbtn lat-toast-close"
          onClick={() => onCopy(`${toast.message}\n\n${toast.detail}`)}
          aria-label="Copy the message and details"
          title="Copy the message and details"
        >
          <Icon name="copy" size={11} />
        </button>
      )}
      <button
        type="button"
        className="lat-iconbtn lat-toast-close"
        onClick={() => onDismiss(toast.id)}
        aria-label="Dismiss"
        title="Dismiss"
      >
        <Icon name="close" size={11} />
      </button>
    </div>
  );
}
