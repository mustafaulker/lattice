import { readFileSync } from 'node:fs';
import type {
  ConnectionProfile,
  DbActivityParams,
  DbActivityResult,
  DbCatalog,
  DbSearchParams,
  DbSearchResult,
  DdlResult,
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
  /**
   * Drops every connection at once, without waiting for the server. Only for an attempt cancelled
   * while it opens, when nothing has run on it yet; `dispose` still follows.
   */
  abort(): void;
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
  /** Also right after a failed commit. */
  transactionOpen(sessionId: string): boolean;
  /** Ends a console; an open transaction is rolled back. */
  closeSession(sessionId: string): Promise<void>;
  /** Ends every console and returns how many open transactions were rolled back. */
  closeSessions(): Promise<number>;
}

/** A relational database: catalog, table data and row edits besides the consoles. */
export interface SqlService extends ConsoleService {
  catalog(): Promise<DbCatalog>;
  /** Cells are the exact text of the value; a row that cannot be told apart has a null `rowId`. */
  tableData(params: TableDataParams): Promise<TableDataResult>;
  previewEdits(params: EditRequest): Promise<EditPreview>;
  /**
   * Applies all edits or none. An update or delete is refused when a column no longer holds its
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

/** The message for the user; a driver's own words only where they say what to do. */
export function messageOf(error: unknown): string {
  // `localhost` stands for two addresses: Node then reports one error for each, under an empty message.
  const cause: unknown = error instanceof AggregateError ? error.errors[0] : error;
  if (!(cause instanceof Error)) return String(cause);
  const { code, hostname, port } = cause as NodeJS.ErrnoException & { hostname?: string; port?: number };
  if (code === 'ECONNREFUSED') {
    return `The host refused the connection on port ${port}. Check the port, and that the server is running.`;
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return `The host “${hostname}” was not found. Check its name and your network.`;
  }
  if (UNREACHABLE.has(code ?? '') || /\bconnection timeout$/i.test(cause.message)) {
    return 'The server did not answer. Check the host, port and encryption, and your network or VPN.';
  }
  // The first is what pg says when it has no password to send, the second what Redis says.
  if (/client password must be a string$|^NOAUTH\b/.test(cause.message)) {
    return MESSAGES.noPassword;
  }
  return cause.message;
}

const UNREACHABLE = new Set(['ETIMEDOUT', 'EHOSTUNREACH', 'EHOSTDOWN', 'ENETUNREACH']);

/** The CA file of a profile, with an error the user can act on. */
export function readCertificate(path: string | undefined): Buffer | undefined {
  if (!path) return undefined;
  try {
    return readFileSync(path);
  } catch {
    throw new Error(`Could not read the CA certificate at ${path}.`);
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
  noPassword:
    'The server asks for a password, but this connection has none. Enter it in the connection settings.',
  lostTransaction:
    'The connection was lost and the open transaction was rolled back. Nothing was run; run it again to continue.',
  lostSettings:
    'The connection was lost, and with it the session settings and temporary tables. Nothing was run; run it again to continue.',
  endedTransaction: 'The open transaction was rolled back.',
  unknownOutcome: 'It may have been saved all the same. Check the data before you run it again.',
  endedSettings: 'The settings and temporary tables of this console are gone.',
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
} as const;
