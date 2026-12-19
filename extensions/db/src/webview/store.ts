import { create } from 'zustand';
import type {
  ConnectionGroup,
  ConnectionGroupIcon,
  ConnectionProfile,
  ConnectionScope,
  ConnectionState,
  ConnectionSummary,
  DbCatalog,
  DbConfig,
  DbActivityResult,
  DbInitPayload,
  DbSearchResult,
  EditPreview,
  EditResult,
  EditRequest,
  QueryHistoryEntry,
  QueryResponse,
  QueryResult,
  RedisDatabaseInfo,
  RedisEdit,
  RedisKeyHit,
  RedisKeyInfo,
  RedisSearchAllResult,
  RedisValue,
  RedisValueData,
  SavedQuery,
  TableDataResult,
  TestConnectionResult,
} from '@lattice/protocol';
import {
  DB_METHODS,
  DEFAULT_UI_CONFIG,
  GROUP_COLORS,
  returnsRows,
  splitSqlStatements,
} from '@lattice/protocol';
import { bridge, errorDetail, type ToastItem } from '@lattice/ui/core';

export interface ConsoleTab {
  kind: 'console';
  id: string;
  title: string;
  connectionId: string;
  sessionId: string;
  sql: string;
  mode: 'auto' | 'manual';
  results: QueryResult[];
  resultIndex: number;
  running: boolean;
  /** A transaction waits for commit or rollback. */
  transactionOpen?: boolean;
  error?: string;
}

export interface TableTab {
  kind: 'table';
  id: string;
  title: string;
  connectionId: string;
  schema: string;
  table: string;
  data: TableDataResult | null;
  loading: boolean;
  error?: string;
  selectedRow: number;
  edits: Record<string, Record<string, string | null>>;
  inserts: Record<string, string | null>[];
  deletes: string[];
  filters?: { column: string; op: 'eq'; value: string }[];
  orderBy?: { column: string; direction: 'asc' | 'desc' }[];
}

export interface ErdTab {
  kind: 'erd';
  id: string;
  title: string;
  connectionId: string;
  schema: string;
}

export interface DdlTab {
  kind: 'ddl';
  id: string;
  title: string;
  connectionId: string;
  schema: string;
  table: string;
  sql: string;
  loading: boolean;
}

export interface HistoryTab {
  kind: 'history';
  id: string;
  title: string;
  connectionId: string | null;
  entries: QueryHistoryEntry[];
  loading: boolean;
}

export interface ActivityTab {
  kind: 'activity';
  id: string;
  title: string;
  connectionId: string;
  result: DbActivityResult | null;
  loading: boolean;
  autoRefresh: boolean;
  error?: string;
}

export interface SearchTab {
  kind: 'search';
  id: string;
  title: string;
  connectionId: string;
  query: string;
  result: DbSearchResult | null;
  loading: boolean;
  error?: string;
}

export interface RedisTab {
  kind: 'redis';
  id: string;
  title: string;
  connectionId: string;
  filter: string;
  typeFilter: string;
  keys: RedisKeyInfo[];
  cursor: string;
  done: boolean;
  loading: boolean;
  selectedKey: string | null;
  value: RedisValue | null;
  valueLoading: boolean;
  ttlDraft: string;
  /** Matches from the other logical databases, when a search has run. */
  dbSearch: RedisDatabaseSearchState | null;
}

export interface RedisDatabaseSearchState {
  pattern: string;
  hits: RedisKeyHit[];
  databasesScanned: number;
  truncated: boolean;
  loading: boolean;
  durationMs?: number;
}

export interface RedisConsoleEntry {
  id: string;
  command: string;
  result?: unknown;
  error?: string;
  durationMs?: number;
  type?: string;
}

export interface RedisConsoleTab {
  kind: 'redis-console';
  id: string;
  title: string;
  connectionId: string;
  entries: RedisConsoleEntry[];
  command: string;
  running: boolean;
}

export type DbTab =
  ConsoleTab | TableTab | DdlTab | ErdTab | HistoryTab | ActivityTab | SearchTab | RedisTab | RedisConsoleTab;

export interface GroupDialogState {
  id?: string;
  name: string;
  color: string;
  icon: ConnectionGroupIcon;
  description: string;
  /** True when the dialog was opened while adding a connection. */
  assignToConnection?: boolean;
  /** Connection to move into the new group once it exists. */
  connectionId?: string;
  /** Parent of the group being created or edited; unset means the top level. */
  parentId?: string;
  error?: string;
}

export interface ConnectionDialogState {
  profile: ConnectionProfile;
  password: string;
  hasPassword: boolean;
  /** True when an existing connection is being edited. */
  editing: boolean;
  test?: TestConnectionResult;
  testing?: boolean;
}

interface DbUiState {
  initialized: boolean;
  connections: ConnectionSummary[];
  groups: ConnectionGroup[];
  groupDialog: GroupDialogState | null;
  config: DbConfig;
  version: string;
  /** Name of the open folder, when the window has one. */
  workspace?: string;
  lastConnectionId?: string;
  activeId: string | null;
  activeState: ConnectionState | null;
  catalog: DbCatalog | null;
  catalogLoading: boolean;
  redisDatabases: RedisDatabaseInfo[];
  redisDatabase: number;
  loadingId: string | null;
  saved: SavedQuery[];
  tabs: DbTab[];
  activeTabId: string | null;
  dialog: ConnectionDialogState | null;
  toasts: ToastItem[];
  busy: string | null;

  init(payload: DbInitPayload): void;
  applyConfig(config: DbConfig): void;
  setWorkspace(name?: string): void;
  setGroups(groups: ConnectionGroup[]): void;
  refreshConnections(): Promise<void>;
  connect(id: string): Promise<void>;
  disconnect(id: string): Promise<void>;
  refreshCatalog(): Promise<void>;
  openDialog(profile?: ConnectionProfile, hasPassword?: boolean): void;
  closeDialog(): void;
  setDialog(partial: Partial<ConnectionDialogState>): void;
  testDialog(): Promise<void>;
  saveDialog(connect: boolean): Promise<void>;
  deleteConnection(id: string): Promise<void>;
  setConnectionScope(id: string, scope: ConnectionScope): Promise<void>;
  newConnectionInGroup(groupId: string): void;
  openGroupDialog(
    group?: ConnectionGroup,
    assignToConnection?: boolean,
    connectionId?: string,
    parentId?: string,
  ): void;
  closeGroupDialog(): void;
  setGroupDialog(patch: Partial<GroupDialogState>): void;
  saveGroup(): Promise<void>;
  deleteGroup(group: ConnectionGroup): Promise<void>;
  reorderGroups(ids: string[]): Promise<void>;
  moveGroup(id: string, parentId: string | null): Promise<void>;
  moveConnection(id: string, groupId: string | null): Promise<void>;

  openConsole(sql?: string, connectionId?: string): void;
  openHistory(): Promise<void>;
  openHistoryEntries(id: string): Promise<void>;
  openTable(schema: string, table: string, filter?: { column: string; value: string }): Promise<void>;
  openDdl(schema: string, table: string): Promise<void>;
  openErd(schema?: string): Promise<void>;
  openSearch(): void;
  saveQuery(sql: string, connectionId?: string, id?: string): Promise<void>;
  renameSaved(query: SavedQuery): Promise<void>;
  deleteSaved(query: SavedQuery): Promise<void>;
  runSaved(query: SavedQuery): void;
  openActivity(): void;
  loadActivity(id: string): Promise<void>;
  setActivityAutoRefresh(id: string, value: boolean): void;
  cancelSession(id: string, pid: number, terminate: boolean): Promise<void>;
  searchData(id: string, query: string): Promise<void>;
  openRedis(): Promise<void>;
  openRedisConsole(): void;
  activateTab(id: string): void;
  closeTab(id: string): Promise<void>;
  updateTab(id: string, patch: Partial<DbTab>): void;
  setSql(id: string, sql: string): void;
  runConsole(id: string, sql?: string, explain?: boolean): Promise<void>;
  cancelConsole(id: string): Promise<void>;
  commitConsole(id: string): Promise<void>;
  rollbackConsole(id: string): Promise<void>;
  setMode(id: string, mode: 'auto' | 'manual'): void;
  setResultIndex(id: string, index: number): void;
  fetchMore(id: string): Promise<void>;
  loadTable(id: string, offset?: number): Promise<void>;
  setCell(id: string, rowIndex: number, column: string, value: string | null): void;
  setTableOrder(id: string, column: string): Promise<void>;
  clearTableFilter(id: string, column: string): Promise<void>;
  addRow(id: string): void;
  deleteRow(id: string, rowIndex: number): void;
  revertEdits(id: string): void;
  submitEdits(id: string): Promise<void>;
  previewEdits(id: string): Promise<EditPreview | null>;

  redisLoad(id: string, reset?: boolean): Promise<void>;
  redisSelectDb(db: number): Promise<boolean>;
  redisSelectKey(id: string, key: string): Promise<void>;
  redisSearchAll(id: string): Promise<void>;
  closeRedisSearch(id: string): void;
  openRedisKey(tabId: string, key: string): Promise<void>;
  openKeyInDatabase(tabId: string, db: number, key: string): Promise<void>;
  redisSetTtl(id: string, ttl: number): Promise<void>;
  redisDelete(id: string, key: string): Promise<void>;
  redisRename(id: string, key: string, newKey: string): Promise<void>;
  redisSave(id: string, data: RedisValueData): Promise<void>;
  redisEdit(id: string, edit: RedisEdit): Promise<void>;
  redisDuplicate(id: string, key: string): Promise<string | null>;
  lookupValues(id: string, ref: { schema: string; table: string; column: string }): Promise<string[]>;
  redisCommand(id: string): Promise<void>;
  setRedisCommand(id: string, command: string): void;
  setRedisFilter(id: string, filter: string): void;
  setRedisType(id: string, type: string): void;
  copy(text: string): Promise<void>;
  confirm(title: string, detail: string, confirmLabel: string): Promise<boolean>;
  toast(kind: ToastItem['kind'], message: string, detail?: string): void;
  dismissToast(id: string): void;
}

/** Oldest cards drop off once the stack is this long. */
const MAX_TOASTS = 4;

export const useDb = create<DbUiState>((set, get) => ({
  initialized: false,
  connections: [],
  groups: [],
  groupDialog: null,
  config: {
    maxRows: 500,
    confirmWrites: true,
    historyLimit: 200,
    connectTimeoutMs: 10_000,
    ui: DEFAULT_UI_CONFIG,
  },
  version: '',
  activeId: null,
  activeState: null,
  catalog: null,
  catalogLoading: false,
  redisDatabases: [],
  redisDatabase: 0,
  loadingId: null,
  saved: [],
  tabs: [],
  activeTabId: null,
  dialog: null,
  toasts: [],
  busy: null,

  init(payload) {
    set({
      // An older host may omit the saved queries; keep what the window has.
      saved: payload.saved ?? get().saved,
      initialized: true,
      connections: payload.connections,
      groups: payload.groups ?? get().groups,
      config: { ...payload.config, ui: { ...DEFAULT_UI_CONFIG, ...payload.config?.ui } },
      version: payload.version ?? '',
      workspace: payload.workspace,
      lastConnectionId: payload.lastConnectionId,
    });
    if (payload.lastConnectionId) void get().connect(payload.lastConnectionId);
  },

  applyConfig(input) {
    set({ config: { ...input, ui: { ...DEFAULT_UI_CONFIG, ...input?.ui } } });
  },

  setWorkspace(name) {
    set({ workspace: name });
  },

  setGroups(groups) {
    set({ groups });
  },

  async refreshConnections() {
    try {
      const connections = await bridge.request<ConnectionSummary[]>(DB_METHODS.listConnections);
      set({ connections });
    } catch (error) {
      get().toast('error', 'Could not load connections.', errorDetail(error));
    }
  },

  async connect(id) {
    const profile = get().connections.find((item) => item.profile.id === id)?.profile;
    if (!profile) return;
    set({ loadingId: id });
    try {
      const result = await bridge.request<{
        state: ConnectionState;
        catalog?: DbCatalog;
        redisDatabases?: RedisDatabaseInfo[];
      }>(DB_METHODS.connect, { id });
      set({
        activeId: id,
        activeState: result.state,
        catalog: result.catalog ?? null,
        redisDatabases: result.redisDatabases ?? [],
        redisDatabase: profile.redisDatabase ?? 0,
        lastConnectionId: id,
        loadingId: null,
      });
      const connectionTabs = get().tabs.filter((tab) => tab.connectionId === id);
      if (connectionTabs.length > 0) {
        set({ activeTabId: connectionTabs[0]!.id });
      } else if (profile.kind === 'postgres') {
        get().openConsole(undefined, id);
      } else {
        void get().openRedis();
      }
    } catch (error) {
      set({ loadingId: null });
      get().toast('error', `Could not connect to ${profile.name}.`, errorDetail(error));
    }
  },

  async disconnect(id) {
    try {
      await bridge.request(DB_METHODS.disconnect, { id });
      if (get().activeId === id) {
        set({ activeState: null, catalog: null, redisDatabases: [], activeId: null });
      }
      get().toast('success', 'Disconnected.');
    } catch (error) {
      get().toast('error', 'Could not disconnect.', errorDetail(error));
    }
  },

  async refreshCatalog() {
    const activeId = get().activeId;
    if (!activeId) return;
    set({ catalogLoading: true });
    try {
      const catalog = await bridge.request<DbCatalog>(DB_METHODS.catalog, { connectionId: activeId });
      if (get().activeId === activeId) set({ catalog, catalogLoading: false });
    } catch (error) {
      set({ catalogLoading: false });
      get().toast('error', 'Could not refresh the catalog.', errorDetail(error));
    }
  },

  openDialog(profile, hasPassword) {
    set({
      dialog: {
        profile: profile ?? blankProfile(),
        password: '',
        hasPassword: hasPassword ?? false,
        editing: profile !== undefined,
      },
    });
  },

  newConnectionInGroup(groupId) {
    set({
      dialog: {
        profile: { ...blankProfile(), groupId },
        password: '',
        hasPassword: false,
        editing: false,
      },
    });
  },

  openGroupDialog(group, assignToConnection, connectionId, parentId) {
    set({
      groupDialog: group
        ? {
            id: group.id,
            name: group.name,
            color: group.color ?? GROUP_COLORS[0]!,
            icon: group.icon,
            description: group.description ?? '',
            assignToConnection,
            connectionId,
            parentId: group.parentId,
          }
        : {
            name: '',
            color: GROUP_COLORS[get().groups.length % GROUP_COLORS.length]!,
            icon: 'folder',
            description: '',
            assignToConnection,
            connectionId,
            parentId,
          },
    });
  },

  closeGroupDialog() {
    set({ groupDialog: null });
  },

  setGroupDialog(patch) {
    const groupDialog = get().groupDialog;
    if (!groupDialog) return;
    set({ groupDialog: { ...groupDialog, ...patch, error: undefined } });
  },

  async saveGroup() {
    const draft = get().groupDialog;
    if (!draft) return;
    const name = draft.name.trim();
    if (!name) {
      set({ groupDialog: { ...draft, error: 'A group name is required.' } });
      return;
    }
    try {
      const previous = new Set(get().groups.map((group) => group.id));
      const result = await bridge.request<{ groups: ConnectionGroup[]; connections: ConnectionSummary[] }>(
        DB_METHODS.saveGroup,
        {
          id: draft.id,
          name: draft.name,
          color: draft.color,
          icon: draft.icon,
          description: draft.description,
          parentId: draft.parentId ?? null,
        },
      );
      set({
        groups: result.groups ?? get().groups,
        connections: result.connections ?? get().connections,
        groupDialog: null,
      });
      const created = result.groups.find((group) =>
        draft.id ? group.id === draft.id : !previous.has(group.id),
      );
      if (created && draft.connectionId) await get().moveConnection(draft.connectionId, created.id);
      const dialog = get().dialog;
      if (created && dialog && (draft.assignToConnection || !dialog.profile.groupId)) {
        set({ dialog: { ...dialog, profile: { ...dialog.profile, groupId: created.id } } });
      }
    } catch (error) {
      set({ groupDialog: { ...draft, error: errorDetail(error) } });
    }
  },

  async deleteGroup(group) {
    const confirmed = await get().confirm(
      `Delete “${group.name}”?`,
      'Connections in this group are kept and move to Ungrouped.',
      'Delete group',
    );
    if (!confirmed) return;
    const result = await bridge.request<{ groups: ConnectionGroup[]; connections: ConnectionSummary[] }>(
      DB_METHODS.deleteGroup,
      { id: group.id },
    );
    set({
      groups: result.groups ?? get().groups,
      connections: result.connections ?? get().connections,
      groupDialog: null,
    });
    get().toast('success', `Deleted “${group.name}”.`);
  },

  async reorderGroups(ids) {
    const result = await bridge.request<{ groups: ConnectionGroup[] }>(DB_METHODS.reorderGroups, { ids });
    // An older host may not return the list; losing it would empty the sidebar.
    set({ groups: result.groups ?? get().groups });
  },

  async moveGroup(id, parentId) {
    try {
      const result = await bridge.request<{ groups: ConnectionGroup[] }>(DB_METHODS.moveGroup, {
        id,
        parentId,
      });
      set({ groups: result.groups ?? get().groups });
    } catch (error) {
      get().toast('error', 'Could not move the group.', errorDetail(error));
    }
  },

  async moveConnection(id, groupId) {
    const result = await bridge.request<{ groups: ConnectionGroup[]; connections: ConnectionSummary[] }>(
      DB_METHODS.moveConnection,
      { id, groupId },
    );
    set({ groups: result.groups ?? get().groups, connections: result.connections ?? get().connections });
  },
  closeDialog() {
    set({ dialog: null });
  },
  setDialog(partial) {
    const dialog = get().dialog;
    if (!dialog) return;
    // Editing the profile invalidates the previous test result.
    const invalidate = partial.profile !== undefined || partial.password !== undefined;
    set({
      dialog: { ...dialog, ...partial, ...(invalidate ? { test: undefined, testing: false } : {}) },
    });
  },
  async testDialog() {
    const dialog = get().dialog;
    if (!dialog) return;
    set({ dialog: { ...dialog, testing: true, test: undefined } });
    const pending = get().dialog;
    try {
      const result = await bridge.request<TestConnectionResult>(DB_METHODS.testConnection, {
        profile: dialog.profile,
        password: dialog.password || undefined,
      });
      // A field edit while the test ran replaced the dialog; drop the stale result.
      if (get().dialog !== pending) return;
      const current = get().dialog;
      if (current) set({ dialog: { ...current, testing: false, test: result } });
    } catch (error) {
      if (get().dialog !== pending) return;
      const current = get().dialog;
      if (current) {
        set({
          dialog: {
            ...current,
            testing: false,
            test: { ok: false, message: errorDetail(error) || 'Connection failed' },
          },
        });
      }
    }
  },
  async saveDialog(connect) {
    const dialog = get().dialog;
    if (!dialog) return;
    set({ busy: 'save-connection' });
    try {
      const connections = await bridge.request<ConnectionSummary[]>(DB_METHODS.saveConnection, {
        profile: dialog.profile,
        password: dialog.password === '' && dialog.hasPassword ? undefined : dialog.password,
      });
      set({
        connections,
        dialog: null,
        busy: null,
        lastConnectionId: dialog.profile.id,
      });
      if (connect) await get().connect(dialog.profile.id);
    } catch (error) {
      set({ busy: null });
      get().toast('error', 'Could not save the connection.', errorDetail(error));
    }
  },
  async deleteConnection(id) {
    try {
      const connections = await bridge.request<ConnectionSummary[]>(DB_METHODS.deleteConnection, { id });
      set({ connections });
      if (get().activeId === id) set({ activeId: null, activeState: null, catalog: null });
      get().toast('success', 'Connection deleted.');
    } catch (error) {
      get().toast('error', 'Could not delete the connection.', errorDetail(error));
    }
  },

  async setConnectionScope(id, scope) {
    const profile = get().connections.find((item) => item.profile.id === id)?.profile;
    if (!profile || (profile.scope ?? 'global') === scope) return;
    try {
      const connections = await bridge.request<ConnectionSummary[]>(DB_METHODS.saveConnection, {
        profile: { ...profile, scope },
      });
      set({ connections });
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

  openConsole(sql, connectionId) {
    const id = connectionId ?? get().activeId;
    if (!id) return;
    const count = get().tabs.filter((tab) => tab.kind === 'console' && tab.connectionId === id).length + 1;
    const tab: ConsoleTab = {
      kind: 'console',
      id: `console:${cryptoId()}`,
      title: `Query ${count}`,
      connectionId: id,
      sessionId: cryptoId(),
      sql: sql ?? '',
      mode: 'auto',
      results: [],
      resultIndex: 0,
      running: false,
    };
    set((state) => ({ tabs: [...state.tabs, tab], activeTabId: tab.id }));
  },

  async openHistory() {
    const existing = get().tabs.find((tab) => tab.kind === 'history');
    if (existing) {
      set({ activeTabId: existing.id });
      await get().openHistoryEntries(existing.id);
      return;
    }
    const tab: HistoryTab = {
      kind: 'history',
      id: `history:${cryptoId()}`,
      title: 'Query history',
      connectionId: get().activeId,
      entries: [],
      loading: true,
    };
    set((state) => ({ tabs: [...state.tabs, tab], activeTabId: tab.id }));
    await get().openHistoryEntries(tab.id);
  },

  async openTable(schema, table, filter) {
    const connectionId = get().activeId;
    if (!connectionId) return;
    const suffix = filter ? `:${filter.column}=${filter.value}` : '';
    const id = `table:${connectionId}:${schema}.${table}${suffix}`;
    const label = filter
      ? `${table} · ${filter.column}=${filter.value.length > 18 ? `${filter.value.slice(0, 18)}…` : filter.value}`
      : table;
    const tab: TableTab = {
      kind: 'table',
      id,
      title: label,
      connectionId,
      schema,
      table,
      data: null,
      loading: true,
      selectedRow: -1,
      edits: {},
      inserts: [],
      deletes: [],
      filters: filter ? [{ column: filter.column, op: 'eq', value: filter.value }] : undefined,
    };
    if (!openTab(set, get, tab)) return;
    await get().loadTable(id);
  },

  async saveQuery(sql, connectionId, id) {
    const text = sql.trim();
    if (!text) {
      get().toast('warning', 'Nothing to save yet.');
      return;
    }
    const existing = id ? get().saved.find((item) => item.id === id) : undefined;
    const suggestion = text.split('\n')[0]!.replace(/\s+/g, ' ').slice(0, 60);
    const name = await bridge.request<string | null>(DB_METHODS.input, {
      prompt: existing ? 'Rename this saved query' : 'Name this query',
      value: existing?.name ?? suggestion,
    });
    if (!name) return;
    try {
      const list = await bridge.request<SavedQuery[]>(DB_METHODS.saveQuery, {
        id: existing?.id,
        name,
        sql: text,
        connectionId: connectionId ?? get().activeId ?? undefined,
      });
      set({ saved: list });
      get().toast('success', `Saved “${name}”.`);
    } catch (error) {
      get().toast('error', 'Could not save the query.', errorDetail(error));
    }
  },

  async renameSaved(query) {
    await get().saveQuery(query.sql, query.connectionId, query.id);
  },

  async deleteSaved(query) {
    const confirmed = await get().confirm(
      `Delete “${query.name}”?`,
      'The saved query is removed from this machine.',
      'Delete',
    );
    if (!confirmed) return;
    const list = await bridge.request<SavedQuery[]>(DB_METHODS.deleteSavedQuery, { id: query.id });
    set({ saved: list });
  },

  runSaved(query) {
    get().openConsole(query.sql, query.connectionId);
  },

  openSearch() {
    const connectionId = get().activeId;
    if (!connectionId) return;
    const tab: SearchTab = {
      kind: 'search',
      id: `search:${connectionId}`,
      title: 'Search data',
      connectionId,
      query: '',
      result: null,
      loading: false,
    };
    openTab(set, get, tab);
  },

  async searchData(id, query) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || tab.kind !== 'search') return;
    get().updateTab(id, { query } as Partial<DbTab>);
    if (query.trim().length < 2) {
      get().updateTab(id, { result: null, loading: false, error: undefined } as Partial<DbTab>);
      return;
    }
    get().updateTab(id, { loading: true, error: undefined } as Partial<DbTab>);
    const started = Date.now();
    try {
      const result = await bridge.request<DbSearchResult>(DB_METHODS.search, {
        connectionId: tab.connectionId,
        query,
      });
      const current = get().tabs.find((item) => item.id === id);
      // Ignore a response that lost the race against a newer keystroke.
      if (!current || current.kind !== 'search' || current.query !== query) return;
      get().updateTab(id, {
        result: { ...result, durationMs: result.durationMs || Date.now() - started },
        loading: false,
      } as Partial<DbTab>);
    } catch (error) {
      get().updateTab(id, { loading: false, error: errorDetail(error) } as Partial<DbTab>);
    }
  },

  openActivity() {
    const connectionId = get().activeId;
    if (!connectionId) return;
    const tab: ActivityTab = {
      kind: 'activity',
      id: `activity:${connectionId}`,
      title: 'Activity',
      connectionId,
      result: null,
      loading: false,
      autoRefresh: true,
    };
    if (!openTab(set, get, tab)) return;
    void get().loadActivity(tab.id);
  },

  async loadActivity(id) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || tab.kind !== 'activity') return;
    get().updateTab(id, { loading: true } as Partial<DbTab>);
    try {
      const result = await bridge.request<DbActivityResult>(DB_METHODS.activity, {
        connectionId: tab.connectionId,
        includeIdle: false,
      });
      get().updateTab(id, { result, loading: false, error: undefined } as Partial<DbTab>);
    } catch (error) {
      get().updateTab(id, { loading: false, error: errorDetail(error) } as Partial<DbTab>);
    }
  },

  setActivityAutoRefresh(id, value) {
    get().updateTab(id, { autoRefresh: value } as Partial<DbTab>);
  },

  async cancelSession(id, pid, terminate) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || tab.kind !== 'activity') return;
    const result = await bridge.request<{ ok: boolean; message: string }>(DB_METHODS.cancelSession, {
      connectionId: tab.connectionId,
      pid,
      terminate,
    });
    get().toast(result.ok ? 'success' : 'warning', result.message);
    void get().loadActivity(id);
  },

  async openErd(schema) {
    const connectionId = get().activeId;
    if (!connectionId) return;
    const target =
      schema ??
      get().catalog?.schemas.find((item) => item.name === 'public')?.name ??
      get().catalog?.schemas[0]?.name;
    if (!target) return;
    openTab(set, get, {
      kind: 'erd',
      id: `erd:${connectionId}:${target}`,
      title: `Diagram · ${target}`,
      connectionId,
      schema: target,
    });
  },

  async openDdl(schema, table) {
    const connectionId = get().activeId;
    if (!connectionId) return;
    const tab: DdlTab = {
      kind: 'ddl',
      id: `ddl:${connectionId}:${schema}.${table}`,
      title: `DDL · ${table}`,
      connectionId,
      schema,
      table,
      sql: '-- Loading DDL…',
      loading: true,
    };
    set((state) => ({ tabs: [...state.tabs, tab], activeTabId: tab.id }));
    try {
      const result = await bridge.request<{ sql: string }>(DB_METHODS.ddl, {
        connectionId,
        schema,
        table,
      });
      get().updateTab(tab.id, { sql: result.sql, loading: false } as Partial<DbTab>);
    } catch (error) {
      get().updateTab(tab.id, { sql: `-- ${errorDetail(error)}`, loading: false } as Partial<DbTab>);
    }
  },

  async openRedis() {
    const connectionId = get().activeId;
    if (!connectionId) return;
    const tab: RedisTab = {
      kind: 'redis',
      id: `redis:${connectionId}`,
      title: 'Keys',
      connectionId,
      filter: '*',
      typeFilter: '',
      keys: [],
      cursor: '0',
      done: false,
      loading: false,
      selectedKey: null,
      value: null,
      valueLoading: false,
      ttlDraft: '',
      dbSearch: null,
    };
    if (!openTab(set, get, tab)) return;
    await get().redisLoad(tab.id, true);
  },

  openRedisConsole() {
    const connectionId = get().activeId;
    if (!connectionId) return;
    openTab(set, get, {
      kind: 'redis-console',
      id: `redis-console:${connectionId}`,
      title: 'Redis console',
      connectionId,
      entries: [],
      command: '',
      running: false,
    });
  },

  activateTab(id) {
    set({ activeTabId: id });
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab) return;
    if (tab.kind === 'table' && !tab.data && !tab.loading) void get().loadTable(id);
    if (tab.kind === 'redis' && tab.keys.length === 0 && !tab.loading) void get().redisLoad(id, true);
    if (tab.kind === 'history') void get().openHistoryEntries(id);
  },

  async closeTab(id) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab) return;
    if (tab.kind === 'console' && tab.transactionOpen) {
      const confirmed = await bridge.request<boolean>(DB_METHODS.confirm, {
        title: `Close “${tab.title}”?`,
        detail: 'Its open transaction will be rolled back.',
        confirmLabel: 'Roll Back and Close',
      });
      if (!confirmed) return;
    }
    if (tab.kind === 'console') {
      void bridge
        .request(DB_METHODS.closeSession, { connectionId: tab.connectionId, sessionId: tab.sessionId })
        .catch(() => undefined);
    }
    const index = get().tabs.findIndex((item) => item.id === id);
    const tabs = get().tabs.filter((item) => item.id !== id);
    const next =
      get().activeTabId === id
        ? (tabs[Math.max(0, index - 1)]?.id ?? tabs[0]?.id ?? null)
        : get().activeTabId;
    set({ tabs, activeTabId: next });
  },

  updateTab(id, patch) {
    set((state) => ({
      tabs: state.tabs.map((tab) => (tab.id === id ? ({ ...tab, ...patch } as DbTab) : tab)),
    }));
  },

  setSql(id, sql) {
    const tab = get().tabs.find((item) => item.id === id);
    if (tab?.kind === 'console') get().updateTab(id, { sql } as Partial<DbTab>);
  },

  async runConsole(id, sql, explain) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || tab.kind !== 'console' || tab.running) return;
    const text = (sql ?? tab.sql).trim();
    if (!text) {
      get().toast('warning', 'Write a statement first.');
      return;
    }
    // Explain every statement, not just the first: the host splits the text and
    // would otherwise run the rest uninspected. A statement the user already
    // wrote as EXPLAIN keeps its own prefix.
    const query = explain
      ? splitSqlStatements(text)
          .map((statement) => {
            // A statement the user already wrote as EXPLAIN keeps its prefix,
            // even behind a leading comment.
            const bare = statement.text.replace(/^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/, '');
            return /^explain\b/i.test(bare)
              ? statement.text
              : // ANALYZE executes the statement, so only queries get it.
                `explain (${returnsRows(bare) ? 'analyze, buffers, ' : ''}format text)\n${statement.text}`;
          })
          // The separator sits on its own line: a trailing `--` comment would
          // swallow a semicolon appended to the same line.
          .join('\n;\n')
      : text;
    get().updateTab(id, { running: true, error: undefined } as Partial<DbTab>);
    try {
      const response = await bridge.request<QueryResponse>(DB_METHODS.execute, {
        connectionId: tab.connectionId,
        sessionId: tab.sessionId,
        sql: query,
        mode: tab.mode,
        maxRows: get().config.maxRows,
      });
      get().updateTab(id, {
        running: false,
        results: response.results,
        resultIndex: 0,
        error: response.error,
        transactionOpen: response.transactionOpen,
      } as Partial<DbTab>);
      if (response.error) get().toast('error', 'Query failed.', response.error);
    } catch (error) {
      get().updateTab(id, { running: false, error: errorDetail(error) } as Partial<DbTab>);
      get().toast('error', 'Query failed.', errorDetail(error));
    }
  },

  async cancelConsole(id) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || tab.kind !== 'console') return;
    try {
      await bridge.request(DB_METHODS.cancel, { connectionId: tab.connectionId, sessionId: tab.sessionId });
    } catch (error) {
      get().toast('error', 'Could not cancel the query.', errorDetail(error));
    }
  },

  async commitConsole(id) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || tab.kind !== 'console') return;
    try {
      await bridge.request(DB_METHODS.commit, { connectionId: tab.connectionId, sessionId: tab.sessionId });
      get().updateTab(id, { transactionOpen: false } as Partial<DbTab>);
      get().toast('success', 'Transaction committed.');
    } catch (error) {
      // A running query keeps the transaction; every other failure has ended it.
      if (!/still running/.test(String(error)))
        get().updateTab(id, { transactionOpen: false } as Partial<DbTab>);
      get().toast('error', 'Commit failed.', errorDetail(error));
    }
  },

  async rollbackConsole(id) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || tab.kind !== 'console') return;
    try {
      await bridge.request(DB_METHODS.rollback, { connectionId: tab.connectionId, sessionId: tab.sessionId });
      get().updateTab(id, { transactionOpen: false } as Partial<DbTab>);
      get().toast('success', 'Transaction rolled back.');
    } catch (error) {
      get().toast('error', 'Rollback failed.', errorDetail(error));
    }
  },

  setMode(id, mode) {
    get().updateTab(id, { mode } as Partial<DbTab>);
  },

  setResultIndex(id, index) {
    get().updateTab(id, { resultIndex: index } as Partial<DbTab>);
  },

  async fetchMore(id) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || tab.kind !== 'console') return;
    const result = tab.results[tab.resultIndex];
    if (!result?.resultId) return;
    try {
      const more = await bridge.request<QueryResult>(DB_METHODS.fetchMore, {
        connectionId: tab.connectionId,
        resultId: result.resultId,
        rows: get().config.maxRows,
      });
      const results = [...tab.results];
      results[tab.resultIndex] = {
        ...result,
        rows: [...result.rows, ...more.rows],
        rowCount: result.rowCount + more.rowCount,
        truncated: more.truncated,
        resultId: more.resultId,
      };
      get().updateTab(id, { results } as Partial<DbTab>);
    } catch (error) {
      get().toast('error', 'Could not fetch more rows.', errorDetail(error));
    }
  },

  async setTableOrder(id, column) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || tab.kind !== 'table') return;
    const current = tab.orderBy?.[0];
    const direction = current?.column === column && current.direction === 'asc' ? 'desc' : 'asc';
    get().updateTab(id, { orderBy: [{ column, direction }] } as Partial<DbTab>);
    await get().loadTable(id, 0);
  },

  async clearTableFilter(id, column) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || tab.kind !== 'table') return;
    const next = (tab.filters ?? []).filter((filter) => filter.column !== column);
    get().updateTab(id, { filters: next.length > 0 ? next : undefined } as Partial<DbTab>);
    await get().loadTable(id, 0);
  },

  async loadTable(id, offset) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || tab.kind !== 'table') return;
    get().updateTab(id, { loading: true, error: undefined } as Partial<DbTab>);
    try {
      const data = await bridge.request<TableDataResult>(DB_METHODS.tableData, {
        connectionId: tab.connectionId,
        schema: tab.schema,
        table: tab.table,
        limit: get().config.maxRows,
        offset: offset ?? tab.data?.offset ?? 0,
        filters: tab.filters,
        orderBy: tab.orderBy,
      });
      get().updateTab(id, {
        loading: false,
        data,
        selectedRow: -1,
        edits: {},
        inserts: [],
        deletes: [],
      } as Partial<DbTab>);
    } catch (error) {
      get().updateTab(id, { loading: false, error: errorDetail(error) } as Partial<DbTab>);
    }
  },

  setCell(id, rowIndex, column, value) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || tab.kind !== 'table' || !tab.data) return;
    if (rowIndex < 0) return;
    const insertedIndex = rowIndex - tab.data.rows.length;
    if (insertedIndex >= 0) {
      const inserts = tab.inserts.map((row, index) =>
        index === insertedIndex ? { ...row, [column]: value } : row,
      );
      get().updateTab(id, { inserts } as Partial<DbTab>);
      return;
    }
    const rowId = tab.data.rowIds[rowIndex];
    if (!rowId) return;
    const original =
      tab.data.rows[rowIndex]?.[tab.data.columns.findIndex((item) => item.name === column)] ?? null;
    const edits = { ...tab.edits };
    const row = { ...edits[rowId] };
    if (value === original) delete row[column];
    else row[column] = value;
    if (Object.keys(row).length === 0) delete edits[rowId];
    else edits[rowId] = row;
    get().updateTab(id, { edits } as Partial<DbTab>);
  },

  addRow(id) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || tab.kind !== 'table' || !tab.data) return;
    get().updateTab(id, { inserts: [...tab.inserts, {}] } as Partial<DbTab>);
  },

  deleteRow(id, rowIndex) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || tab.kind !== 'table' || !tab.data) return;
    const index = rowIndex;
    if (index < 0) return;
    const insertedIndex = index - tab.data.rows.length;
    if (insertedIndex >= 0) {
      get().updateTab(id, {
        inserts: tab.inserts.filter((_, position) => position !== insertedIndex),
        selectedRow: -1,
      } as Partial<DbTab>);
      return;
    }
    const rowId = tab.data.rowIds[index];
    if (!rowId) return;
    get().updateTab(id, {
      deletes: [...new Set([...tab.deletes, rowId])],
      selectedRow: -1,
    } as Partial<DbTab>);
  },

  revertEdits(id) {
    get().updateTab(id, { edits: {}, inserts: [], deletes: [] } as Partial<DbTab>);
  },

  async previewEdits(id) {
    const request = buildEditRequest(get(), id);
    if (!request) return null;
    try {
      return await bridge.request<EditPreview>(DB_METHODS.previewEdits, request);
    } catch (error) {
      get().toast('error', 'Could not preview the changes.', errorDetail(error));
      return null;
    }
  },

  async submitEdits(id) {
    const request = buildEditRequest(get(), id);
    if (!request) return;
    if (request.edits.length === 0) {
      get().toast('warning', 'There are no changes to submit.');
      return;
    }
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || tab.kind !== 'table') return;
    set({ busy: 'submit-edits' });
    try {
      const result = await bridge.request<EditResult>(DB_METHODS.submitEdits, request);
      if (result.cancelled) return;
      get().toast('success', 'Changes submitted.');
      await get().loadTable(id);
    } catch (error) {
      get().toast('error', 'Could not submit the changes.', errorDetail(error));
    } finally {
      set({ busy: null });
    }
  },

  async redisLoad(id, reset) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || tab.kind !== 'redis') return;
    if (!reset && tab.done) return;
    get().updateTab(id, { loading: true } as Partial<DbTab>);
    try {
      const result = await bridge.request<{
        cursor: string;
        done: boolean;
        keys: RedisKeyInfo[];
      }>(DB_METHODS.redisScan, {
        connectionId: tab.connectionId,
        cursor: reset ? '0' : tab.cursor,
        match: tab.filter || '*',
        type: tab.typeFilter || undefined,
        count: 500,
      });
      get().updateTab(id, {
        loading: false,
        keys: reset ? result.keys : [...tab.keys, ...result.keys],
        cursor: result.cursor,
        done: result.done,
        ...(reset ? { selectedKey: null, value: null } : {}),
      } as Partial<DbTab>);
    } catch (error) {
      get().updateTab(id, { loading: false } as Partial<DbTab>);
      get().toast('error', 'Could not scan Redis keys.', errorDetail(error));
    }
  },

  async redisSelectDb(db) {
    const activeId = get().activeId;
    if (!activeId) return false;
    try {
      const databases = await bridge.request<RedisDatabaseInfo[]>(DB_METHODS.redisSelect, {
        connectionId: activeId,
        db,
      });
      set({ redisDatabases: databases, redisDatabase: db });
      for (const tab of get().tabs) {
        if (tab.kind === 'redis' && tab.connectionId === activeId) {
          get().updateTab(tab.id, {
            keys: [],
            cursor: '0',
            done: false,
            selectedKey: null,
            value: null,
          } as Partial<DbTab>);
          await get().redisLoad(tab.id, true);
        }
      }
      return true;
    } catch (error) {
      get().toast('error', `Could not select db${db}.`, errorDetail(error));
      return false;
    }
  },

  async redisSelectKey(id, key) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || tab.kind !== 'redis') return;
    get().updateTab(id, {
      selectedKey: key,
      valueLoading: true,
      ttlDraft: '',
    } as Partial<DbTab>);
    try {
      const value = await bridge.request<RedisValue>(DB_METHODS.redisValue, {
        connectionId: tab.connectionId,
        key,
      });
      // The user may have clicked another key while this response was in flight.
      const latest = get().tabs.find((item) => item.id === id);
      if (!latest || latest.kind !== 'redis' || latest.selectedKey !== key) return;
      get().updateTab(id, {
        value,
        valueLoading: false,
        ttlDraft: value.ttl >= 0 ? String(value.ttl) : '',
      } as Partial<DbTab>);
    } catch (error) {
      get().updateTab(id, { valueLoading: false, value: null } as Partial<DbTab>);
      get().toast('error', 'Could not read the key.', errorDetail(error));
    }
  },

  /** Scan the other logical databases for the tab's MATCH pattern. */
  async redisSearchAll(id) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || tab.kind !== 'redis') return;
    const pattern = tab.filter.trim();
    if (!pattern || pattern === '*') {
      get().toast('warning', 'Type a key pattern first, for example user:*.');
      return;
    }
    get().updateTab(id, {
      dbSearch: { pattern, hits: [], databasesScanned: 0, truncated: false, loading: true },
    } as Partial<DbTab>);
    try {
      const result = await bridge.request<RedisSearchAllResult>(DB_METHODS.redisSearchAll, {
        connectionId: tab.connectionId,
        match: pattern,
        limit: 300,
      });
      const latest = get().tabs.find((item) => item.id === id);
      if (!latest || latest.kind !== 'redis') return;
      // A newer search, or a closed panel, owns the state now.
      if (latest.dbSearch?.pattern !== pattern || !latest.dbSearch.loading) return;
      get().updateTab(id, {
        dbSearch: {
          pattern,
          hits: result.hits,
          databasesScanned: result.databasesScanned,
          truncated: result.truncated,
          durationMs: result.durationMs,
          loading: false,
        },
      } as Partial<DbTab>);
    } catch (error) {
      const latest = get().tabs.find((item) => item.id === id);
      if (!latest || latest.kind !== 'redis' || latest.dbSearch?.pattern !== pattern) return;
      get().updateTab(id, { dbSearch: null } as Partial<DbTab>);
      get().toast('error', 'Could not search the other databases.', errorDetail(error));
    }
  },

  closeRedisSearch(id) {
    get().updateTab(id, { dbSearch: null } as Partial<DbTab>);
  },

  /** A second key tab on the same connection, so two keys can be compared. */
  async openRedisKey(tabId, key) {
    const source = get().tabs.find((item) => item.id === tabId);
    if (!source || source.kind !== 'redis') return;
    const count = get().tabs.filter(
      (item) => item.kind === 'redis' && item.connectionId === source.connectionId,
    ).length;
    const tab: RedisTab = {
      ...source,
      // The sequence number only names the tab; the id must stay unique even
      // when an earlier tab was closed.
      id: `redis:${source.connectionId}:${cryptoId()}`,
      title: `Keys ${count + 1}`,
      keys: [],
      cursor: '0',
      done: false,
      loading: false,
      selectedKey: null,
      value: null,
      valueLoading: false,
      ttlDraft: '',
      dbSearch: null,
    };
    if (!openTab(set, get, tab)) return;
    await get().redisLoad(tab.id, true);
    await get().redisSelectKey(tab.id, key);
  },

  /** Jump from a cross-database hit to the key, in its own database. */
  async openKeyInDatabase(tabId, db, key) {
    const tab = get().tabs.find((item) => item.id === tabId);
    if (!tab || tab.kind !== 'redis') return;
    if (tab.connectionId !== get().activeId) {
      get().toast('warning', 'Switch to that connection first.');
      return;
    }
    if (db !== get().redisDatabase && !(await get().redisSelectDb(db))) return;
    await get().redisSelectKey(tabId, key);
  },

  async redisSetTtl(id, ttl) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || tab.kind !== 'redis' || !tab.selectedKey) return;
    try {
      await bridge.request(DB_METHODS.redisSetTtl, {
        connectionId: tab.connectionId,
        key: tab.selectedKey,
        ttl,
      });
      await get().redisSelectKey(id, tab.selectedKey);
      get().toast('success', ttl > 0 ? `TTL set to ${ttl}s.` : 'Key will not expire.');
    } catch (error) {
      get().toast('error', 'Could not update the TTL.', errorDetail(error));
    }
  },

  async redisDelete(id, key) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || tab.kind !== 'redis') return;
    try {
      const result = await bridge.request<{ ok: boolean }>(DB_METHODS.redisDelete, {
        connectionId: tab.connectionId,
        key,
      });
      if (!result.ok) return;
      await get().redisLoad(id, true);
      get().toast('success', 'Key deleted.');
    } catch (error) {
      get().toast('error', 'Could not delete the key.', errorDetail(error));
    }
  },

  async redisRename(id, key, newKey) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || tab.kind !== 'redis' || !newKey || newKey === key) return;
    try {
      await bridge.request(DB_METHODS.redisRename, {
        connectionId: tab.connectionId,
        key,
        newKey,
      });
      await get().redisLoad(id, true);
      get().toast('success', 'Key renamed.');
    } catch (error) {
      get().toast('error', 'Could not rename the key.', errorDetail(error));
    }
  },

  async redisDuplicate(id, key) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || tab.kind !== 'redis') return null;
    try {
      const copy = await bridge.request<string>(DB_METHODS.redisDuplicate, {
        connectionId: tab.connectionId,
        key,
      });
      await get().redisLoad(id, true);
      get().toast('success', `Key copied to ${copy}.`);
      return copy;
    } catch (error) {
      get().toast('error', 'Could not duplicate the key.', errorDetail(error));
      return null;
    }
  },

  async lookupValues(id, ref) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || tab.kind !== 'table') return [];
    try {
      return await bridge.request<string[]>(DB_METHODS.lookupValues, {
        connectionId: tab.connectionId,
        schema: ref.schema,
        table: ref.table,
        column: ref.column,
        limit: 200,
      });
    } catch {
      return [];
    }
  },

  async redisEdit(id, edit) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || tab.kind !== 'redis') return;
    if (tab.value?.binary) {
      get().toast('warning', 'This key holds binary data, which editing here would corrupt.');
      return;
    }
    try {
      await bridge.request(DB_METHODS.redisEdit, { connectionId: tab.connectionId, edit });
      const latest = get().tabs.find((item) => item.id === id);
      if (latest && latest.kind === 'redis' && latest.selectedKey === edit.key) {
        await get().redisSelectKey(id, edit.key);
      }
    } catch (error) {
      get().toast('error', 'Could not update the key.', errorDetail(error));
    }
  },

  async redisSave(id, data) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || tab.kind !== 'redis' || !tab.selectedKey) return;
    try {
      const result = await bridge.request<{ ok: boolean }>(DB_METHODS.redisSaveValue, {
        connectionId: tab.connectionId,
        key: tab.selectedKey,
        data,
        expected: tab.value?.data,
        ttl: Number(tab.ttlDraft) > 0 ? Number(tab.ttlDraft) : undefined,
      });
      if (!result.ok) return;
      await get().redisSelectKey(id, tab.selectedKey);
      get().toast('success', 'Key saved.');
    } catch (error) {
      get().toast('error', 'Could not save the key.', errorDetail(error));
    }
  },

  setRedisFilter(id, filter) {
    get().updateTab(id, { filter } as Partial<DbTab>);
    scheduleRedisScan(get, id);
  },
  setRedisType(id, type) {
    get().updateTab(id, { typeFilter: type } as Partial<DbTab>);
    scheduleRedisScan(get, id);
  },
  setRedisCommand(id, command) {
    get().updateTab(id, { command } as Partial<DbTab>);
  },

  async redisCommand(id) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || tab.kind !== 'redis-console') return;
    const argv = splitCommand(tab.command);
    if (argv.length === 0) return;
    const entryId = cryptoId();
    get().updateTab(id, {
      running: true,
      command: '',
      entries: [...tab.entries, { id: entryId, command: tab.command }],
    } as Partial<DbTab>);
    try {
      const result = await bridge.request<{ type: string; value: unknown; durationMs: number }>(
        DB_METHODS.redisCommand,
        { connectionId: tab.connectionId, argv },
      );
      const current = get().tabs.find((item) => item.id === id);
      if (current?.kind === 'redis-console') {
        get().updateTab(id, {
          running: false,
          entries: current.entries.map((entry) =>
            entry.id === entryId
              ? { ...entry, result: result.value, type: result.type, durationMs: result.durationMs }
              : entry,
          ),
        } as Partial<DbTab>);
      }
    } catch (error) {
      const current = get().tabs.find((item) => item.id === id);
      if (current?.kind === 'redis-console') {
        get().updateTab(id, {
          running: false,
          entries: current.entries.map((entry) =>
            entry.id === entryId ? { ...entry, error: errorDetail(error) } : entry,
          ),
        } as Partial<DbTab>);
      }
    }
  },

  async openHistoryEntries(id) {
    const tab = get().tabs.find((item) => item.id === id);
    if (!tab || tab.kind !== 'history') return;
    get().updateTab(id, { loading: true } as Partial<DbTab>);
    try {
      const entries = await bridge.request<QueryHistoryEntry[]>(DB_METHODS.history, {
        connectionId: tab.connectionId ?? undefined,
      });
      get().updateTab(id, { entries, loading: false } as Partial<DbTab>);
    } catch (error) {
      get().updateTab(id, { loading: false } as Partial<DbTab>);
      get().toast('error', 'Could not load query history.', errorDetail(error));
    }
  },

  async copy(text) {
    await bridge.request(DB_METHODS.copy, { text });
    get().toast('success', 'Copied to clipboard.');
  },
  async confirm(title, detail, confirmLabel) {
    return bridge.request<boolean>(DB_METHODS.confirm, { title, detail, confirmLabel });
  },
  toast(kind, message, detail) {
    set((state) => {
      // A failing connection retries while the panel stays open; repeating the
      // same sentence would bury the view under identical cards.
      if (
        state.toasts.some(
          (toast) => toast.kind === kind && toast.message === message && toast.detail === detail,
        )
      ) {
        return {};
      }
      const id = cryptoId();
      return { toasts: [...state.toasts, { id, kind, message, detail }].slice(-MAX_TOASTS) };
    });
  },
  dismissToast(id) {
    set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) }));
  },
}));

type DbSet = (patch: Partial<DbUiState> | ((state: DbUiState) => Partial<DbUiState>)) => void;
type DbGet = () => DbUiState;

/**
 * Activates the tab that already carries this id, or appends and activates a
 * new one. Returns whether it was created, so a caller only fetches data for a
 * tab that has just opened.
 */
/** Typing in the key filter should re-scan, not wait for the Scan button. */
const scanTimers = new Map<string, ReturnType<typeof setTimeout>>();

function scheduleRedisScan(get: DbGet, id: string): void {
  const pending = scanTimers.get(id);
  if (pending) clearTimeout(pending);
  scanTimers.set(
    id,
    setTimeout(() => {
      scanTimers.delete(id);
      const tab = get().tabs.find((item) => item.id === id);
      if (!tab || tab.kind !== 'redis') return;
      void get().redisLoad(id, true);
    }, 250),
  );
}

function openTab(set: DbSet, get: DbGet, tab: DbTab): boolean {
  if (get().tabs.some((item) => item.id === tab.id)) {
    set({ activeTabId: tab.id });
    return false;
  }
  set((state) => ({ tabs: [...state.tabs, tab], activeTabId: tab.id }));
  return true;
}

function buildEditRequest(state: DbUiState, id: string): EditRequest | null {
  const tab = state.tabs.find((item) => item.id === id);
  if (!tab || tab.kind !== 'table' || !tab.data) return null;
  const edits: EditRequest['edits'] = [];
  for (const [rowId, changes] of Object.entries(tab.edits)) {
    edits.push({ kind: 'update', rowId, changes });
  }
  for (const rowId of tab.deletes) {
    edits.push({ kind: 'delete', rowId });
  }
  for (const values of tab.inserts) {
    edits.push({ kind: 'insert', values });
  }
  return {
    connectionId: tab.connectionId,
    schema: tab.schema,
    table: tab.table,
    pkColumns: tab.data.pkColumns,
    edits,
  };
}

function splitCommand(command: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let index = 0; index < command.length; index++) {
    const ch = command[index]!;
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && index + 1 < command.length) current += command[++index];
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        parts.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current) parts.push(current);
  return parts;
}

function blankProfile(): ConnectionProfile {
  return {
    id: cryptoId(),
    kind: 'postgres',
    name: 'Local PostgreSQL',
    host: 'localhost',
    port: 5432,
    database: 'postgres',
    user: 'postgres',
    ssl: 'disable',
    scope: 'global',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

function cryptoId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}
