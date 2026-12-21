import { fork, type ChildProcess } from 'node:child_process';
import type { BigIntStats } from 'node:fs';
import { stat } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { dirname } from 'node:path';
import type {
  ConnectionProfile,
  DbCatalog,
  DbSearchHit,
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
import { returnsRows, splitSqlStatements, stripLeadingComments } from '@lattice/protocol';
import { MESSAGES, ScriptError, withinTime, type SqlService } from './services';
import type { Handlers, Reply, Request } from './sqliteWorker';

const CLOSE_TIMEOUT_MS = 2_000;
const READ_TIMEOUT_MS = 30_000;
const VALUES_TIMEOUT_MS = 10_000;
const SEARCH_BUDGET_MS = 6_000;
const MAX_HITS = 80;
/** A query that is still being read stops other programs from saving. */
const OPEN_RESULT_IDLE_MS = 60_000;

const TRANSACTION_CONTROL = /^(?:begin|commit|end|rollback|savepoint|release)\b/i;
/** Statements that SQLite refuses or ignores inside a transaction, besides those that start or end one. */
const OUTSIDE_TRANSACTION =
  /^(?:begin|commit|end|rollback|attach|detach|vacuum|pragma\s+(?:\w+\s*\.\s*)?(?:foreign_keys|journal_mode|synchronous))\b/i;
const COMMITS = /^(?:commit|end|release)\b/i;
/** Statements that leave something behind in the console. */
const SESSION_STATE = /^(?:attach|create\s+temp|pragma\b[^;]*=)/i;

class TimeoutError extends Error {}

const running = new Set<SqliteProcess>();
// A process that is busy would not notice that the editor has gone, and keep its locks.
process.once('exit', () => running.forEach((item) => item.isBusy && item.kill()));

/**
 * One connection in a process of its own. node:sqlite is synchronous and cannot be interrupted, not
 * even by ending a worker thread: that waits for the running statement, which keeps its locks. Ending
 * a process always works, and the journal then rolls back what was not committed.
 */
class SqliteProcess {
  alive = true;
  inTransaction = false;
  readonly ended: Promise<void>;
  private readonly child: ChildProcess;
  private readonly pending = new Map<number, (reply: Pick<Reply, 'value' | 'error'>) => void>();
  private lastId = 0;

  private constructor(
    private readonly file: string,
    private readonly identity: string,
  ) {
    this.child = fork(require.resolve('./sqliteWorker'), {
      // Relative paths in `attach` start at the database.
      cwd: dirname(file),
      // The editor's own program runs as plain Node.js with this variable.
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      execArgv: [],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      windowsHide: true,
    } as Parameters<typeof fork>[2]);
    this.child.on('message', (reply: Reply) => {
      this.inTransaction = reply.inTransaction;
      this.settle(reply.id, reply);
    });
    running.add(this);
    this.ended = new Promise((resolve) => {
      const onEnd = () => {
        this.alive = false;
        running.delete(this);
        for (const id of this.pending.keys()) this.settle(id, { error: 'SQLite stopped unexpectedly.' });
        resolve();
      };
      // An answer sent just before the end is still on its way until the channel closes.
      this.child.once('exit', () => (this.child.connected ? this.child.once('disconnect', onEnd) : onEnd()));
      this.child.on('error', onEnd);
    });
  }

  static async open({ file = '', readOnly = false, connectTimeoutMs }: ConnectionProfile) {
    if (!isBuiltin('node:sqlite')) throw new Error('SQLite needs a newer version of this editor.');
    const info = await stat(file, { bigint: true }).catch(() => undefined);
    if (!info) throw new Error(`There is no file ${file}.`);
    if (!info.isFile()) throw new Error(`${file} is not a file.`);
    const opened = new SqliteProcess(file, identityOf(info));
    try {
      await opened.request('open', { file, readOnly }, connectTimeoutMs ?? 10_000);
      return opened;
    } catch (error) {
      opened.kill();
      throw error;
    }
  }

  /** Runs one operation; after `limitMs` the process is ended. */
  async request<K extends keyof Handlers>(
    op: K,
    params: Parameters<Handlers[K]>[0],
    limitMs?: number,
  ): Promise<ReturnType<Handlers[K]>> {
    if (!this.alive) throw new Error('SQLite stopped unexpectedly.');
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reply = await new Promise<Pick<Reply, 'value' | 'error'>>((resolve, reject) => {
      const id = ++this.lastId;
      this.pending.set(id, resolve);
      if (limitMs !== undefined) {
        timer = setTimeout(() => {
          this.kill();
          reject(
            new TimeoutError(`SQLite needed more than ${Math.round(limitMs / 1000)} s and was stopped.`),
          );
        }, limitMs);
      }
      // A failure to send is followed by the end of the process.
      this.child.send({ id, op, params } satisfies Request, () => undefined);
    }).finally(() => clearTimeout(timer));
    if (reply.error !== undefined) throw new Error(reply.error);
    return reply.value as ReturnType<Handlers[K]>;
  }

  /** Whether the path still leads to the opened file. What is written to a replaced one is lost. */
  async isCurrent(): Promise<boolean> {
    if (!this.alive) return false;
    const info = await stat(this.file, { bigint: true }).catch(() => undefined);
    return this.alive && !!info && identityOf(info) === this.identity;
  }

  get isBusy(): boolean {
    return this.pending.size > 0;
  }

  kill(): void {
    this.alive = false;
    this.child.kill('SIGKILL');
  }

  /** Lets SQLite finish the running statement and close the file. */
  async close(): Promise<void> {
    if (!this.alive) return;
    // The answer to one more request comes after those still on their way.
    const ending = this.request('version', undefined).then(() => {
      this.child.disconnect();
      return this.ended;
    });
    await withinTime(ending, CLOSE_TIMEOUT_MS);
    if (this.alive) this.kill();
  }

  private settle(id: number, reply: Pick<Reply, 'value' | 'error'>): void {
    this.pending.get(id)?.(reply);
    this.pending.delete(id);
  }
}

/** Tells a file from another one that took its place. */
function identityOf({ dev, ino }: BigIntStats): string {
  return `${dev}:${ino}`;
}

/** A console. Its connection is its own, so settings, temporary tables and transactions stay inside it. */
interface Session {
  process?: SqliteProcess;
  busy: boolean;
  /** A statement runs that may be stopped at any time. A commit may not: nobody would know how it ended. */
  stoppable?: boolean;
  closed?: boolean;
  cancelled?: boolean;
  /** Has settings, temporary tables or attached databases that end with the process. */
  settings?: boolean;
}

interface OpenResult {
  session: Session;
  locks: boolean;
  idle?: ReturnType<typeof setTimeout>;
}

export class SqliteService implements SqlService {
  private readonly sessions = new Map<string, Session>();
  private readonly openResults = new Map<string, OpenResult>();
  /** Serves the catalog, table data and edits, one at a time. */
  private shared?: SqliteProcess;
  private queue: Promise<unknown> = Promise.resolve();
  private disposed = false;

  constructor(readonly profile: ConnectionProfile) {}

  async connect(): Promise<void> {
    await this.ask('version', undefined);
  }

  version(): Promise<string> {
    return this.ask('version', undefined);
  }

  catalog(): Promise<DbCatalog> {
    return this.ask('catalog', undefined, READ_TIMEOUT_MS);
  }

  tableData(params: TableDataParams): Promise<TableDataResult> {
    return this.ask('tableData', params, READ_TIMEOUT_MS);
  }

  previewEdits(params: EditRequest): Promise<EditPreview> {
    return this.ask('previewEdits', params, READ_TIMEOUT_MS);
  }

  async submitEdits(params: EditRequest): Promise<EditResult> {
    if (this.profile.readOnly) throw new Error(MESSAGES.readOnly);
    await this.releaseLocks();
    // Without a time limit, because it would leave open whether the edits were saved.
    return this.ask('submitEdits', params);
  }

  ddl(schema: string, table: string): Promise<DdlResult> {
    return this.ask('ddl', { schema, table }, READ_TIMEOUT_MS);
  }

  values(params: ValueLookupParams): Promise<string[]> {
    return this.ask('values', params, VALUES_TIMEOUT_MS);
  }

  /** Substring search, table by table, so that other requests get their turn in between. */
  async search(params: DbSearchParams): Promise<DbSearchResult> {
    const started = Date.now();
    const needle = params.query.trim();
    const limit = Math.max(1, Math.min(params.limitPerTable ?? 3, 20));
    const maxTables = Math.max(1, Math.min(params.maxTables ?? 120, 500));
    if (needle.length < 2) {
      return { hits: [], tablesScanned: 0, tablesTotal: 0, truncated: false, durationMs: 0 };
    }
    const tables = await this.ask('searchTables', params, READ_TIMEOUT_MS);
    const hits: DbSearchHit[] = [];
    let scanned = 0;
    let truncated = tables.length > maxTables;
    for (const table of tables.slice(0, maxTables)) {
      const remaining = SEARCH_BUDGET_MS - (Date.now() - started);
      if (remaining <= 0 || hits.length >= MAX_HITS) {
        truncated = true;
        break;
      }
      try {
        hits.push(...(await this.ask('searchTable', { ...table, needle, limit }, remaining)));
        scanned++;
      } catch (error) {
        // A table that cannot be read, such as a virtual table without its module, is skipped.
        if (error instanceof TimeoutError) truncated = true;
      }
    }
    return {
      hits,
      tablesScanned: scanned,
      tablesTotal: tables.length,
      truncated,
      durationMs: Date.now() - started,
    };
  }

  async execute(params: ExecuteParams): Promise<QueryResponse> {
    const statements = splitSqlStatements(params.sql, 'sqlite').map((statement) => statement.text);
    if (statements.length === 0) throw new Error(MESSAGES.noStatement);
    const heads = statements.map((text) => stripLeadingComments(text, 'sqlite'));
    if (this.profile.readOnly) {
      if (heads.some((text) => TRANSACTION_CONTROL.test(text))) throw new Error(MESSAGES.readOnlyTransaction);
      // SQLite opens the file read-only, also for `attach`; only `vacuum into` still writes a new one.
      if (heads.some((text) => /^vacuum\b/i.test(text))) throw new Error(MESSAGES.readOnly);
    }
    const session = this.session(params.sessionId);
    if (session.busy) throw new Error(MESSAGES.busy);

    session.busy = true;
    session.cancelled = false;
    const started = Date.now();
    const results: QueryResult[] = [];
    let process: SqliteProcess | undefined;
    try {
      session.stoppable = true;
      await this.closeResults((open) => open.session === session);
      process = await this.sessionProcess(session);
      session.stoppable = false;
      for (const [index, sql] of statements.entries()) {
        const head = heads[index]!;
        if (!returnsRows(sql, 'sqlite')) await this.releaseLocks();
        if (session.closed || session.cancelled) throw new Error(MESSAGES.cancelled);
        session.stoppable = !COMMITS.test(head);
        const resultId = index === statements.length - 1 ? `r_${crypto.randomUUID()}` : undefined;
        const { result, locks } = await process.request('run', {
          sql,
          maxRows: params.maxRows ?? 500,
          begin: params.mode === 'manual' && !this.profile.readOnly && !OUTSIDE_TRANSACTION.test(head),
          resultId,
        });
        session.stoppable = false;
        if (result.resultId) this.keepResult(result.resultId, { session, locks });
        if (SESSION_STATE.test(head)) session.settings = true;
        results.push(result);
      }
      // A cancel may arrive just after the last statement, and still take the transaction along.
      if (!process.alive && process.inTransaction) throw new Error(MESSAGES.cancelled);
      return { results, durationMs: Date.now() - started, transactionOpen: process.inTransaction };
    } catch (error) {
      let cause = error;
      if (process && !process.alive) {
        cause = new Error(this.endMessage(session));
        this.forgetProcess(session);
      }
      if (statements.length === 1) throw cause;
      throw new ScriptError(cause, results, statements.length);
    } finally {
      session.stoppable = false;
      session.busy = false;
    }
  }

  /** Says what a process took along that ended during a run. */
  private endMessage(session: Session): string {
    const reason = session.cancelled ? MESSAGES.cancelled : 'SQLite stopped unexpectedly.';
    if (session.process?.inTransaction) return `${reason} ${MESSAGES.endedTransaction}`;
    return session.settings ? `${reason} ${MESSAGES.endedSettings}` : reason;
  }

  /** The process of a console, started on its first run and after a cancel. */
  private async sessionProcess(session: Session): Promise<SqliteProcess> {
    const { process } = session;
    if (process && (await process.isCurrent())) return process;
    if (process) {
      const lost = process.inTransaction
        ? MESSAGES.lostTransaction
        : session.settings && MESSAGES.lostSettings;
      this.forgetProcess(session);
      await process.close();
      // Running on would work on other data than the user expects, so stop once and say so.
      if (lost) throw new Error(lost);
    }
    const opened = await SqliteProcess.open(this.profile);
    if (session.closed) {
      await opened.close();
      throw new Error(MESSAGES.cancelled);
    }
    return (session.process = opened);
  }

  private forgetProcess(session: Session): void {
    session.process = undefined;
    session.settings = false;
    for (const [resultId, open] of this.openResults) {
      if (open.session !== session) continue;
      clearTimeout(open.idle);
      this.openResults.delete(resultId);
    }
  }

  async fetchMore(params: FetchMoreParams): Promise<QueryResult> {
    const { resultId } = params;
    const open = this.openResults.get(resultId);
    if (!open?.session.process) throw new Error(MESSAGES.resultClosed);
    const { session } = open;
    clearTimeout(open.idle);
    try {
      const reply = await open.session.process.request('fetch', { resultId, rows: params.rows ?? 500 });
      if (!reply.result.resultId) this.openResults.delete(resultId);
      // It may have been closed in the meantime.
      else if (this.openResults.has(resultId)) this.keepResult(resultId, { session, locks: reply.locks });
      return reply.result;
    } catch (error) {
      await this.closeResult(resultId);
      throw error;
    }
  }

  private keepResult(resultId: string, open: OpenResult): void {
    this.openResults.set(resultId, open);
    // Inside a transaction the user decides how long the locks stay.
    if (!open.locks || open.session.process?.inTransaction) return;
    open.idle = setTimeout(() => void this.closeResult(resultId), OPEN_RESULT_IDLE_MS);
    open.idle.unref();
  }

  async closeResult(resultId: string): Promise<void> {
    const open = this.openResults.get(resultId);
    if (!open) return;
    this.openResults.delete(resultId);
    clearTimeout(open.idle);
    await open.session.process?.request('close', resultId).catch(() => undefined);
  }

  private async closeResults(which: (open: OpenResult) => boolean): Promise<void> {
    const ids = [...this.openResults].filter(([, open]) => which(open)).map(([id]) => id);
    await Promise.all(ids.map((id) => this.closeResult(id)));
  }

  /** Ends half-read queries of this window, which would keep the next write waiting. */
  private releaseLocks(): Promise<void> {
    return this.closeResults(({ locks, session }) => locks && !session.process?.inTransaction);
  }

  async cancel(sessionId: string): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (!session?.busy) return false;
    session.cancelled = true;
    if (session.stoppable) await this.stop(session);
    return true;
  }

  private async stop({ process }: Session): Promise<void> {
    if (!process) return;
    process.kill();
    await process.ended;
    // Rolls the file back now; until then a copy of it alone would be damaged.
    if (!this.profile.readOnly) void this.ask('recover', undefined, READ_TIMEOUT_MS).catch(() => undefined);
  }

  commit(sessionId: string): Promise<void> {
    return this.endTransaction(sessionId, 'commit');
  }

  rollback(sessionId: string): Promise<void> {
    return this.endTransaction(sessionId, 'rollback');
  }

  private async endTransaction(sessionId: string, command: 'commit' | 'rollback'): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session?.busy) throw new Error(MESSAGES.stillRunning);
    const process = session?.process;
    if (!session || !process?.inTransaction) throw new Error(MESSAGES.noTransaction);
    session.busy = true;
    try {
      await this.closeResults((open) => open.session === session);
      if (command === 'commit') await this.releaseLocks();
      if (!(await process.isCurrent())) {
        this.forgetProcess(session);
        await process.close();
        throw new Error('The connection was lost, so SQLite rolled the transaction back.');
      }
      await process.request('end', command);
    } finally {
      session.busy = false;
    }
  }

  transactionOpen(sessionId: string): boolean {
    const process = this.sessions.get(sessionId)?.process;
    return !!process?.alive && process.inTransaction;
  }

  async closeSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.sessions.delete(sessionId);
    session.closed = true;
    if (session.stoppable) await this.stop(session);
    else await session.process?.close();
    this.forgetProcess(session);
  }

  async closeSessions(): Promise<number> {
    const ids = [...this.sessions.keys()];
    const open = ids.filter((id) => this.transactionOpen(id)).length;
    await Promise.all(ids.map((id) => this.closeSession(id)));
    return open;
  }

  abort(): void {
    this.disposed = true;
    this.shared?.kill();
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await Promise.all([this.closeSessions(), this.shared?.close()]);
  }

  private session(id: string): Session {
    let session = this.sessions.get(id);
    if (!session) this.sessions.set(id, (session = { busy: false }));
    return session;
  }

  /** Sends a request to the shared process, after the ones before it. */
  private ask<K extends keyof Handlers>(
    op: K,
    params: Parameters<Handlers[K]>[0],
    limitMs?: number,
  ): Promise<ReturnType<Handlers[K]>> {
    const answer = this.queue.then(async () => {
      if (!(await this.shared?.isCurrent())) {
        await this.shared?.close();
        if (this.disposed) throw new Error('The connection is closed.');
        const opened = await SqliteProcess.open(this.profile);
        if (this.disposed) {
          await opened.close();
          throw new Error('The connection is closed.');
        }
        this.shared = opened;
      }
      return this.shared!.request(op, params, limitMs);
    });
    this.queue = answer.catch(() => undefined);
    return answer;
  }
}
