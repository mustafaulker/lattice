import type {
  ConnectionProfile,
  DbActivityParams,
  DbActivityResult,
  DbCatalog,
  DbSearchParams,
  DbSearchResult,
  DdlResult,
  DocumentCatalog,
  DocumentDeleteParams,
  DocumentFindParams,
  DocumentFindResult,
  DocumentIndex,
  DocumentKeyParams,
  DocumentParams,
  DocumentQuery,
  DocumentRow,
  DocumentSaveParams,
  EditPreview,
  EditRequest,
  EditResult,
  ExecuteParams,
  FetchMoreParams,
  QueryResponse,
  QueryResult,
  TableDataParams,
  TableDataResult,
  ValueLookupParams,
} from '@lattice/protocol';

/** A live connection to a database of any kind. */
export interface DbService {
  readonly profile: ConnectionProfile;
  /** Opens and checks the connection. */
  connect(): Promise<void>;
  /** Product and version, for example `PostgreSQL 17.2`. */
  version(): Promise<string>;
  /** Must end within a few seconds, also when the server does not answer. */
  dispose(): Promise<void>;
}

/**
 * Runs the query consoles. Every console (`sessionId`) has a connection of its own, so its settings,
 * temporary tables and transactions stay inside it, and nothing is ever committed on its behalf.
 */
export interface ConsoleService extends DbService {
  /**
   * Runs the statements in order and stops at the first error. The error then carries `results`, what
   * ran before it. Nothing runs when an open transaction or session settings were lost with the
   * connection; the call fails once to say so.
   */
  execute(params: ExecuteParams): Promise<QueryResponse>;
  fetchMore(params: FetchMoreParams): Promise<QueryResult>;
  closeResult(resultId: string): Promise<void>;
  /** Stops the running statement and the ones after it. */
  cancel(sessionId: string): Promise<boolean>;
  commit(sessionId: string): Promise<void>;
  rollback(sessionId: string): Promise<void>;
  transactionOpen(sessionId: string): boolean;
  /** Ends a console; an open transaction is rolled back. */
  closeSession(sessionId: string): Promise<void>;
  closeSessions(): Promise<void>;
}

/** A relational database: catalog, table data and row edits besides the consoles. */
export interface SqlService extends ConsoleService {
  catalog(): Promise<DbCatalog>;
  /** Cells are the exact text of the value; a row that cannot be told apart has a null `rowId`. */
  tableData(params: TableDataParams): Promise<TableDataResult>;
  previewEdits(params: EditRequest): Promise<EditPreview>;
  /**
   * Applies all edits or none. An update is refused when a changed column no longer holds its
   * `original` text, and every edit must reach exactly one row.
   */
  submitEdits(params: EditRequest): Promise<EditResult>;
  ddl(schema: string, table: string): Promise<DdlResult>;
  /** Distinct values of a column, offered while editing a foreign key. */
  values(params: ValueLookupParams): Promise<string[]>;
  search(params: DbSearchParams): Promise<DbSearchResult>;
  activity?(params: DbActivityParams): Promise<DbActivityResult>;
  cancelSession?(pid: number, terminate: boolean): Promise<{ ok: boolean; message: string }>;
}

/** A document database: collections, queries and edits of whole documents. */
export interface DocumentService extends DbService {
  documents(): Promise<DocumentCatalog>;
  find(params: DocumentFindParams): Promise<DocumentFindResult>;
  /** Whether running the query would write, as a MongoDB pipeline with `$out` does. */
  writes(query: DocumentQuery): boolean;
  read(params: DocumentKeyParams): Promise<DocumentRow>;
  count(params: DocumentParams & { query: DocumentQuery }): Promise<number>;
  /** Saves a whole document, unless it differs from `original` by now. Returns its stored form. */
  save(params: DocumentSaveParams): Promise<DocumentRow>;
  delete(params: DocumentDeleteParams): Promise<void>;
  indexes(params: DocumentParams): Promise<DocumentIndex[]>;
}

/** A script that stopped half way; the results before the failure are real and belong on screen. */
export class ScriptError extends Error {
  readonly detail?: string;
  readonly hint?: string;

  constructor(
    cause: unknown,
    readonly results: QueryResult[],
    total: number,
  ) {
    const { message, detail, hint } = cause as { message?: string; detail?: string; hint?: string };
    super(`Statement ${results.length + 1} of ${total} failed: ${message ?? String(cause)}`, { cause });
    this.detail = detail;
    this.hint = hint;
  }
}

/** Waits for the work, but not longer than the given time; failures count as done. */
export async function withinTime(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)));
  await Promise.race([work.catch(() => undefined), timeout]);
  clearTimeout(timer);
}

export const MESSAGES = {
  lostTransaction:
    'The connection was lost and the open transaction was rolled back. Nothing was run; run it again to continue.',
  lostSettings:
    'The connection was lost, and with it the session settings and temporary tables. Nothing was run; run it again to continue.',
  busy: 'A query is already running in this console.',
  stillRunning: 'A query is still running in this console.',
  cancelled: 'The run was cancelled.',
  noStatement: 'There is no statement to execute.',
  noTransaction: 'No transaction is open in this console.',
  resultClosed: 'This result set is no longer open. Run the query again.',
  readOnly: 'This connection is read-only.',
  readOnlyTransaction: 'This connection is read-only, so transactions cannot be started or ended here.',
  rowChanged:
    'A row was changed or deleted after it was loaded. Nothing was saved; reload the table to see its current values.',
  severalRows: 'The primary key matches more than one row. Nothing was saved.',
  notInserted: 'The database did not insert a row, perhaps because of a trigger. Nothing was saved.',
  documentChanged:
    'The document was changed or deleted after it was loaded. Nothing was saved; reload it to see its current state.',
} as const;
