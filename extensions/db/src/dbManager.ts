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
  RedisDuplicateParams,
  RedisEditParams,
  RedisKeyParams,
  RedisRenameParams,
  RedisSaveParams,
  RedisScanParams,
  RedisScanResult,
  RedisSearchAllParams,
  RedisSearchAllResult,
  RedisSelectParams,
  RedisTtlParams,
  RedisValue,
  TableDataParams,
  TableDataResult,
  TestConnectionResult,
  ValueLookupParams,
} from '@lattice/protocol';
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

export class DbManager {
  private readonly services = new Map<string, Service>();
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
    const profile = this.store.get(id);
    if (!profile) throw new Error('Connection profile not found.');
    const password = await this.store.password(id);
    // The window setting is authoritative for every profile.
    const target = this.connectTarget(profile);
    if (profile.kind === 'postgres') {
      if (!profile.user) throw new Error('A PostgreSQL user is required.');
      const service = await createPgService(target, password);
      await service.connect();
      const version = await service.pool.query('select version() as version');
      this.versions.set(id, String(version.rows[0]?.version ?? ''));
      this.services.set(id, service);
    } else {
      const service = await createRedisService(target, password);
      await service.connect();
      const info = await service.command(['INFO', 'server']);
      const text = typeof info.value === 'string' ? info.value : '';
      const version = /redis_version:([^\r\n]+)/.exec(text)?.[1];
      this.versions.set(id, version ? `Redis ${version}` : 'Redis');
      this.services.set(id, service);
    }
    await this.store.setLastConnectionId(id);
    return this.state(this.services.get(id)!);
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
      currentDatabase: isPg(service) ? service.profile.database : `db${service.database}`,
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

  redis(id: string): RedisService {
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
        sql: params.sql,
        startedAt: started,
        durationMs: result.durationMs,
        rowCount: result.results.reduce((sum, item) => sum + item.rowCount, 0),
      });
      return result;
    } catch (error) {
      await this.recordHistory({
        id: crypto.randomUUID(),
        connectionId: params.connectionId,
        sql: params.sql,
        startedAt: started,
        durationMs: Date.now() - started,
        rowCount: 0,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  async fetchMore(params: FetchMoreParams): Promise<QueryResult> {
    return this.pg(params.connectionId).fetchMore(params);
  }

  async closeResult(params: { connectionId: string; resultId: string }): Promise<void> {
    this.pg(params.connectionId).closeResult(params.resultId);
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

  async redisSelect(params: RedisSelectParams): Promise<RedisDatabaseInfo[]> {
    return this.redis(params.connectionId).selectDatabase(params.db);
  }

  async redisDatabases(id: string): Promise<RedisDatabaseInfo[]> {
    return this.redis(id).databases();
  }

  async redisValue(params: { connectionId: string; key: string }): Promise<RedisValue> {
    return this.redis(params.connectionId).value(params.key);
  }

  async redisCommand(params: RedisCommandParams): Promise<RedisCommandResult> {
    return this.redis(params.connectionId).command(params.argv);
  }

  async redisSetTtl(params: RedisTtlParams): Promise<void> {
    return this.redis(params.connectionId).setTtl(params.key, params.ttl);
  }

  async redisDelete(params: RedisKeyParams): Promise<void> {
    return this.redis(params.connectionId).delete(params.key);
  }

  async redisRename(params: RedisRenameParams): Promise<void> {
    return this.redis(params.connectionId).rename(params.key, params.newKey);
  }

  async redisSave(params: RedisSaveParams): Promise<void> {
    return this.redis(params.connectionId).saveValue(params.key, params.data, params.ttl);
  }

  async redisDuplicate(params: RedisDuplicateParams): Promise<string> {
    return this.redis(params.connectionId).duplicate(params.key);
  }

  async lookupValues(params: ValueLookupParams): Promise<string[]> {
    const service = this.services.get(params.connectionId);
    if (!service || !isPg(service)) return [];
    return service.values(params);
  }

  async redisEdit(params: RedisEditParams): Promise<void> {
    return this.redis(params.connectionId).edit(params.edit);
  }

  async disposeAll(): Promise<void> {
    await Promise.all([...this.services.values()].map((service) => service.dispose().catch(() => undefined)));
    this.services.clear();
  }

  private async recordHistory(entry: QueryHistoryEntry): Promise<void> {
    const entries = await this.store.getHistory<QueryHistoryEntry>();
    const next = [entry, ...entries].slice(0, this.historyLimit);
    await this.store.setHistory(next);
  }
}
