import { DB_METHODS } from '@lattice/protocol';
import { bridge, errorDetail } from '@lattice/ui/core';
import { newId, type Slice } from './core';

/** Oldest cards drop off once the stack is this long. */
const MAX_TOASTS = 4;

export const toastSlice: Slice<'toasts' | 'copy' | 'confirm' | 'toast' | 'dismissToast'> = (set, get) => ({
  toasts: [],

  async copy(text) {
    try {
      await bridge.request(DB_METHODS.copy, { text });
      get().toast('success', 'Copied to clipboard.');
    } catch (error) {
      get().toast('error', 'Could not copy.', errorDetail(error));
    }
  },

  confirm(title, detail, confirmLabel) {
    // When the question cannot be asked, the safe answer is no.
    return bridge.request<boolean>(DB_METHODS.confirm, { title, detail, confirmLabel }).catch(() => false);
  },

  toast(kind, message, detail, action) {
    set(({ toasts }) => {
      // A failing connection retries while the window stays open; the same card once is enough.
      const known = toasts.some(
        (toast) => toast.kind === kind && toast.message === message && toast.detail === detail,
      );
      if (known && !action) return {};
      return { toasts: [...toasts, { id: newId(), kind, message, detail, action }].slice(-MAX_TOASTS) };
    });
  },

  dismissToast(id) {
    set(({ toasts }) => ({ toasts: toasts.filter((toast) => toast.id !== id) }));
  },
});
