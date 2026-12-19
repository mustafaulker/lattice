import type {
  CellEdit,
  ConnectionGroupIcon,
  ConnectionProfile,
  ConnectionScope,
  DbActivityResult,
  DbSearchResult,
  ImportSource,
  QueryHistoryEntry,
  QueryResult,
  RedisKeyHit,
  RedisKeyInfo,
  RedisValue,
  TableDataResult,
  TableFilter,
  TestConnectionResult,
  TextDraft,
} from '@lattice/protocol';
import type { ChartConfig } from '../chartData';
import type { ActivitySample } from './activity';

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
  /** Counts the runs, so a new result does not inherit the sorting and filter of the last one. */
  runId: number;
  /** Shows the result as a chart; kept while the next run returns the same columns. */
  chart: ChartConfig | null;
  running: boolean;
  fetching?: boolean;
  /** A transaction waits for commit or rollback. */
  transactionOpen?: boolean;
  error?: string;
}

/** A new row that has not been saved. */
export interface DraftRow {
  id: string;
  values: Record<string, string | null>;
}

export type TableOrder = { column: string; direction: 'asc' | 'desc' }[];

export interface TableTab {
  kind: 'table';
  id: string;
  title: string;
  connectionId: string;
  schema: string;
  table: string;
  data: TableDataResult | null;
  offset: number;
  loading: boolean;
  saving?: boolean;
  error?: string;
  /** Key of the selected row, see `rowKey`; an index would move to another row after a filter. */
  selectedRow: string | null;
  /** Changed cells by row id and column. */
  edits: Record<string, Record<string, CellEdit>>;
  inserts: DraftRow[];
  /** Rows to delete by row id, with the values the user saw. */
  deletes: Record<string, Record<string, string | null>>;
  filters?: TableFilter[];
  orderBy?: TableOrder;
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
  connectionId: string;
  entries: QueryHistoryEntry[];
  loading: boolean;
}

export interface ActivityTab {
  kind: 'activity';
  id: string;
  title: string;
  connectionId: string;
  result: DbActivityResult | null;
  /** Recent readings, oldest first. */
  history: ActivitySample[];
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
  db: number;
  filter: string;
  typeFilter: string;
  keys: RedisKeyInfo[];
  /** Where the next scan continues; null before the first one. */
  cursor: string | null;
  done: boolean;
  loading: boolean;
  selectedKey: string | null;
  value: RedisValue | null;
  valueLoading: boolean;
  ttlDraft: string;
  /** Text of a string key the user has changed but not saved, with the text it started from. */
  draft: TextDraft | null;
  /** Unsaved text in the fields of a hash, list, set or sorted set, by `fieldName`. */
  fields: Record<string, TextDraft>;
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
  db: number;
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
  db: number;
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
  /** The profile as it was opened, to tell whether closing would lose input. */
  initial: ConnectionProfile;
  password: string;
  hasPassword: boolean;
  /** True when an existing connection is being edited. */
  editing: boolean;
  test?: TestConnectionResult;
  testing?: boolean;
}

export interface ImportState {
  sources: ImportSource[];
  /** Keys of the ticked connections. */
  selected: string[];
  loading: boolean;
  scope: ConnectionScope;
}

export type TabKind = DbTab['kind'];
export type TabOf<K extends TabKind> = Extract<DbTab, { kind: K }>;
