import type {
  ConnectionGroup,
  ConnectionProfile,
  ConnectionScope,
  ConnectionState,
  ConnectionSummary,
  DbCatalog,
  DbConfig,
  DbInitPayload,
  RedisDatabaseInfo,
  RedisEdit,
  SavedQuery,
  SavedTab,
  TableFilter,
} from '@lattice/protocol';
import type { ToastItem } from '@lattice/ui/core';
import type { ConnectionDialogState, DbTab, GroupDialogState, TableOrder } from './types';

export interface DbUiState {
  initialized: boolean;
  config: DbConfig;
  version: string;
  /** Name of the open folder, when the window has one. */
  workspace?: string;
  init(payload: DbInitPayload): void;
  applyConfig(config: DbConfig): void;
  setWorkspace(name?: string): void;

  connections: ConnectionSummary[];
  /** Live connections only. */
  states: Record<string, ConnectionState>;
  catalogs: Record<string, DbCatalog>;
  redisDatabases: Record<string, RedisDatabaseInfo[]>;
  /** The connection the sidebar and toolbar show; always the one of the active tab. */
  activeId: string | null;
  /** The connection that is being opened. */
  loadingId: string | null;
  /** The connection whose catalog is being read. */
  catalogLoading: string | null;
  dialog: ConnectionDialogState | null;
  saving: boolean;
  setConnections(connections: ConnectionSummary[]): void;
  refreshConnections(): Promise<void>;
  /** Shows a connection and its last tab, and connects first if needed. */
  selectConnection(id: string): Promise<void>;
  /** Connects unless it is connected already; resolves to false after a failure. */
  connect(id: string): Promise<boolean>;
  reconnect(id: string): Promise<void>;
  disconnect(id: string): Promise<void>;
  deleteConnection(id: string): Promise<void>;
  setConnectionScope(id: string, scope: ConnectionScope): Promise<void>;
  refreshCatalog(id: string): Promise<void>;
  refreshRedisDatabases(id: string): Promise<void>;
  openDialog(profile?: ConnectionProfile, hasPassword?: boolean): void;
  newConnectionInGroup(groupId: string): void;
  /** Closes the form; asks first when it holds changes. */
  closeDialog(): Promise<void>;
  setDialog(partial: Partial<ConnectionDialogState>): void;
  testDialog(): Promise<void>;
  saveDialog(connect: boolean): Promise<void>;

  groups: ConnectionGroup[];
  groupDialog: GroupDialogState | null;
  setGroups(groups: ConnectionGroup[]): void;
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

  tabs: DbTab[];
  activeTabId: string | null;
  /** Consoles that were closed with text in them, newest first. */
  closed: SavedTab[];
  activateTab(id: string): void;
  /** Closes a tab, after asking when that loses work; resolves to false when the user keeps it. */
  closeTab(id: string): Promise<boolean>;
  reopenTab(): void;

  openConsole(sql?: string, connectionId?: string): void;
  setSql(id: string, sql: string): void;
  setMode(id: string, mode: 'auto' | 'manual'): void;
  runConsole(id: string, sql?: string, explain?: boolean): Promise<void>;
  cancelConsole(id: string): Promise<void>;
  commitConsole(id: string): Promise<void>;
  rollbackConsole(id: string): Promise<void>;
  setResultIndex(id: string, index: number): void;
  fetchMore(id: string): Promise<void>;

  saved: SavedQuery[];
  saveQuery(sql: string, connectionId?: string, id?: string): Promise<void>;
  renameSaved(query: SavedQuery): Promise<void>;
  deleteSaved(query: SavedQuery): Promise<void>;
  openSaved(query: SavedQuery): void;

  openTable(connectionId: string, schema: string, table: string, filters?: TableFilter[]): void;
  reloadTable(id: string): Promise<void>;
  /** Loads other rows; asks first when that would drop unsaved changes. */
  changeTable(
    id: string,
    change: { offset?: number; orderBy?: TableOrder; filters?: TableFilter[] },
  ): Promise<void>;
  sortTable(id: string, column: string): Promise<void>;
  selectRow(id: string, key: string | null): void;
  setCell(id: string, key: string, column: string, value: string | null): void;
  addRow(id: string): void;
  deleteRow(id: string, key: string): void;
  revertRow(id: string, key: string): void;
  revertEdits(id: string): void;
  submitEdits(id: string): Promise<void>;
  lookupValues(id: string, ref: { schema: string; table: string; column: string }): Promise<string[]>;

  openDdl(connectionId: string, schema: string, table: string): Promise<void>;
  openErd(connectionId: string, schema?: string): void;
  openHistory(connectionId: string): void;
  loadHistory(id: string): Promise<void>;
  clearHistory(id: string): Promise<void>;
  openActivity(connectionId: string): void;
  loadActivity(id: string): Promise<void>;
  setActivityAutoRefresh(id: string, value: boolean): void;
  cancelSession(id: string, pid: number, terminate: boolean): Promise<void>;
  openSearch(connectionId: string): void;
  searchData(id: string, query: string): Promise<void>;

  openRedis(connectionId: string, db?: number): Promise<void>;
  openRedisConsole(connectionId: string, db?: number): void;
  redisLoad(id: string, reset?: boolean): Promise<void>;
  redisSelectKey(id: string, key: string): Promise<void>;
  redisReloadKey(id: string): Promise<void>;
  redisSearchAll(id: string): Promise<void>;
  closeRedisSearch(id: string): void;
  openRedisKey(id: string, key: string): Promise<void>;
  openKeyInDatabase(id: string, db: number, key: string): Promise<void>;
  setRedisFilter(id: string, filter: string): void;
  setRedisType(id: string, type: string): void;
  setRedisDraft(id: string, text: string | null): void;
  setRedisTtlDraft(id: string, ttl: string): void;
  redisSetTtl(id: string, ttl: number): Promise<void>;
  redisDelete(id: string, key: string): Promise<void>;
  redisRename(id: string, key: string, newKey: string): Promise<void>;
  redisDuplicate(id: string, key: string): Promise<void>;
  redisSave(id: string): Promise<void>;
  /** Resolves to false when nothing was changed, so the input can keep its text. */
  redisEdit(id: string, edit: RedisEdit): Promise<boolean>;
  setRedisCommand(id: string, command: string): void;
  redisCommand(id: string): Promise<void>;
  clearRedisConsole(id: string): void;

  toasts: ToastItem[];
  copy(text: string): Promise<void>;
  confirm(title: string, detail: string, confirmLabel: string): Promise<boolean>;
  toast(kind: ToastItem['kind'], message: string, detail?: string, action?: ToastItem['action']): void;
  dismissToast(id: string): void;
}
