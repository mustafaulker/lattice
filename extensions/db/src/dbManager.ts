import type {
  CommitTransactionParams,
  ConnectionProfile,
  ConnectionState,
  DbActivityParams,
  DbActivityResult,
  DbCatalog,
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
import { redactPasswords } from '@lattice/protocol';
import { ConnectionStore } from './connectionStore';
import type { PgService } from './pgService';
import type { RedisService } from './redisService';

type Service = PgService | RedisService;

// The drivers load on the first connection, so opening an editor window stays cheap.
async function createPgService(profile: ConnectionProfile, password?: string): Promise<PgService> {
  const { PgService } = await import('./pgService');
  return new PgService(profile, password);
}

async function createRedisService(profile: ConnectionProfile, password?: string): Promise<RedisService> {
  const { RedisService } = await import('./redisService');
  return new RedisService(profile, password);
}

function isPg(service: Service): service is PgService {
  return service.profile.kind === 'postgres';
}

async function serverVersion(service: Service): Promise<string> {
  if (isPg(service)) {
    const version = await service.pool.query('select version() as version');
    return String(version.rows[0]?.version ?? '');
  }
  const version = await service.version().catch(() => undefined);
  return version ? `Redis ${version}` : 'Redis';
}

/** A database error with the detail and hint the server sent along. */
function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const { detail, hint } = error as Error & { detail?: string; hint?: string };
  return [error.message, detail, hint && `Hint: ${hint}`].filter(Boolean).join('\n');
}

export class DbManager {
  private readonly services = new Map<string, Service>();
  private readonly connecting = new Map<string, Promise<Service>>();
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

  private async open(id: string): Promise<Service> {
    const profile = this.store.get(id);
    if (!profile) throw new Error('Connection profile not found.');
    if (profile.kind === 'postgres' && !profile.user) throw new Error('A PostgreSQL user is required.');
    const password = await this.store.password(id);
    // The window setting is authoritative for every profile.
    const target = this.connectTarget(profile);
    const service =
      profile.kind === 'postgres'
        ? await createPgService(target, password)
        : await createRedisService(target, password);
    try {
      await service.connect();
      this.versions.set(id, await serverVersion(service));
    } catch (error) {
      await service.dispose();
      throw error;
    }
    this.services.set(id, service);
    await this.store.setLastConnectionId(id);
    return service;
  }

  async disconnect(id: string): Promise<void> {
    const service = this.services.get(id);
    if (!service) return;
    this.services.delete(id);
    this.versions.delete(id);
    await service.dispose();
  }

  state(service: Service): ConnectionState {
    return {
      id: service.profile.id,
      connected: true,
      serverVersion: this.versions.get(service.profile.id),
      currentDatabase: isPg(service) ? service.profile.database : `db${service.defaultDatabase}`,
    };
  }

  connectionState(id: string): ConnectionState {
    const service = this.services.get(id);
    return service ? this.state(service) : { id, connected: false };
  }

  private connectTarget(profile: ConnectionProfile): ConnectionProfile {
    return { ...profile, connectTimeoutMs: this.connectTimeoutMs };
  }

  private activeService(id: string): Service {
    const service = this.services.get(id);
    if (!service) throw new Error('Connect to this data source first.');
    return service;
  }

  private redis(id: string): RedisService {
    const service = this.activeService(id);
    if (isPg(service)) throw new Error('This is not a Redis connection.');
    return service;
  }

  pg(id: string): PgService {
    const service = this.activeService(id);
    if (!isPg(service)) throw new Error('This is not a PostgreSQL connection.');
    return service;
  }

  async catalog(id: string): Promise<DbCatalog> {
    return this.pg(id).catalog();
  }

  async execute(params: ExecuteParams): Promise<QueryResponse> {
    const started = Date.now();
    try {
      const result = await this.pg(params.connectionId).execute(params);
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
      const service = this.services.get(params.connectionId);
      return {
        results: (error as { results?: QueryResult[] }).results ?? [],
        durationMs,
        error: message,
        transactionOpen: !!service && isPg(service) && service.transactionOpen(params.sessionId),
      };
    }
  }

  async fetchMore(params: FetchMoreParams): Promise<QueryResult> {
    return this.pg(params.connectionId).fetchMore(params);
  }

  async closeResult(params: { connectionId: string; resultId: string }): Promise<void> {
    await this.pg(params.connectionId).closeResult(params.resultId);
  }

  async closeSession(params: { connectionId: string; sessionId: string }): Promise<void> {
    const service = this.services.get(params.connectionId);
    if (service && isPg(service)) await service.closeSession(params.sessionId);
  }

  /** Ends every console, for example when the tool window closes. */
  async closeSessions(): Promise<void> {
    await Promise.all([...this.services.values()].map((service) => isPg(service) && service.closeSessions()));
  }

  async cancel(params: { connectionId: string; sessionId: string }): Promise<boolean> {
    return this.pg(params.connectionId).cancel(params.sessionId);
  }

  async commit(params: CommitTransactionParams): Promise<void> {
    return this.pg(params.connectionId).commit(params.sessionId);
  }

  async rollback(params: CommitTransactionParams): Promise<void> {
    return this.pg(params.connectionId).rollback(params.sessionId);
  }

  async search(id: string, params: DbSearchParams): Promise<DbSearchResult> {
    return this.pg(id).search(params);
  }

  async activity(id: string, params: DbActivityParams): Promise<DbActivityResult> {
    return this.pg(id).activity(params);
  }

  async cancelSession(id: string, pid: number, terminate: boolean) {
    return this.pg(id).cancelSession(pid, terminate);
  }

  async tableData(params: TableDataParams): Promise<TableDataResult> {
    return this.pg(params.connectionId).tableData(params);
  }

  async submitEdits(params: EditRequest): Promise<EditResult> {
    return this.pg(params.connectionId).submitEdits(params);
  }

  async previewEdits(params: EditRequest) {
    return this.pg(params.connectionId).previewEdits(params);
  }

  async ddl(params: { connectionId: string; schema: string; table: string }): Promise<DdlResult> {
    return this.pg(params.connectionId).ddl(params.schema, params.table);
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
    const actualPassword = password ?? (await this.store.password(profile.id));
    const target = this.connectTarget(profile);
    if (profile.kind === 'postgres') {
      const service = await createPgService(target, actualPassword);
      try {
        await service.connect();
        const version = await service.pool.query('select version() as version');
        return {
          ok: true,
          message: 'Connection successful.',
          latencyMs: Date.now() - started,
          serverVersion: String(version.rows[0]?.version ?? ''),
        };
      } catch (error) {
        return {
          ok: false,
          message: error instanceof Error ? error.message : String(error),
          latencyMs: Date.now() - started,
        };
      } finally {
        await service.dispose();
      }
    }
    const service = await createRedisService(target, actualPassword);
    try {
      await service.connect();
      return { ok: true, message: 'Connection successful.', latencyMs: Date.now() - started };
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
        latencyMs: Date.now() - started,
      };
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
    const service = this.services.get(params.connectionId);
    if (!service || !isPg(service)) return [];
    return service.values(params);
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
