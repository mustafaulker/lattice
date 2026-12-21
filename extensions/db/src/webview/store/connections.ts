import type {
  ConnectionProfile,
  ConnectionSummary,
  ConnectResult,
  DbCatalog,
  DbKind,
  RedisDatabaseInfo,
  TestConnectionResult,
} from '@lattice/protocol';
import { connectionTarget, DB_KINDS, DB_METHODS, plural } from '@lattice/protocol';
import { bridge, errorDetail } from '@lattice/ui/core';
import { Latest, newId, type DbGet, type Slice } from './core';
import { toSavedTab } from './session';
import { emptied, MAX_CLOSED, unsavedWork } from './tabs';
import type { ConnectionDialogState } from './types';

type Keys =
  | 'connections'
  | 'states'
  | 'catalogs'
  | 'redisDatabases'
  | 'activeId'
  | 'loadingId'
  | 'catalogLoading'
  | 'dialog'
  | 'saving'
  | 'setConnections'
  | 'refreshConnections'
  | 'selectConnection'
  | 'connect'
  | 'reconnect'
  | 'cancelConnect'
  | 'disconnect'
  | 'deleteConnection'
  | 'setConnectionScope'
  | 'refreshCatalog'
  | 'refreshRedisDatabases'
  | 'openDialog'
  | 'newConnection'
  | 'closeDialog'
  | 'setDialog'
  | 'testDialog'
  | 'cancelTest'
  | 'forgetPassword'
  | 'saveDialog';

export const connectionSlice: Slice<Keys> = (set, get) => {
  /** Two callers that need the same connection share one attempt. */
  const opening = new Map<string, Promise<boolean>>();
  const selections = new Latest();
  const attempts = new Latest();

  const open = async (id: string, reconnect: boolean, isRetry = false): Promise<boolean> => {
    const profile = profileOf(get, id);
    if (!profile) {
      get().toast('error', 'This connection no longer exists.');
      return false;
    }
    const isLatest = attempts.start(id);
    set({ loadingId: id });
    try {
      const result = await bridge.request<ConnectResult>(DB_METHODS.connect, { id, reconnect });
      if (!isLatest()) return false;
      const { state: live, catalog, redisDatabases, target } = result;
      if (target !== connectionTarget(profile) && !isRetry) {
        // Another window has changed the connection since.
        await get().refreshConnections();
        return open(id, true, true);
      }
      set((state) => ({
        states: { ...state.states, [id]: live },
        catalogs: catalog ? { ...state.catalogs, [id]: catalog } : state.catalogs,
        redisDatabases: redisDatabases
          ? { ...state.redisDatabases, [id]: redisDatabases }
          : state.redisDatabases,
      }));
      return true;
    } catch (error) {
      if (!isLatest()) return false;
      if (reconnect) forget(id);
      get().toast('error', `Could not connect to ${profile.name}.`, errorDetail(error));
      return false;
    } finally {
      if (isLatest()) set((state) => (state.loadingId === id ? { loadingId: null } : {}));
    }
  };

  /** Drops what was known about a connection that has ended, with its transactions. */
  const forget = (id: string): void => {
    attempts.start(id);
    opening.delete(id);
    set((state) => ({
      loadingId: state.loadingId === id ? null : state.loadingId,
      states: without(state.states, id),
      tabs: state.tabs.map((tab) =>
        tab.kind === 'console' && tab.connectionId === id ? { ...tab, transactionOpen: false } : tab,
      ),
    }));
  };

  /** Ends the test a form has running; it would otherwise hold its connection until its timeout. */
  const stopTest = (dialog: ConnectionDialogState | null): void => {
    if (!dialog?.testing) return;
    void bridge.request(DB_METHODS.cancelTest, { id: dialog.profile.id }).catch(() => undefined);
  };

  /** Asks before open transactions are lost. */
  const mayEnd = async (id: string, title: string, label: string): Promise<boolean> => {
    const open = get().tabs.filter(
      (tab) => tab.kind === 'console' && tab.connectionId === id && tab.transactionOpen,
    ).length;
    if (open === 0) return true;
    return get().confirm(title, `${plural(open, 'open transaction')} will be rolled back.`, label);
  };

  /** Asks before unsaved work is dropped because a connection will lead to another database. */
  const mayMove = async (profile: ConnectionProfile): Promise<boolean> => {
    const before = profileOf(get, profile.id);
    if (!before || connectionTarget(before) === connectionTarget(profile)) return true;
    const unsaved = get().tabs.filter(
      (tab) => tab.connectionId === profile.id && emptied(tab) !== tab && unsavedWork(tab) !== null,
    ).length;
    if (unsaved === 0) return true;
    return get().confirm(
      `Change the database of “${before.name}”?`,
      `Unsaved work in ${plural(unsaved, 'tab')} is lost.`,
      'Change',
    );
  };

  return {
    connections: [],
    states: {},
    catalogs: {},
    redisDatabases: {},
    activeId: null,
    loadingId: null,
    catalogLoading: null,
    dialog: null,
    saving: false,

    setConnections(connections) {
      const known = new Set(connections.map((item) => item.profile.id));
      const moved = new Set(
        connections
          .map(({ profile }) => profile)
          .filter((profile) => {
            const before = profileOf(get, profile.id);
            return before && connectionTarget(before) !== connectionTarget(profile);
          })
          .map(({ id }) => id),
      );
      for (const id of moved) forget(id);
      const gone = Object.keys(get().states).filter((id) => !known.has(id));
      for (const id of gone) forget(id);
      set((state) => ({
        connections,
        // Rows of the old database must not be saved to the new one.
        tabs: moved.size
          ? state.tabs.map((tab) => (moved.has(tab.connectionId) ? emptied(tab) : tab))
          : state.tabs,
        activeId: state.activeId && known.has(state.activeId) ? state.activeId : null,
      }));
    },

    async refreshConnections() {
      try {
        get().setConnections(await bridge.request<ConnectionSummary[]>(DB_METHODS.listConnections));
      } catch (error) {
        get().toast('error', 'Could not load connections.', errorDetail(error));
      }
    },

    async selectConnection(id) {
      // A slow server must not pull the user back after they picked another one.
      const isLatest = selections.start('selected');
      const before = inHand(get);
      if (!(await get().connect(id)) || !isLatest() || inHand(get) !== before) return;
      const tabs = get().tabs.filter((tab) => tab.connectionId === id);
      const current = tabs.find((tab) => tab.id === get().activeTabId) ?? tabs[0];
      set({ activeId: id });
      if (current) get().activateTab(current.id);
      else if (profileOf(get, id)?.kind === 'redis') void get().openRedis(id);
      else get().openConsole(undefined, id);
    },

    connect(id) {
      if (get().states[id]?.connected) return Promise.resolve(true);
      const running = opening.get(id);
      if (running) return running;
      const attempt = open(id, false).finally(() => {
        if (opening.get(id) === attempt) opening.delete(id);
      });
      opening.set(id, attempt);
      return attempt;
    },

    async reconnect(id) {
      const name = profileOf(get, id)?.name ?? 'this connection';
      if (!(await mayEnd(id, `Reconnect to “${name}”?`, 'Reconnect'))) return;
      forget(id);
      if (await open(id, true)) get().toast('success', `Reconnected to ${name}.`);
    },

    async cancelConnect(id) {
      if (get().states[id]?.connected) return;
      forget(id);
      try {
        // The extension drops the attempt and closes what it has opened so far.
        await bridge.request(DB_METHODS.disconnect, { id });
      } catch (error) {
        get().toast('error', 'Could not cancel connecting.', errorDetail(error));
      }
    },

    async disconnect(id) {
      const name = profileOf(get, id)?.name ?? 'this connection';
      if (!(await mayEnd(id, `Disconnect from “${name}”?`, 'Disconnect'))) return;
      try {
        await bridge.request(DB_METHODS.disconnect, { id });
        forget(id);
        get().toast('success', `Disconnected from ${name}.`);
      } catch (error) {
        get().toast('error', 'Could not disconnect.', errorDetail(error));
      }
    },

    async deleteConnection(id) {
      const profile = profileOf(get, id);
      if (!profile) return;
      const tabs = get().tabs.filter((tab) => tab.connectionId === id);
      const unsaved = tabs.filter((tab) => unsavedWork(tab) !== null).length;
      const confirmed = await get().confirm(
        `Delete “${profile.name}”?`,
        [
          'The saved connection and its password are removed. The database itself is not touched.',
          unsaved > 0 && `Unsaved work in ${plural(unsaved, 'tab')} is lost.`,
        ]
          .filter(Boolean)
          .join('\n\n'),
        'Delete',
      );
      if (!confirmed) return;
      try {
        const connections = await bridge.request<ConnectionSummary[]>(DB_METHODS.deleteConnection, { id });
        forget(id);
        set((state) => {
          const kept = state.tabs.filter((tab) => tab.connectionId !== id);
          const written = state.tabs.flatMap((tab) =>
            tab.connectionId === id && tab.kind === 'console' && tab.sql.trim() ? [toSavedTab(tab)!] : [],
          );
          return {
            tabs: kept,
            closed: [...written, ...state.closed].slice(0, MAX_CLOSED),
            activeTabId: kept.some((tab) => tab.id === state.activeTabId)
              ? state.activeTabId
              : (kept[0]?.id ?? null),
          };
        });
        get().setConnections(connections);
        const next = get().activeTabId;
        if (next) get().activateTab(next);
        get().toast('success', `Deleted “${profile.name}”.`);
      } catch (error) {
        get().toast('error', 'Could not delete the connection.', errorDetail(error));
      }
    },

    async setConnectionScope(id, scope) {
      const profile = profileOf(get, id);
      if (!profile || (profile.scope ?? 'global') === scope) return;
      try {
        const result = await bridge.request<SaveResult>(DB_METHODS.saveConnection, {
          profile: { ...profile, scope },
        });
        get().setConnections(result.connections);
        get().toast(
          'success',
          scope === 'workspace'
            ? 'Connection is now kept in this project.'
            : 'Connection is now shared by all projects.',
        );
      } catch (error) {
        get().toast('error', 'Could not move the connection.', errorDetail(error));
      }
    },

    async refreshCatalog(id) {
      if (!(await get().connect(id))) return;
      set({ catalogLoading: id });
      try {
        const catalog = await bridge.request<DbCatalog>(DB_METHODS.catalog, { connectionId: id });
        set((state) => ({ catalogs: { ...state.catalogs, [id]: catalog } }));
      } catch (error) {
        get().toast('error', 'Could not refresh the catalog.', errorDetail(error));
      } finally {
        set((state) => (state.catalogLoading === id ? { catalogLoading: null } : {}));
      }
    },

    async refreshRedisDatabases(id) {
      if (!(await get().connect(id))) return;
      try {
        const databases = await bridge.request<RedisDatabaseInfo[]>(DB_METHODS.redisDatabases, {
          connectionId: id,
        });
        set((state) => ({ redisDatabases: { ...state.redisDatabases, [id]: databases } }));
      } catch (error) {
        get().toast('error', 'Could not read the databases.', errorDetail(error));
      }
    },

    openDialog(profile, hasPassword = false) {
      const initial = profile ?? blankProfile();
      set({
        dialog: { profile: initial, initial, password: '', hasPassword, editing: profile !== undefined },
      });
    },

    newConnection(kind, groupId) {
      const initial = { ...blankProfile(kind), groupId };
      set({ dialog: { profile: initial, initial, password: '', hasPassword: false, editing: false } });
    },

    async closeDialog() {
      const dialog = get().dialog;
      if (!dialog) return;
      const changed =
        dialog.password !== '' || JSON.stringify(dialog.profile) !== JSON.stringify(dialog.initial);
      if (changed) {
        const discard = await get().confirm(
          'Discard this connection?',
          'What you entered is not saved.',
          'Discard',
        );
        if (!discard) return;
      }
      stopTest(get().dialog);
      set({ dialog: null });
    },

    setDialog(partial) {
      // Editing the profile invalidates the previous test result.
      const invalidate = partial.profile !== undefined || partial.password !== undefined;
      if (invalidate) stopTest(get().dialog);
      set(({ dialog }) =>
        dialog
          ? { dialog: { ...dialog, ...partial, ...(invalidate && { test: undefined, testing: false }) } }
          : {},
      );
    },

    async testDialog() {
      const dialog = get().dialog;
      if (!dialog) return;
      get().setDialog({ testing: true, test: undefined });
      const pending = get().dialog;
      let test: TestConnectionResult;
      try {
        test = await bridge.request<TestConnectionResult>(DB_METHODS.testConnection, {
          profile: dialog.profile,
          password: dialog.password || undefined,
        });
      } catch (error) {
        test = { ok: false, message: errorDetail(error) || 'Connection failed' };
      }
      // A field edited or a cancel while the test ran makes its result stale.
      if (get().dialog === pending) get().setDialog({ testing: false, test });
    },

    cancelTest() {
      const { dialog } = get();
      if (!dialog?.testing) return;
      stopTest(dialog);
      get().setDialog({ testing: false });
    },

    async forgetPassword(id) {
      const name = profileOf(get, id)?.name ?? 'this connection';
      const confirmed = await get().confirm(
        `Forget the password of “${name}”?`,
        'It is removed from the system keychain.',
        'Forget',
      );
      if (!confirmed) return;
      try {
        const connections = await bridge.request<ConnectionSummary[]>(DB_METHODS.forgetPassword, { id });
        get().setConnections(connections);
        get().setDialog({ hasPassword: false });
      } catch (error) {
        get().toast('error', 'Could not remove the password.', errorDetail(error));
      }
    },

    async saveDialog(connect) {
      const dialog = get().dialog;
      if (!dialog || get().saving) return;
      const { id, name } = dialog.profile;
      if (dialog.editing && !(await mayEnd(id, `Save “${name}”?`, 'Save'))) return;
      if (dialog.editing && !(await mayMove(dialog.profile))) return;
      set({ saving: true });
      try {
        const result = await bridge.request<SaveResult>(DB_METHODS.saveConnection, {
          profile: dialog.profile,
          // An empty field leaves a stored password alone.
          password: dialog.password || undefined,
        });
        get().setConnections(result.connections);
        if (!result.connected) forget(id);
        stopTest(get().dialog);
        set({ dialog: null });
      } catch (error) {
        get().toast('error', 'Could not save the connection.', errorDetail(error));
        return;
      } finally {
        set({ saving: false });
      }
      if (connect) await get().selectConnection(id);
    },
  };
};

interface SaveResult {
  connections: ConnectionSummary[];
  /** False when the change ended the live connection. */
  connected: boolean;
}

export function profileOf(get: DbGet, id: string): ConnectionProfile | undefined {
  return get().connections.find((item) => item.profile.id === id)?.profile;
}

/** Tells whether a connection still leads to the database it leads to now. */
export function sameTarget(get: DbGet, id: string): () => boolean {
  const target = () => {
    const profile = profileOf(get, id);
    return profile && connectionTarget(profile);
  };
  const before = target();
  return () => target() === before;
}

/** The tab in front with what the user typed there; it changes as soon as they work on. */
function inHand(get: DbGet): string {
  const { tabs, activeTabId } = get();
  const tab = tabs.find((item) => item.id === activeTabId);
  return JSON.stringify([activeTabId, tab && toSavedTab(tab)]);
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const { [key]: _removed, ...rest } = record;
  return rest;
}

function blankProfile(kind: DbKind = 'postgres'): ConnectionProfile {
  const { port = 0, user, database } = DB_KINDS[kind];
  return {
    id: newId(),
    kind,
    name: '',
    host: port ? 'localhost' : '',
    port,
    database,
    user,
    ssl: 'disable',
    scope: 'global',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}
