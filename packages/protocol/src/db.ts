import type { DbKind } from './kinds';
import type { SqlDialect } from './sql';
import type { UiConfig } from './ui';

export type PgSslMode = 'disable' | 'prefer' | 'require' | 'verify-full';

/**
 * Where a profile is stored: `global` keeps it in every window (globalState),
 * `workspace` keeps it in the open folder only (workspaceState). Unset reads as
 * `global`, which is how every profile created before the setting existed is
 * treated.
 */
export type ConnectionScope = 'global' | 'workspace';

export interface ConnectionProfile {
  /** Group this connection belongs to; unset means ungrouped. */
  groupId?: string;
  id: string;
  kind: DbKind;
  name: string;
  /** Storage scope of this profile; see {@link ConnectionScope}. */
  scope?: ConnectionScope;
  /** Sidebar glyph; unset falls back to the database kind's icon. */
  icon?: ConnectionGroupIcon;
  /** Empty for a database that is a file. MongoDB takes several, separated by commas. */
  host: string;
  port: number;
  /** Path of a SQLite database. */
  file?: string;
  database?: string;
  /** Redis logical database index (0-15 by default). */
  redisDatabase?: number;
  user?: string;
  /** MongoDB: the database that holds the user, usually `admin`. */
  authDatabase?: string;
  /** MongoDB: look the servers up in DNS, as `mongodb+srv://` addresses do. */
  srv?: boolean;
  /** MongoDB: more settings in URL form, such as `replicaSet=rs0&readPreference=secondary`. */
  options?: string;
  ssl?: PgSslMode;
  sslCaPath?: string;
  readOnly?: boolean;
  color?: string;
  /** Optional folder name shown in the connection list. */
  group?: string;
  connectTimeoutMs?: number;
  createdAt: number;
  updatedAt: number;
}

export interface ConnectionSummary {
  profile: ConnectionProfile;
  hasPassword: boolean;
}

export interface DbConfig {
  maxRows: number;
  confirmWrites: boolean;
  historyLimit: number;
  /** Default connect timeout for new pools; profiles may override it. */
  connectTimeoutMs: number;
  ui: UiConfig;
}

export type ConnectionGroupIcon =
  | 'folder'
  | 'database'
  | 'layers'
  | 'table'
  | 'key'
  | 'terminal'
  | 'cloud-download'
  | 'cloud-upload'
  | 'lock'
  | 'dot'
  | 'star'
  | 'globe'
  | 'zap'
  | 'clock'
  | 'user'
  | 'tag'
  | 'calendar'
  | 'search'
  | 'palette'
  | 'link';

/**
 * Swatch palette for groups, Redis key prefixes and the group dialog. The host
 * assigns a new group's colour from it, so the list lives beside the model.
 */
export const GROUP_COLORS = [
  '#5b9df9',
  '#b87ad4',
  '#3fbfa0',
  '#d7a94e',
  '#e07a5f',
  '#8fca7a',
  '#7fb3e8',
  '#d8798f',
] as const;

export interface ConnectionGroup {
  id: string;
  name: string;
  /** Swatch from the shared palette; also tints the group row. */
  color?: string;
  icon: ConnectionGroupIcon;
  description?: string;
  /** Groups nest one inside another; unset means a top-level group. */
  parentId?: string;
  /** Position among its siblings. */
  order: number;
}

export interface SaveGroupParams {
  id?: string;
  name: string;
  color?: string;
  icon?: ConnectionGroupIcon;
  description?: string;
  /** Parent group; `null` moves it back to the top level. */
  parentId?: string | null;
}

export interface SavedQuery {
  id: string;
  name: string;
  sql: string;
  /** The connection the query was written for; unset means any connection. */
  connectionId?: string;
  createdAt: number;
}

export interface SaveQueryParams {
  id?: string;
  name: string;
  sql: string;
  connectionId?: string;
}

export interface DbInitPayload {
  connections: ConnectionSummary[];
  groups: ConnectionGroup[];
  saved: SavedQuery[];
  lastConnectionId?: string;
  session?: DbSession;
  version?: string;
  /** Name of the open folder, when the window has one; unset in a bare window. */
  workspace?: string;
  config: DbConfig;
}

export interface SaveConnectionParams {
  profile: ConnectionProfile;
  /** undefined keeps the stored secret, null clears it. */
  password?: string | null;
}

export interface ConnectParams {
  id: string;
  /** Ends the current connection first, with every transaction open on it. */
  reconnect?: boolean;
}

export interface ConnectResult {
  state: ConnectionState;
  catalog?: DbCatalog;
  documents?: DocumentCatalog;
  redisDatabases?: RedisDatabaseInfo[];
}

/** A pending change of one table cell, with the value it replaces. */
export interface CellEdit {
  value: string | null;
  original: string | null;
}

export type TableFilter = { column: string; op: 'eq'; value: string };

/** A tab as it is stored, so that unsaved work survives a closed or reloaded window. */
export type SavedTab = { id: string; title: string; connectionId: string } & (
  | { kind: 'console'; sql: string; mode: 'auto' | 'manual' }
  | {
      kind: 'table';
      schema: string;
      table: string;
      offset: number;
      filters?: TableFilter[];
      orderBy?: { column: string; direction: 'asc' | 'desc' }[];
      edits: Record<string, Record<string, CellEdit>>;
      inserts: { id: string; values: Record<string, string | null> }[];
      deletes: string[];
    }
  | {
      kind: 'redis';
      db: number;
      filter: string;
      typeFilter: string;
      selectedKey: string | null;
      draft: { text: string; original: string } | null;
    }
  | { kind: 'redis-console'; db: number; command: string }
  | {
      kind: 'documents';
      namespace: string;
      collection: string;
      query: DocumentQuery;
      /** Unsaved text by document id; a new document has an id that starts with `draft:`. */
      drafts: Record<string, DocumentDraft>;
    }
);

export interface DbSession {
  tabs: SavedTab[];
  activeTabId: string | null;
  /** Consoles that were closed with text in them, newest first. */
  closed: SavedTab[];
}

export interface CommitTransactionParams {
  connectionId: string;
  sessionId: string;
}

export interface ExportParams {
  filename: string;
  format: 'csv' | 'json' | 'sql';
  /** Schema and table the rows come from, for INSERT statements. */
  table?: string[];
  dialect?: SqlDialect;
  columns: QueryColumn[];
  rows: (string | null)[][];
}

export interface ConnectionState {
  id: string;
  connected: boolean;
  error?: string;
  serverVersion?: string;
  currentDatabase?: string;
  databases?: string[];
}

export interface TestConnectionResult {
  ok: boolean;
  message: string;
  latencyMs?: number;
  serverVersion?: string;
}

export interface DbColumn {
  name: string;
  dataType: string;
  nullable: boolean;
  defaultValue?: string;
  isPrimaryKey: boolean;
  isForeignKey: boolean;
  /** Target of the foreign key, when this column references another table. */
  references?: { schema: string; table: string; column: string };
  ordinal: number;
  comment?: string;
}

export type DbTableKind = 'table' | 'view' | 'materialized-view' | 'foreign-table' | 'partitioned-table';

export interface DbTable {
  schema: string;
  name: string;
  kind: DbTableKind;
  columns: DbColumn[];
  rowEstimate?: number;
  comment?: string;
}

export interface DbFunction {
  schema: string;
  name: string;
  signature: string;
  kind: string;
}

export interface DbSchema {
  name: string;
  tables: DbTable[];
  functions: DbFunction[];
}

export interface DbActivityParams {
  connectionId: string;
  includeIdle?: boolean;
}

export interface DbActivitySession {
  pid: number;
  user: string;
  database: string;
  application: string;
  client: string;
  state: string;
  query: string;
  durationMs: number | null;
  waitEvent: string | null;
  backendType: string;
}

export interface DbActivityResult {
  sessions: DbActivitySession[];
  /**
   * Every backend of this tool window reports this `application_name`; those
   * sessions are shown but can never be cancelled from the panel.
   */
  ownApplication: string;
  durationMs: number;
}

export interface DbSearchParams {
  query: string;
  /** Restrict the scan to these schemas; every user schema when omitted. */
  schemas?: string[];
  limitPerTable?: number;
  maxTables?: number;
}

export interface DbSearchHit {
  schema: string;
  table: string;
  /** The column whose text matched the query. */
  column: string;
  /** Primary-key values, used to open the row; null when the table has no key. */
  key: Record<string, string> | null;
  /** Text of the matched column. */
  value: string;
  preview: Array<{ column: string; value: string | null }>;
}

export interface DbSearchResult {
  hits: DbSearchHit[];
  tablesScanned: number;
  tablesTotal: number;
  /** True when the scan stopped on the time or hit budget. */
  truncated: boolean;
  durationMs: number;
}

export interface DbCatalog {
  database: string;
  serverVersion: string;
  currentUser: string;
  schemas: DbSchema[];
  databases: string[];
}

export interface QueryColumn {
  name: string;
  dataType: string;
  typeOid?: number;
  nullable?: boolean;
  schema?: string;
  table?: string;
  primaryKey?: boolean;
}

/**
 * Whether a column type holds numbers. Grids right-align these and an export
 * leaves their values unquoted, so both read the same list of type names.
 */
export function isNumericType(dataType?: string | null): boolean {
  return /int|numeric|decimal|float|double|real|serial/i.test(dataType ?? '');
}

export interface QueryResult {
  statement: string;
  columns: QueryColumn[];
  rows: (string | null)[][];
  rowCount: number;
  command: string;
  durationMs: number;
  notices: string[];
  truncated: boolean;
  /** Present when more rows can be fetched through `db/fetchMore`. */
  resultId?: string;
}

export interface QueryResponse {
  results: QueryResult[];
  durationMs: number;
  /** A transaction waits for commit or rollback, also when the user typed `begin` in auto mode. */
  transactionOpen?: boolean;
  /** Set instead of a thrown error, so the window still learns whether a transaction is open. */
  error?: string;
}

export interface ExecuteParams {
  connectionId: string;
  sql: string;
  /** Console session id, used for manual transactions and cancellation. */
  sessionId: string;
  maxRows?: number;
  mode?: 'auto' | 'manual';
}

export interface FetchMoreParams {
  connectionId: string;
  resultId: string;
  rows?: number;
}

export interface TableDataParams {
  connectionId: string;
  schema: string;
  table: string;
  limit?: number;
  offset?: number;
  orderBy?: { column: string; direction: 'asc' | 'desc' }[];
  filters?: {
    column: string;
    op: 'eq' | 'neq' | 'lt' | 'lte' | 'gt' | 'gte' | 'like' | 'ilike' | 'isnull' | 'notnull';
    value?: string;
  }[];
}

export interface TableDataResult extends QueryResult {
  schema: string;
  table: string;
  rowIds: (string | null)[];
  pkColumns: string[];
  editable: boolean;
  limit: number;
  offset: number;
}

export interface EditRequest {
  connectionId: string;
  schema: string;
  table: string;
  pkColumns: string[];
  edits: PendingEdit[];
}

export interface PendingEdit {
  kind: 'update' | 'insert' | 'delete';
  /** For update/delete: serialized primary key values from the grid row. */
  rowId?: string;
  values?: Record<string, string | null>;
  changes?: Record<string, string | null>;
  /** The loaded values of the changed columns; the save is refused when a row holds others by now. */
  original?: Record<string, string | null>;
}

export interface EditPreview {
  statements: { sql: string; params: (string | null)[] }[];
  warning?: string;
}

export interface EditResult {
  updated: number;
  inserted: number;
  deleted: number;
  durationMs: number;
  /** The user declined the confirmation; nothing was saved. */
  cancelled?: boolean;
}

export interface DdlResult {
  sql: string;
  generated: boolean;
}

export interface QueryHistoryEntry {
  id: string;
  connectionId: string;
  sql: string;
  startedAt: number;
  durationMs: number;
  rowCount: number;
  error?: string;
}

export interface RedisKeyInfo {
  key: string;
  type: string;
  ttl: number;
  memoryBytes?: number;
}

export interface RedisScanParams {
  connectionId: string;
  db: number;
  cursor?: string;
  match?: string;
  type?: string;
  count?: number;
}

export interface RedisScanResult {
  cursor: string;
  done: boolean;
  keys: RedisKeyInfo[];
}

export type RedisValueData =
  | { kind: 'string'; value: string }
  | { kind: 'hash'; entries: [string, string][] }
  | { kind: 'list'; values: string[] }
  | { kind: 'set'; values: string[] }
  | { kind: 'zset'; values: { value: string; score: string }[] }
  | { kind: 'stream'; entries: { id: string; fields: [string, string][] }[] }
  | { kind: 'none' };

export interface RedisValue {
  key: string;
  type: string;
  ttl: number;
  memoryBytes?: number;
  encoding?: string;
  data: RedisValueData;
  cursor?: string;
  truncated: boolean;
  /** Holds bytes that are not text; writing the shown value back would corrupt them. */
  binary?: boolean;
}

export interface RedisCommandParams {
  connectionId: string;
  /** Database the prompt shows. */
  db: number;
  argv: string[];
}

export interface RedisCommandResult {
  type: string;
  value: unknown;
  durationMs: number;
  /** Database the console is in after the command. */
  db: number;
}

export interface RedisKeyParams {
  connectionId: string;
  db: number;
  key: string;
}

export interface RedisTtlParams extends RedisKeyParams {
  ttl: number;
}

export interface RedisRenameParams extends RedisKeyParams {
  newKey: string;
}

export interface RedisSaveParams extends RedisKeyParams {
  value: string;
  /** The text the user edited; the save is refused when the key has changed since. */
  expected: string;
  ttl?: number;
}

/**
 * One granular edit inside an existing Redis collection. `expected` is the value on screen: an edit
 * is refused when the key holds another one by now. The `Add` edits never overwrite.
 */
export type RedisEdit =
  | { op: 'hashAdd'; key: string; field: string; value: string }
  | { op: 'hashSet'; key: string; field: string; value: string; expected: string }
  | { op: 'hashDelete'; key: string; field: string }
  | { op: 'listSet'; key: string; index: number; value: string; expected: string }
  | { op: 'listPush'; key: string; value: string; position: 'head' | 'tail' }
  | { op: 'listRemove'; key: string; index: number; expected: string }
  | { op: 'setAdd'; key: string; member: string }
  | { op: 'setReplace'; key: string; member: string; next: string }
  | { op: 'setRemove'; key: string; member: string }
  | { op: 'zsetAdd'; key: string; member: string; score: number }
  | { op: 'zsetSet'; key: string; member: string; score: number; expected: string }
  | { op: 'zsetRemove'; key: string; member: string };

export interface ValueLookupParams {
  connectionId: string;
  schema: string;
  table: string;
  column: string;
  limit?: number;
}

export interface RedisEditParams {
  connectionId: string;
  db: number;
  edit: RedisEdit;
}

export interface RedisDatabaseInfo {
  index: number;
  keys: number;
}

/** A key found while scanning every logical database of one server. */
export interface RedisKeyHit {
  db: number;
  key: string;
  type: string;
  ttl: number;
}

export interface RedisSearchAllParams {
  connectionId: string;
  /** MATCH pattern; `*` returns the first keys of each database. */
  match: string;
  limit?: number;
}

export interface RedisSearchAllResult {
  hits: RedisKeyHit[];
  /** Databases that held keys and were actually scanned. */
  databasesScanned: number;
  /** True when the hit or time budget stopped the scan early. */
  truncated: boolean;
  durationMs: number;
}

/** Collections of a document database, grouped by database (MongoDB) or bucket and scope (Couchbase). */
export interface DocumentCatalog {
  serverVersion: string;
  namespaces: DocumentNamespace[];
}

export interface DocumentNamespace {
  name: string;
  collections: DocumentCollection[];
}

export interface DocumentCollection {
  name: string;
  kind: 'collection' | 'view';
  /** Estimated number of documents, when the server knows it without a scan. */
  count?: number;
}

/** What a collection view shows. Empty texts mean no filter and the natural order. */
export interface DocumentQuery {
  mode: 'find' | 'aggregate';
  /** MongoDB: a query object, or a pipeline in `aggregate` mode. Couchbase: a WHERE condition. */
  filter: string;
  /** MongoDB: a sort object. Couchbase: an ORDER BY list. */
  sort: string;
}

/** Text being edited, with the text it started from; `original` is unset for a new document. */
export interface DocumentDraft {
  text: string;
  original?: string;
  version?: string;
}

export interface DocumentParams {
  connectionId: string;
  namespace: string;
  collection: string;
}

export interface DocumentFindParams extends DocumentParams {
  query: DocumentQuery;
  limit: number;
  skip: number;
}

export interface DocumentRow {
  /** Identifies the document in later requests; unset in an aggregation, whose rows are not stored. */
  id?: string;
  /** Short form of the id for the list. */
  label: string;
  /** Pretty-printed JSON. It must describe every value exactly, so that saving changes nothing else. */
  text: string;
  /** Server version of the document, where one exists; a save is refused when it has moved on. */
  version?: string;
  /** Only the start of a large document; read it as a whole before editing. */
  truncated?: boolean;
}

export interface DocumentFindResult {
  rows: DocumentRow[];
  more: boolean;
  durationMs: number;
  editable: boolean;
}

export interface DocumentKeyParams extends DocumentParams {
  id: string;
}

export interface DocumentSaveParams extends DocumentParams {
  /** Unset for a new document; Couchbase takes its key from here even then. */
  id?: string;
  isNew?: boolean;
  text: string;
  /** What the user started from. The save is refused when the stored document differs by now. */
  original?: string;
  version?: string;
}

export interface DocumentDeleteParams extends DocumentKeyParams {
  original: string;
  version?: string;
}

export interface DocumentCountResult {
  count: number;
}

export interface DocumentIndex {
  name: string;
  /** Definition as text. */
  definition: string;
}
