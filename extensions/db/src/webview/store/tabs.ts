import type { SavedTab } from '@lattice/protocol';
import { DB_KINDS, DB_METHODS, plural } from '@lattice/protocol';
import { bridge } from '@lattice/ui/core';
import { newId, type Slice } from './core';
import { NO_CHANGES, pendingChanges } from './rows';
import { toSavedTab } from './session';
import type { DbTab, RedisTab } from './types';

type Keys = 'tabs' | 'activeTabId' | 'closed' | 'activateTab' | 'closeTab' | 'reopenTab';

export const MAX_CLOSED = 20;

export const tabSlice: Slice<Keys> = (set, get) => ({
  tabs: [],
  activeTabId: null,
  closed: [],

  activateTab(id) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab) return;
    // The sidebar follows the tab, so an action there never lands on another connection.
    const known = get().connections.some((item) => item.profile.id === tab.connectionId);
    set({ activeTabId: id, ...(known && { activeId: tab.connectionId }) });
    // A restored tab loads when it is first shown.
    if (tab.kind === 'table' && !tab.data && !tab.loading) void get().reloadTable(id);
    if (tab.kind === 'redis' && tab.cursor === null && !tab.loading) {
      void get().redisLoad(id, true);
      if (tab.selectedKey !== null) void get().redisReloadKey(id);
    }
    if (tab.kind === 'history') void get().loadHistory(id);
  },

  async closeTab(id) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab) return true;
    const loss = unsavedWork(tab);
    if (loss && !(await get().confirm(`Close “${tab.title}”?`, loss.detail, loss.action))) return false;

    const index = get().tabs.findIndex((item) => item.id === id);
    const tabs = get().tabs.filter((item) => item.id !== id);
    const wasActive = get().activeTabId === id;
    set({ tabs });
    const next = tabs[Math.max(0, index - 1)];
    if (wasActive) {
      set({ activeTabId: next?.id ?? null });
      if (next) get().activateTab(next.id);
    }

    if (tab.kind !== 'console') return true;
    void bridge
      .request(DB_METHODS.closeSession, { connectionId: tab.connectionId, sessionId: tab.sessionId })
      .catch(() => undefined);
    const saved = tab.sql.trim() ? toSavedTab(tab) : null;
    if (saved) {
      set((state) => ({ closed: [saved, ...state.closed].slice(0, MAX_CLOSED) }));
      get().toast('info', `Closed “${tab.title}”.`, undefined, {
        label: 'Reopen',
        run: () => get().reopenTab(),
      });
    }
    return true;
  },

  async reopenTab() {
    const [last] = get().closed;
    if (!last || last.kind !== 'console') return;
    const usable = get().connections.filter(({ profile }) => DB_KINDS[profile.kind].dialect);
    const find = (id: string | null) => usable.find(({ profile }) => profile.id === id);
    const own = find(last.connectionId);
    const connection = own ?? find(get().activeId) ?? usable[0];
    if (!connection) {
      get().toast('warning', 'Add a connection first.');
      return;
    }
    const { id, name } = connection.profile;
    const isWanted =
      own ||
      (await get().confirm(`Open “${last.title}” on “${name}”?`, 'Its own connection was deleted.', 'Open'));
    if (!isWanted || !get().closed.includes(last)) return;
    const tab = fromSavedTab({ ...last, connectionId: id });
    if (!tab) return;
    set((state) => ({ closed: state.closed.filter((item) => item !== last), tabs: [...state.tabs, tab] }));
    get().activateTab(tab.id);
  },
});

/** Whether text was typed for the selected key and not saved. */
export function hasDraft(tab: RedisTab): boolean {
  return tab.draft !== null || Object.values(tab.fields).some(({ text, original }) => text !== original);
}

/** A tab without the rows or keys of a database that its connection no longer leads to. */
export function emptied(tab: DbTab): DbTab {
  if (tab.kind === 'table') {
    const error = 'The connection has changed. Reload to see its rows.';
    return { ...tab, ...NO_CHANGES, data: null, offset: 0, selectedRow: null, loading: false, error };
  }
  return tab.kind === 'redis' ? { ...tab, ...NO_KEYS } : tab;
}

const NO_KEYS = {
  keys: [],
  cursor: null,
  done: false,
  loading: false,
  selectedKey: null,
  value: null,
  valueLoading: false,
  ttlDraft: '',
  draft: null,
  fields: {},
  dbSearch: null,
} satisfies Partial<RedisTab>;

/** What closing a tab would lose, or null when nothing is at stake. */
export function unsavedWork(tab: DbTab): { detail: string; action: string } | null {
  if (tab.kind === 'console' && tab.transactionOpen) {
    return { detail: 'Its open transaction will be rolled back.', action: 'Roll Back and Close' };
  }
  if (tab.kind === 'console' && tab.running) {
    return { detail: 'Its running query will be stopped.', action: 'Stop and Close' };
  }
  if (tab.kind === 'table') {
    const count = pendingChanges(tab);
    if (count > 0) return { detail: `${plural(count, 'row change')} not submitted yet.`, action: 'Discard' };
  }
  if (tab.kind === 'redis' && hasDraft(tab)) {
    return { detail: `Changes to “${tab.selectedKey}” are not saved.`, action: 'Discard' };
  }
  return null;
}

/** A live tab from a stored one; its data loads when it is shown. */
export function fromSavedTab(stored: SavedTab): DbTab | null {
  const saved = { ...stored, target: undefined };
  switch (saved.kind) {
    case 'console':
      return {
        ...saved,
        sessionId: newId(),
        results: [],
        resultIndex: 0,
        runId: 0,
        chart: null,
        running: false,
      };
    case 'table':
      return { ...saved, data: null, loading: false, selectedRow: null };
    case 'redis':
      return {
        ...saved,
        keys: [],
        cursor: null,
        done: false,
        loading: false,
        value: null,
        valueLoading: false,
        ttlDraft: '',
        dbSearch: null,
      };
    case 'redis-console':
      return { ...saved, entries: [], running: false };
    default:
      return null;
  }
}
