import { useEffect, useRef } from 'react';

/** The only tab fields the shortcuts need. */
export interface ShortcutTab {
  id: string;
  closable?: boolean;
}

export interface TabShortcutHandlers {
  tabs: () => ShortcutTab[];
  activeTabId: () => string | null;
  activateTab: (id: string) => void;
  closeTab: (id: string) => unknown;
  /** Brings back the tab that was closed last. */
  reopenTab?: () => void;
}

/**
 * Panel-wide shortcuts: ⌘/Ctrl+W closes the active tab, ⌘/Ctrl+Shift+T reopens it, ⌘/Ctrl+1–9
 * switches tabs and ⌘/Ctrl+F focuses the search. The handlers read the store on demand, so the
 * listener mounts once.
 */
export function useTabShortcuts(handlers: TabShortcutHandlers): void {
  const latest = useRef(handlers);
  latest.current = handlers;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (!handleShortcut(event, latest.current)) return;
      // The editor listens on the same window later, and would close the whole panel on ⌘/Ctrl+W.
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
}

function handleShortcut(event: KeyboardEvent, handlers: TabShortcutHandlers): boolean {
  const key = event.key.toLowerCase();
  // A field saves its text when it loses focus; switching by keyboard must do the same.
  const leaveField = () => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  };
  if (key === 't' && event.shiftKey && handlers.reopenTab) {
    handlers.reopenTab();
    return true;
  }
  if (event.shiftKey) return false;
  if (key === 'w') {
    const tab = handlers.tabs().find((item) => item.id === handlers.activeTabId());
    if (!tab?.closable) return false;
    leaveField();
    void handlers.closeTab(tab.id);
    return true;
  }
  if (/^[1-9]$/.test(event.key)) {
    const target = handlers.tabs()[Number(event.key) - 1];
    if (!target) return false;
    leaveField();
    handlers.activateTab(target.id);
    return true;
  }
  if (key === 'f') {
    // The SQL editor has a search of its own.
    if (event.target instanceof Element && event.target.closest('.cm-editor')) return false;
    const input = document.querySelector<HTMLInputElement>('.lat-search input');
    if (!input) return false;
    input.focus();
    input.select();
    return true;
  }
  return false;
}
