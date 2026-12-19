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
  ValueLookupParams,
} from '@lattice/protocol';
import { DB_KINDS, redactPasswords } from '@lattice/protocol';
import { ConnectionStore } from './connectionStore';
import type { RedisService } from './redisService';
import type { ConsoleService, DbService, DocumentService, SqlService } from './services';

// A driver loads with the first connection that needs it, so opening an editor window stays cheap.
const DRIVERS: Record<DbKind, (profile: ConnectionProfile, password?: string) => Promise<DbService>> = {
  postgres: async (profile, password) => new (await import('./pgService')).PgService(profile, password),
  mysql: async (profile, password) => new (await import('./mysqlService')).MysqlService(profile, password),
  sqlite: async (profile) => new (await import('./sqliteService')).SqliteService(profile),
  redis: async (profile, password) => new (await import('./redisService')).RedisService(profile, password),
  mongodb: async (profile, password) => new (await import('./mongoService')).MongoService(profile, password),
  couchbase: async (profile, password) =>
    new (await import('./couchbaseService')).CouchbaseService(profile, password),
};

/** A database error with the detail and hint the server sent along. */
function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const { detail, hint } = error as Error & { detail?: string; hint?: string };
  return [error.message, detail, hint && `Hint: ${hint}`].filter(Boolean).join('\n');
}

export class DbManager {
  private readonly services = new Map<string, DbService>();
  private readonly connecting = new Map<string, Promise<DbService>>();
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

  async connect(id: string): Promise<ConnectionState> {
    const existing = this.services.get(id);
    if (existing) return this.state(existing);
    // A second click while the first is still connecting must not open a second pool.
    const pending = this.connecting.get(id) ?? this.open(id).finally(() => this.connecting.delete(id));
    this.connecting.set(id, pending);
    return this.state(await pending);
  }

  private async open(id: string): Promise<DbService> {
    const profile = this.store.get(id);
    if (!profile) throw new Error('Connection profile not found.');
    const service = await this.createService(profile, await this.store.password(id));
    try {
      await service.connect();
      this.versions.set(id, await service.version());
    } catch (error) {
      await service.dispose();
      throw error;
    }
    this.services.set(id, service);
    await this.store.setLastConnectionId(id);
    return service;
  }

  private createService(profile: ConnectionProfile, password?: string): Promise<DbService> {
    // The window setting is authoritative for every profile.
    return DRIVERS[profile.kind]({ ...profile, connectTimeoutMs: this.connectTimeoutMs }, password);
  }

  async disconnect(id: string): Promise<void> {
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

  documents(id: string): DocumentService {
    const service = this.activeService(id);
    if (DB_KINDS[service.profile.kind].family !== 'documents') {
      throw new Error('This connection has no documents.');
    }
    return service as DocumentService;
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
      const service = this.consoles().find(({ profile }) => profile.id === params.connectionId);
      return {
        results: (error as { results?: QueryResult[] }).results ?? [],
        durationMs,
        error: message,
        transactionOpen: !!service?.transactionOpen(params.sessionId),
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

  /** Ends every console, for example when the tool window closes. */
  async closeSessions(): Promise<void> {
    await Promise.all(this.consoles().map((service) => service.closeSessions()));
  }

  async cancel(params: { connectionId: string; sessionId: string }): Promise<boolean> {
    return this.console(params.connectionId).cancel(params.sessionId);
  }

  async commit(params: CommitTransactionParams): Promise<void> {
    return this.console(params.connectionId).commit(params.sessionId);
  }

  async rollback(params: CommitTransactionParams): Promise<void> {
    return this.console(params.connectionId).rollback(params.sessionId);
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
    try {
      await service.connect();
      const serverVersion = await service.version();
      return { ok: true, message: 'Connection works.', latencyMs: Date.now() - started, serverVersion };
    } catch (error) {
      return { ok: false, message: describeError(error), latencyMs: Date.now() - started };
    } finally {
      await service.dispose();
    }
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
