import type { DbSession, SavedTab } from '@lattice/protocol';
import { connectionTarget, DB_METHODS } from '@lattice/protocol';
import { bridge } from '@lattice/ui/core';
import type { DbUiState } from './state';
import type { DbTab } from './types';

const SAVE_DELAY_MS = 400;

/** The part of a tab that cannot be loaded again. */
export function toSavedTab(tab: DbTab): SavedTab | null {
  const { id, title, connectionId } = tab;
  switch (tab.kind) {
    case 'console':
      return { kind: tab.kind, id, title, connectionId, sql: tab.sql, mode: tab.mode };
    case 'table': {
      const { schema, table, offset, filters, orderBy, edits, inserts, deletes } = tab;
      return {
        kind: tab.kind,
        id,
        title,
        connectionId,
        schema,
        table,
        offset,
        filters,
        orderBy,
        edits,
        inserts,
        deletes,
      };
    }
    case 'redis': {
      const { db, filter, typeFilter, selectedKey, draft, fields } = tab;
      return { kind: tab.kind, id, title, connectionId, db, filter, typeFilter, selectedKey, draft, fields };
    }
    case 'redis-console':
      return { kind: tab.kind, id, title, connectionId, db: tab.db, command: tab.command };
    default:
      return null;
  }
}

export function toSession(
  state: Pick<DbUiState, 'tabs' | 'activeTabId' | 'closed' | 'connections'>,
): DbSession {
  const targets = new Map(state.connections.map(({ profile }) => [profile.id, connectionTarget(profile)]));
  return {
    tabs: state.tabs.flatMap((tab) => {
      const saved = toSavedTab(tab);
      return saved ? [{ ...saved, target: targets.get(tab.connectionId) }] : [];
    }),
    activeTabId: state.activeTabId,
    closed: state.closed,
  };
}

/**
 * Keeps a copy of the open tabs in the host. Closing the window gives a webview no chance to ask or
 * to save, so unsaved work is stored while it is being typed.
 */
export function syncSession(store: {
  getState(): DbUiState;
  subscribe(listener: (state: DbUiState, previous: DbUiState) => void): () => void;
}): () => void {
  let stored = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const save = (): void => {
    clearTimeout(timer);
    timer = undefined;
    const session = toSession(store.getState());
    const text = JSON.stringify(session);
    if (text === stored) return;
    stored = text;
    // A failed write is repeated with the next change.
    void bridge.request(DB_METHODS.saveSession, session).catch(() => (stored = ''));
  };
  const unsubscribe = store.subscribe((state, previous) => {
    if (!state.initialized) return;
    if (
      state.tabs === previous.tabs &&
      state.activeTabId === previous.activeTabId &&
      state.closed === previous.closed
    )
      return;
    timer ??= setTimeout(save, SAVE_DELAY_MS);
  });
  const flush = (): void => {
    if (timer) save();
  };
  window.addEventListener('blur', flush);
  document.addEventListener('visibilitychange', flush);
  return () => {
    unsubscribe();
    clearTimeout(timer);
    window.removeEventListener('blur', flush);
    document.removeEventListener('visibilitychange', flush);
  };
}
