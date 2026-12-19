import type { DbActivityResult, DbSearchResult, QueryHistoryEntry, SavedQuery } from '@lattice/protocol';
import { DB_METHODS } from '@lattice/protocol';
import { bridge, errorDetail } from '@lattice/ui/core';
import { sample } from './activity';
import { findTab, Latest, openTab, patchTab, type Slice } from './core';

/** Four minutes at one reading every four seconds. */
const MAX_SAMPLES = 60;

type Keys =
  | 'saved'
  | 'saveQuery'
  | 'renameSaved'
  | 'deleteSaved'
  | 'openSaved'
  | 'openDdl'
  | 'openErd'
  | 'openHistory'
  | 'loadHistory'
  | 'clearHistory'
  | 'openActivity'
  | 'loadActivity'
  | 'setActivityAutoRefresh'
  | 'cancelSession'
  | 'openSearch'
  | 'searchData';

/** Saved queries and the read-only views of a connection. */
export const viewSlice: Slice<Keys> = (set, get) => {
  const searches = new Latest();

  return {
    saved: [],

    async saveQuery(sql, connectionId, id) {
      const text = sql.trim();
      if (!text) {
        get().toast('warning', 'Nothing to save yet.');
        return;
      }
      const existing = id ? get().saved.find((item) => item.id === id) : undefined;
      const suggestion = text.split('\n')[0]!.replace(/\s+/g, ' ').slice(0, 60);
      try {
        const name = await bridge.request<string | null>(DB_METHODS.input, {
          prompt: existing ? 'Rename this saved query' : 'Name this query',
          value: existing?.name ?? suggestion,
        });
        if (!name?.trim()) return;
        const saved = await bridge.request<SavedQuery[]>(DB_METHODS.saveQuery, {
          id: existing?.id,
          name,
          sql: text,
          connectionId: connectionId ?? get().activeId ?? undefined,
        });
        set({ saved });
        get().toast('success', `Saved “${name}”.`);
      } catch (error) {
        get().toast('error', 'Could not save the query.', errorDetail(error));
      }
    },

    async renameSaved(query) {
      await get().saveQuery(query.sql, query.connectionId, query.id);
    },

    async deleteSaved(query) {
      if (!(await get().confirm(`Delete “${query.name}”?`, 'The saved query is removed.', 'Delete'))) return;
      try {
        set({ saved: await bridge.request<SavedQuery[]>(DB_METHODS.deleteSavedQuery, { id: query.id }) });
      } catch (error) {
        get().toast('error', 'Could not delete the query.', errorDetail(error));
      }
    },

    openSaved(query) {
      const owner = get().connections.some((item) => item.profile.id === query.connectionId);
      const connectionId = owner ? query.connectionId : get().activeId;
      if (!connectionId) {
        get().toast('warning', 'Select a connection first.');
        return;
      }
      get().openConsole(query.sql, connectionId);
    },

    async openDdl(connectionId, schema, table) {
      const id = `ddl:${JSON.stringify([connectionId, schema, table])}`;
      openTab(set, get, {
        kind: 'ddl',
        id,
        title: `DDL · ${table}`,
        connectionId,
        schema,
        table,
        sql: '',
        loading: true,
      });
      patchTab(set, id, 'ddl', { loading: true });
      try {
        const { sql } = await bridge.request<{ sql: string }>(DB_METHODS.ddl, {
          connectionId,
          schema,
          table,
        });
        patchTab(set, id, 'ddl', { sql, loading: false });
      } catch (error) {
        patchTab(set, id, 'ddl', { sql: `-- ${errorDetail(error)}`, loading: false });
      }
    },

    openErd(connectionId, schema) {
      const schemas = get().catalogs[connectionId]?.schemas ?? [];
      const target = schema ?? schemas.find((item) => item.name === 'public')?.name ?? schemas[0]?.name;
      if (!target) {
        get().toast('warning', 'This database has no schema to draw.');
        return;
      }
      openTab(set, get, {
        kind: 'erd',
        id: `erd:${JSON.stringify([connectionId, target])}`,
        title: `Diagram · ${target}`,
        connectionId,
        schema: target,
      });
    },

    openHistory(connectionId) {
      openTab(set, get, {
        kind: 'history',
        id: `history:${connectionId}`,
        title: 'Query history',
        connectionId,
        entries: [],
        loading: false,
      });
    },

    async loadHistory(id) {
      const tab = findTab(get, id, 'history');
      if (!tab) return;
      patchTab(set, id, 'history', { loading: true });
      try {
        const entries = await bridge.request<QueryHistoryEntry[]>(DB_METHODS.history, {
          connectionId: tab.connectionId,
        });
        patchTab(set, id, 'history', { entries });
      } catch (error) {
        get().toast('error', 'Could not load query history.', errorDetail(error));
      } finally {
        patchTab(set, id, 'history', { loading: false });
      }
    },

    async clearHistory(id) {
      const confirmed = await get().confirm(
        'Clear query history?',
        'The history of every connection is removed.',
        'Clear',
      );
      if (!confirmed) return;
      try {
        await bridge.request(DB_METHODS.clearHistory);
      } catch (error) {
        get().toast('error', 'Could not clear the history.', errorDetail(error));
      }
      await get().loadHistory(id);
    },

    openActivity(connectionId) {
      const id = `activity:${connectionId}`;
      openTab(set, get, {
        kind: 'activity',
        id,
        title: 'Activity',
        connectionId,
        result: null,
        history: [],
        loading: false,
        autoRefresh: true,
      });
      void get().loadActivity(id);
    },

    async loadActivity(id) {
      const tab = findTab(get, id, 'activity');
      // The refresh timer must not bring back a connection the user has closed.
      if (!tab || tab.loading || !get().states[tab.connectionId]?.connected) return;
      patchTab(set, id, 'activity', { loading: true });
      try {
        const result = await bridge.request<DbActivityResult>(DB_METHODS.activity, {
          connectionId: tab.connectionId,
          includeIdle: true,
        });
        patchTab(set, id, 'activity', ({ history }) => ({
          result,
          history: [...history, sample(result.sessions, result.ownApplication)].slice(-MAX_SAMPLES),
          error: undefined,
        }));
      } catch (error) {
        patchTab(set, id, 'activity', { error: errorDetail(error) });
      } finally {
        patchTab(set, id, 'activity', { loading: false });
      }
    },

    setActivityAutoRefresh(id, value) {
      patchTab(set, id, 'activity', { autoRefresh: value });
    },

    async cancelSession(id, pid, terminate) {
      const tab = findTab(get, id, 'activity');
      if (!tab) return;
      try {
        const result = await bridge.request<{ ok: boolean; message: string }>(DB_METHODS.cancelSession, {
          connectionId: tab.connectionId,
          pid,
          terminate,
        });
        if (result.message) get().toast(result.ok ? 'success' : 'warning', result.message);
      } catch (error) {
        get().toast('error', 'Could not reach that session.', errorDetail(error));
      }
      await get().loadActivity(id);
    },

    openSearch(connectionId) {
      openTab(set, get, {
        kind: 'search',
        id: `search:${connectionId}`,
        title: 'Search data',
        connectionId,
        query: '',
        result: null,
        loading: false,
      });
    },

    async searchData(id, query) {
      const tab = findTab(get, id, 'search');
      if (!tab || (tab.query === query && tab.result)) return;
      const isLatest = searches.start(id);
      const search = query.trim().length >= 2;
      patchTab(set, id, 'search', {
        query,
        loading: search,
        error: undefined,
        ...(!search && { result: null }),
      });
      if (!search) return;
      try {
        if (!(await get().connect(tab.connectionId))) throw new Error('Not connected.');
        const result = await bridge.request<DbSearchResult>(DB_METHODS.search, {
          connectionId: tab.connectionId,
          query,
        });
        if (isLatest()) patchTab(set, id, 'search', { result, loading: false });
      } catch (error) {
        if (isLatest()) patchTab(set, id, 'search', { loading: false, error: errorDetail(error) });
      }
    },
  };
};
