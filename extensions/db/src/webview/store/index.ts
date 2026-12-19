import { create } from 'zustand';
import type { DbCatalog, DbConfig } from '@lattice/protocol';
import { connectionTarget, DEFAULT_UI_CONFIG, plural } from '@lattice/protocol';
import { connectionSlice } from './connections';
import { consoleSlice } from './console';
import { groupSlice } from './groups';
import { importSlice } from './imports';
import { redisSlice } from './redis';
import type { DbUiState } from './state';
import { tableSlice } from './table';
import { emptied, fromSavedTab, tabSlice } from './tabs';
import { toastSlice } from './toasts';
import { viewSlice } from './views';

export type * from './types';

export const useDb = create<DbUiState>((set, get) => ({
  ...connectionSlice(set, get),
  ...groupSlice(set, get),
  ...importSlice(set, get),
  ...tabSlice(set, get),
  ...consoleSlice(set, get),
  ...tableSlice(set, get),
  ...viewSlice(set, get),
  ...redisSlice(set, get),
  ...toastSlice(set, get),

  initialized: false,
  version: '',
  config: {
    maxRows: 500,
    confirmWrites: true,
    historyLimit: 200,
    connectTimeoutMs: 10_000,
    ui: DEFAULT_UI_CONFIG,
  },

  init(payload) {
    if (get().initialized) return;
    const targets = new Map(
      payload.connections.map(({ profile }) => [profile.id, connectionTarget(profile)]),
    );
    const tabs = (payload.session?.tabs ?? []).flatMap((saved) => {
      const tab = fromSavedTab(saved);
      if (!tab) return [];
      const target = targets.get(saved.connectionId);
      return [saved.target && target && saved.target !== target ? emptied(tab) : tab];
    });
    set({
      initialized: true,
      connections: payload.connections,
      groups: payload.groups,
      saved: payload.saved,
      config: withDefaults(payload.config),
      version: payload.version ?? '',
      workspace: payload.workspace,
      tabs,
      closed: payload.session?.closed ?? [],
    });
    if (payload.rolledBack) {
      get().toast('warning', `${plural(payload.rolledBack, 'open transaction')} rolled back by the reload.`);
    }
    const active = tabs.find((tab) => tab.id === payload.session?.activeTabId) ?? tabs[0];
    if (active) get().activateTab(active.id);
    const first = get().activeId ?? payload.lastConnectionId;
    if (first && payload.connections.some((item) => item.profile.id === first)) {
      void get().selectConnection(first);
    }
  },

  applyConfig(config) {
    set({ config: withDefaults(config) });
  },

  setWorkspace(name) {
    set({ workspace: name });
  },
}));

function withDefaults(config: DbConfig): DbConfig {
  return { ...config, ui: { ...DEFAULT_UI_CONFIG, ...config.ui } };
}

/** The catalog of one connection; a view must never read that of another. */
export function useCatalog(connectionId: string | null): DbCatalog | undefined {
  return useDb((state) => (connectionId ? state.catalogs[connectionId] : undefined));
}
