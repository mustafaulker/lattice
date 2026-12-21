import type {
  CommitTransactionParams,
  ConnectionProfile,
  ConnectionState,
  DbActivityParams,
  DbActivityResult,
  DbCatalog,
  DbKind,
  DbSearchParams,
  DbSearchResult,
  DdlResult,
  EditRequest,
  EditResult,
  ExecuteParams,
  FetchMoreParams,
  QueryHistoryEntry,
  QueryResponse,
  QueryResult,
  RedisCommandParams,
  RedisCommandResult,
  RedisDatabaseInfo,
  RedisEditParams,
  RedisKeyParams,
  RedisRenameParams,
  RedisSaveParams,
  RedisScanParams,
  RedisScanResult,
  RedisSearchAllParams,
  RedisSearchAllResult,
  RedisTtlParams,
  RedisValue,
  TableDataParams,
  TableDataResult,
  TestConnectionResult,
  TransactionResult,
  ValueLookupParams,
} from '@lattice/protocol';
import { connectionTarget, DB_KINDS, redactPasswords } from '@lattice/protocol';
import { ConnectionStore } from './connectionStore';
import type { RedisService } from './redisService';
import type { ConsoleService, DbService, SqlService } from './services';

// A driver loads with the first connection that needs it, so opening an editor window stays cheap.
const DRIVERS: Record<DbKind, (profile: ConnectionProfile, password?: string) => Promise<DbService>> = {
  postgres: async (profile, password) => new (await import('./pgService')).PgService(profile, password),
  sqlite: async (profile) => new (await import('./sqliteService')).SqliteService(profile),
  redis: async (profile, password) => new (await import('./redisService')).RedisService(profile, password),
};

const CANCELLED = 'The connection was changed, closed or cancelled while it was opening.';

/** A database error with the detail and hint the server sent along. */
function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const { detail, hint } = error as Error & { detail?: string; hint?: string };
  return [error.message, detail, hint && `Hint: ${hint}`].filter(Boolean).join('\n');
}

export class DbManager {
  private readonly services = new Map<string, DbService>();
  private readonly connecting = new Map<string, Promise<DbService>>();
  /** The service of each attempt still opening, so a cancel can end it at once. */
  private readonly starting = new Map<string, DbService>();
  /** The service of each test still running, by profile; a new test or a cancel ends it. */
  private readonly tests = new Map<string, DbService>();
  private readonly versions = new Map<string, string>();
  private connectTimeoutMs = 10_000;

  setHistoryLimit(limit: number): void {
    this.historyLimit = limit;
  }

  setConnectTimeout(ms: number): void {
    this.connectTimeoutMs = ms;
  }

  constructor(
    private readonly store: ConnectionStore,
    private historyLimit: number,
  ) {}

  /**
   * `reconnect` closes the live connection first. The attempt is registered before that ends, so a
   * `disconnect` in the meantime cancels it too.
   */
  async connect(id: string, reconnect = false): Promise<ConnectionState> {
    const closing = reconnect ? this.disconnect(id) : undefined;
    const existing = this.services.get(id);
    if (existing) return this.state(existing);
    // A second click while the first is still connecting must not open a second pool.
    const running = this.connecting.get(id);
    if (running) return this.state(await running);
    const isWanted = () => this.connecting.get(id) === pending;
    const pending = (async () => {
      await closing;
      return this.open(id, isWanted);
    })();
    this.connecting.set(id, pending);
    try {
      return this.state(await pending);
    } finally {
      if (this.connecting.get(id) === pending) this.connecting.delete(id);
    }
  }

  /** `isWanted` turns false when the connection is changed, closed or cancelled in the meantime. */
  private async open(id: string, isWanted: () => boolean): Promise<DbService> {
    const profile = this.store.get(id);
    if (!profile) throw new Error('Connection profile not found.');
    const service = await this.createService(profile, await this.store.password(id));
    this.starting.set(id, service);
    let version: string;
    try {
      if (!isWanted()) throw new Error(CANCELLED);
      await service.connect();
      version = await service.version();
      if (!isWanted()) throw new Error(CANCELLED);
    } catch (error) {
      await service.dispose();
      throw isWanted() ? error : new Error(CANCELLED);
    } finally {
      if (this.starting.get(id) === service) this.starting.delete(id);
    }
    this.versions.set(id, version);
    this.services.set(id, service);
    await this.store.setLastConnectionId(id);
    return service;
  }

  private createService(profile: ConnectionProfile, password?: string): Promise<DbService> {
    // The window setting is authoritative for every profile.
    return DRIVERS[profile.kind]({ ...profile, connectTimeoutMs: this.connectTimeoutMs }, password);
  }

  async disconnect(id: string): Promise<void> {
    this.connecting.delete(id);
    // Nothing has run on an attempt still opening, so it ends now instead of at its timeout.
    this.starting.get(id)?.abort();
    this.starting.delete(id);
    const service = this.services.get(id);
    if (!service) return;
    this.services.delete(id);
    this.versions.delete(id);
    await service.dispose();
  }

  state({ profile }: DbService): ConnectionState {
    return { id: profile.id, connected: true, serverVersion: this.versions.get(profile.id) };
  }

  connectionState(id: string): ConnectionState {
    const service = this.services.get(id);
    return service ? this.state(service) : { id, connected: false };
  }

  target(id: string): string {
    return connectionTarget(this.activeService(id).profile);
  }

  private activeService(id: string): DbService {
    const service = this.services.get(id);
    if (!service) throw new Error('Connect to this data source first.');
    return service;
  }

  private redis(id: string): RedisService {
    const service = this.activeService(id);
    if (DB_KINDS[service.profile.kind].family !== 'keys') throw new Error('This connection has no keys.');
    return service as RedisService;
  }

  sql(id: string): SqlService {
    const service = this.activeService(id);
    if (DB_KINDS[service.profile.kind].family !== 'sql') throw new Error('This connection has no tables.');
    return service as SqlService;
  }

  private console(id: string): ConsoleService {
    const service = this.activeService(id);
    if (!DB_KINDS[service.profile.kind].dialect) throw new Error('This connection has no query console.');
    return service as ConsoleService;
  }

  /** The connected services that run consoles. */
  private consoles(): ConsoleService[] {
    return [...this.services.values()].filter(
      (service): service is ConsoleService => !!DB_KINDS[service.profile.kind].dialect,
    );
  }

  async catalog(id: string): Promise<DbCatalog> {
    return this.sql(id).catalog();
  }

  async execute(params: ExecuteParams): Promise<QueryResponse> {
    const started = Date.now();
    try {
      const result = await this.console(params.connectionId).execute(params);
      await this.recordHistory({
        id: crypto.randomUUID(),
        connectionId: params.connectionId,
        sql: redactPasswords(params.sql),
        startedAt: started,
        durationMs: result.durationMs,
        rowCount: result.results.reduce((sum, item) => sum + item.rowCount, 0),
      });
      return result;
    } catch (error) {
      const message = describeError(error);
      const durationMs = Date.now() - started;
      await this.recordHistory({
        id: crypto.randomUUID(),
        connectionId: params.connectionId,
        sql: redactPasswords(params.sql),
        startedAt: started,
        durationMs,
        rowCount: 0,
        error: message,
      });
      return {
        results: (error as { results?: QueryResult[] }).results ?? [],
        durationMs,
        error: message,
        transactionOpen: this.transactionOpen(params.connectionId, params.sessionId),
      };
    }
  }

  async fetchMore(params: FetchMoreParams): Promise<QueryResult> {
    return this.console(params.connectionId).fetchMore(params);
  }

  async closeResult(params: { connectionId: string; resultId: string }): Promise<void> {
    await this.console(params.connectionId).closeResult(params.resultId);
  }

  async closeSession(params: { connectionId: string; sessionId: string }): Promise<void> {
    const service = this.consoles().find(({ profile }) => profile.id === params.connectionId);
    await service?.closeSession(params.sessionId);
  }

  /** Ends every console, for example when the tool window closes. Returns how many transactions that ended. */
  async closeSessions(): Promise<number> {
    const counts = await Promise.all(this.consoles().map((service) => service.closeSessions()));
    return counts.reduce((sum, count) => sum + count, 0);
  }

  async cancel(params: { connectionId: string; sessionId: string }): Promise<boolean> {
    return this.console(params.connectionId).cancel(params.sessionId);
  }

  async endTransaction(
    { connectionId, sessionId }: CommitTransactionParams,
    command: 'commit' | 'rollback',
  ): Promise<TransactionResult> {
    let error: string | undefined;
    try {
      await this.console(connectionId)[command](sessionId);
    } catch (cause) {
      error = describeError(cause);
    }
    return { transactionOpen: this.transactionOpen(connectionId, sessionId), error };
  }

  private transactionOpen(connectionId: string, sessionId: string): boolean {
    const service = this.consoles().find(({ profile }) => profile.id === connectionId);
    return !!service?.transactionOpen(sessionId);
  }

  async search(id: string, params: DbSearchParams): Promise<DbSearchResult> {
    return this.sql(id).search(params);
  }

  async activity(id: string, params: DbActivityParams): Promise<DbActivityResult> {
    const service = this.sql(id);
    if (!service.activity) throw new Error('This database has no sessions to show.');
    return service.activity(params);
  }

  async cancelSession(id: string, pid: number, terminate: boolean) {
    const service = this.sql(id);
    if (!service.cancelSession) throw new Error('This database has no sessions to stop.');
    return service.cancelSession(pid, terminate);
  }

  async tableData(params: TableDataParams): Promise<TableDataResult> {
    return this.sql(params.connectionId).tableData(params);
  }

  async submitEdits(params: EditRequest): Promise<EditResult> {
    return this.sql(params.connectionId).submitEdits(params);
  }

  async previewEdits(params: EditRequest) {
    return this.sql(params.connectionId).previewEdits(params);
  }

  async ddl(params: { connectionId: string; schema: string; table: string }): Promise<DdlResult> {
    return this.sql(params.connectionId).ddl(params.schema, params.table);
  }

  async history(connectionId?: string): Promise<QueryHistoryEntry[]> {
    const entries = await this.store.getHistory<QueryHistoryEntry>();
    return connectionId ? entries.filter((entry) => entry.connectionId === connectionId) : entries;
  }

  async clearHistory(): Promise<void> {
    await this.store.setHistory([]);
  }

  async testConnection(profile: ConnectionProfile, password?: string): Promise<TestConnectionResult> {
    const started = Date.now();
    const service = await this.createService(profile, password ?? (await this.store.password(profile.id)));
    this.cancelTest(profile.id);
    this.tests.set(profile.id, service);
    try {
      await service.connect();
      const serverVersion = await service.version();
      return { ok: true, message: 'Connection works.', latencyMs: Date.now() - started, serverVersion };
    } catch (error) {
      return { ok: false, message: describeError(error), latencyMs: Date.now() - started };
    } finally {
      if (this.tests.get(profile.id) === service) this.tests.delete(profile.id);
      await service.dispose();
    }
  }

  /** Nothing runs on a test, so it ends at once. */
  cancelTest(id: string): void {
    this.tests.get(id)?.abort();
    this.tests.delete(id);
  }

  async redisScan(params: RedisScanParams): Promise<RedisScanResult> {
    return this.redis(params.connectionId).scan(params);
  }

  async redisSearchAll(params: RedisSearchAllParams): Promise<RedisSearchAllResult> {
    return this.redis(params.connectionId).searchAllKeys(params.match, params.limit);
  }

  async redisDatabases(id: string): Promise<RedisDatabaseInfo[]> {
    return this.redis(id).databases();
  }

  async redisValue(params: RedisKeyParams): Promise<RedisValue> {
    return this.redis(params.connectionId).value(params.db, params.key);
  }

  async redisCommand(params: RedisCommandParams): Promise<RedisCommandResult> {
    return this.redis(params.connectionId).command(params.argv, params.db);
  }

  async redisSetTtl(params: RedisTtlParams): Promise<void> {
    return this.redis(params.connectionId).setTtl(params.db, params.key, params.ttl);
  }

  async redisDelete(params: RedisKeyParams): Promise<void> {
    return this.redis(params.connectionId).delete(params.db, params.key);
  }

  async redisRename(params: RedisRenameParams): Promise<void> {
    return this.redis(params.connectionId).rename(params.db, params.key, params.newKey);
  }

  async redisSave(params: RedisSaveParams): Promise<void> {
    const { db, key, value, expected, ttl } = params;
    return this.redis(params.connectionId).saveString(db, key, value, expected, ttl);
  }

  async redisDuplicate(params: RedisKeyParams): Promise<string> {
    return this.redis(params.connectionId).duplicate(params.db, params.key);
  }

  async redisEdit(params: RedisEditParams): Promise<void> {
    return this.redis(params.connectionId).edit(params.db, params.edit);
  }

  async lookupValues(params: ValueLookupParams): Promise<string[]> {
    return this.sql(params.connectionId).values(params);
  }

  async disposeAll(): Promise<void> {
    for (const service of [...this.starting.values(), ...this.tests.values()]) service.abort();
    this.starting.clear();
    this.tests.clear();
    await Promise.all([...this.services.values()].map((service) => service.dispose().catch(() => undefined)));
    this.services.clear();
  }

  private historyWrite: Promise<void> = Promise.resolve();

  /** One write at a time: two consoles finishing together would drop an entry. */
  private recordHistory(entry: QueryHistoryEntry): Promise<void> {
    this.historyWrite = this.historyWrite
      .then(async () => {
        const entries = await this.store.getHistory<QueryHistoryEntry>();
        await this.store.setHistory([entry, ...entries].slice(0, this.historyLimit));
      })
      .catch(() => undefined);
    return this.historyWrite;
  }
}
