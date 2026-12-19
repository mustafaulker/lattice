import { createClient, type RedisClientType } from '@redis/client';
import type {
  ConnectionProfile,
  RedisCommandResult,
  RedisDatabaseInfo,
  RedisKeyHit,
  RedisKeyInfo,
  RedisScanParams,
  RedisScanResult,
  RedisSearchAllResult,
  RedisEdit,
  RedisValue,
  RedisValueData,
} from '@lattice/protocol';

const MAX_STRING = 100_000;
const MAX_COLLECTION = 1000;

export class RedisService {
  private client: RedisClientType;
  private currentDb: number;
  private readonly writeFlags = new Map<string, boolean>();

  constructor(
    readonly profile: ConnectionProfile,
    private readonly password?: string,
  ) {
    this.currentDb = profile.redisDatabase ?? 0;
    this.client = this.createConnection(this.currentDb);
  }

  /** One client per logical database, so a scan never moves the window's connection. */
  private createConnection(database: number, ephemeral = false): RedisClientType {
    const client = createClient({
      socket: {
        host: this.profile.host,
        port: this.profile.port,
        connectTimeout: this.profile.connectTimeoutMs ?? 10_000,
        tls: (this.profile.ssl && this.profile.ssl !== 'disable' ? true : undefined) as never,
        // node-redis retries the first connect forever by default, which left
        // the window spinning on an unreachable server. A throwaway client gives
        // up immediately; the window's own client retries briefly, then errors.
        reconnectStrategy: ephemeral
          ? (false as const)
          : (retries: number) =>
              retries > 5 ? new Error('Redis connection failed') : Math.min(retries * 250, 1200),
      },
      username: this.profile.user || undefined,
      password: this.password || undefined,
      database,
    }) as RedisClientType;
    client.on('error', () => undefined);
    return client;
  }

  async connect(): Promise<void> {
    await this.client.connect();
    await this.client.ping();
  }

  get database(): number {
    return this.currentDb;
  }

  async selectDatabase(db: number): Promise<RedisDatabaseInfo[]> {
    const value = Math.max(0, Math.floor(db));
    await this.client.select(value);
    this.currentDb = value;
    this.databasesCache = undefined;
    return this.databases();
  }

  private databasesCache?: { at: number; value: RedisDatabaseInfo[] };

  async databases(): Promise<RedisDatabaseInfo[]> {
    if (this.databasesCache && Date.now() - this.databasesCache.at < 2_000) {
      return this.databasesCache.value.map((database) => ({ ...database }));
    }
    const value = await this.readDatabases();
    this.databasesCache = { at: Date.now(), value };
    return value.map((database) => ({ ...database }));
  }

  private async readDatabases(): Promise<RedisDatabaseInfo[]> {
    let configured = 16;
    try {
      const config = (await this.client.configGet('databases')) as Record<string, string> | string[];
      if (Array.isArray(config)) {
        const index = config.indexOf('databases');
        if (index >= 0) configured = Number(config[index + 1] ?? 16);
      } else if (config && typeof config === 'object') {
        configured = Number((config as Record<string, string>).databases ?? 16);
      }
    } catch {
      configured = 16;
    }

    const keysByDb = new Map<number, number>();
    try {
      const info = await this.client.info('keyspace');
      for (const line of info.split('\n')) {
        const match = /^db(\d+):keys=(\d+)/.exec(line.trim());
        if (match) keysByDb.set(Number(match[1]), Number(match[2]));
      }
    } catch {
      // INFO keyspace can be disabled; keep zero counts.
    }

    const count = Math.max(configured, ...[...keysByDb.keys()].map((index) => index + 1), this.currentDb + 1);
    return Array.from({ length: count }, (_, index) => ({
      index,
      keys: keysByDb.get(index) ?? 0,
      current: index === this.currentDb,
    }));
  }

  /**
   * SCAN every logical database that holds keys, with a fresh connection per
   * database: SELECT on the shared client would move the window's own view
   * while the search runs. Bounded by a hit count and a time budget, so a large
   * server cannot stall the panel.
   */
  async searchAllKeys(match: string, limit = 200): Promise<RedisSearchAllResult> {
    const started = Date.now();
    const pattern = match.trim() || '*';
    const maxHits = Math.max(1, Math.min(limit, 1000));
    const budgetMs = 5_000;
    const all = await this.databases();
    const populated = all.filter((database) => database.keys > 0);
    // `INFO keyspace` is denied on some servers and proxies; then every
    // configured database is walked instead of reporting "no key" without one
    // SCAN.
    const databaseList = populated.length > 0 ? populated : all;
    const hits: RedisKeyHit[] = [];
    let databasesScanned = 0;
    let truncated = false;

    // Databases are independent, so four scans run at once: a million-key
    // database no longer queues the small ones behind it.
    const scanDatabase = async (database: RedisDatabaseInfo): Promise<void> => {
      if (truncated || Date.now() - started > budgetMs) return;
      const client = this.createConnection(database.index, true);
      try {
        await client.connect();
        let cursor = '0';
        do {
          const page = await client.scan(cursor, { MATCH: pattern, COUNT: 1000 });
          cursor = String(page.cursor);
          for (const key of page.keys) {
            hits.push({ db: database.index, key, type: 'unknown', ttl: -1 });
            if (hits.length >= maxHits) {
              truncated = true;
              break;
            }
          }
          if (truncated || Date.now() - started > budgetMs) {
            truncated = true;
            break;
          }
        } while (cursor !== '0');
        await this.fillKeyDetails(
          client,
          hits.filter((hit) => hit.db === database.index),
        );
        databasesScanned += 1;
      } catch {
        // A database that refuses a second connection is skipped; the caller
        // still learns how many were scanned.
      } finally {
        if (client.isOpen) await client.quit().catch(() => client.destroy());
        else client.destroy();
      }
    };

    const queue = [...databaseList];
    const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        await scanDatabase(next);
      }
    });
    await Promise.all(workers);

    return { hits, databasesScanned, truncated, durationMs: Date.now() - started };
  }

  /** One round trip for TYPE+TTL of a database's hits. */
  private async fillKeyDetails(client: RedisClientType, hits: RedisKeyHit[]): Promise<void> {
    if (hits.length === 0) return;
    const batch = client.multi();
    for (const hit of hits) {
      batch.type(hit.key);
      batch.ttl(hit.key);
    }
    const replies = (await batch.exec()) as unknown[];
    hits.forEach((hit, index) => {
      hit.type = String(replies[index * 2] ?? 'unknown');
      hit.ttl = Number(replies[index * 2 + 1] ?? -1);
    });
  }

  async scan(params: RedisScanParams): Promise<RedisScanResult> {
    const options: { MATCH?: string; COUNT: number; TYPE?: string } = {
      COUNT: Math.max(10, Math.min(params.count ?? 500, 2000)),
    };
    if (params.match?.trim()) options.MATCH = params.match.trim();
    if (params.type?.trim()) options.TYPE = params.type.trim();
    const result = await this.client.scan(params.cursor ?? '0', options);
    if (result.keys.length === 0) {
      return { cursor: result.cursor, done: result.cursor === '0', keys: [] };
    }
    // One round trip for TYPE+TTL of every key instead of two per key.
    const batch = this.client.multi();
    for (const key of result.keys) {
      batch.type(key);
      batch.ttl(key);
    }
    const replies = (await batch.exec()) as unknown[];
    const keys = result.keys.map((key, index): RedisKeyInfo => {
      const type = replies[index * 2];
      const ttl = replies[index * 2 + 1];
      return {
        key,
        type: typeof type === 'string' ? type : 'unknown',
        ttl: typeof ttl === 'number' ? ttl : -1,
      };
    });
    return { cursor: result.cursor, done: result.cursor === '0', keys };
  }

  async value(key: string): Promise<RedisValue> {
    const [type, ttl] = await Promise.all([this.client.type(key), this.client.ttl(key)]);
    if (type === 'none') {
      return { key, type, ttl, data: { kind: 'none' }, truncated: false };
    }
    let memoryBytes: number | undefined;
    let encoding: string | undefined;
    try {
      memoryBytes = (await this.client.memoryUsage(key)) ?? undefined;
    } catch {
      // MEMORY USAGE is unavailable on some managed instances.
    }
    try {
      encoding = (await this.client.objectEncoding(key)) ?? undefined;
    } catch {
      // OBJECT ENCODING can be disabled.
    }

    let data: RedisValueData;
    let truncated = false;
    if (type === 'string') {
      const raw = await this.client.get(key);
      const valueText = raw ?? '';
      truncated = valueText.length > MAX_STRING;
      data = { kind: 'string', value: truncated ? valueText.slice(0, MAX_STRING) : valueText };
    } else if (type === 'hash') {
      const entries = Object.entries((await this.client.hGetAll(key)) ?? {});
      truncated = entries.length > MAX_COLLECTION;
      data = { kind: 'hash', entries: entries.slice(0, MAX_COLLECTION) };
    } else if (type === 'list') {
      const values = await this.client.lRange(key, 0, MAX_COLLECTION - 1);
      truncated = values.length >= MAX_COLLECTION;
      data = { kind: 'list', values };
    } else if (type === 'set') {
      const values = await this.client.sMembers(key);
      truncated = values.length > MAX_COLLECTION;
      data = { kind: 'set', values: values.slice(0, MAX_COLLECTION) };
    } else if (type === 'zset') {
      const values = await this.client.zRangeWithScores(key, 0, MAX_COLLECTION - 1);
      truncated = values.length >= MAX_COLLECTION;
      data = {
        kind: 'zset',
        values: values.map((item) => ({ value: String(item.value), score: String(item.score) })),
      };
    } else if (type === 'stream') {
      const entries = (await this.client.xRange(key, '-', '+', { COUNT: 100 })) ?? [];
      truncated = entries.length >= 100;
      data = {
        kind: 'stream',
        entries: entries.map((entry) => ({
          id: entry.id,
          fields: Object.entries(entry.message).map(([field, value]) => [field, String(value)]),
        })),
      };
    } else {
      const raw = await this.client.sendCommand(['DUMP', key]);
      data = { kind: 'string', value: typeof raw === 'string' ? raw : '<binary value>' };
      truncated = true;
    }
    return { key, type, ttl, memoryBytes, encoding, data, truncated };
  }

  /** Redis reports per-command flags; COMMAND INFO is the source of truth. */
  private async isWrite(command: string): Promise<boolean> {
    const name = command.toUpperCase();
    const cached = this.writeFlags.get(name);
    if (cached !== undefined) return cached;
    let write = WRITE_COMMANDS.has(name);
    try {
      const reply = (await this.client.sendCommand(['COMMAND', 'INFO', name])) as unknown;
      const entry = Array.isArray(reply) && Array.isArray(reply[0]) ? reply[0] : reply;
      if (Array.isArray(entry) && Array.isArray(entry[2])) {
        // Container commands (EVAL, CONFIG, SCRIPT, ACL) do not carry the flag,
        // so the curated list stays authoritative; the flag only adds coverage.
        write = write || (entry[2] as unknown[]).some((flag) => String(flag).toLowerCase() === 'write');
      }
    } catch {
      // Older or restricted servers: keep the curated list as the fallback.
    }
    this.writeFlags.set(name, write);
    return write;
  }

  async command(argv: string[]): Promise<RedisCommandResult> {
    if (argv.length === 0) throw new Error('Enter a Redis command.');
    if (this.profile.readOnly && (await this.isWrite(argv[0]!))) {
      throw new Error('This connection is read-only. Write commands are blocked.');
    }
    const started = Date.now();
    const value = await this.client.sendCommand(argv);
    return { type: dataType(value), value: sanitize(value), durationMs: Date.now() - started };
  }

  async setTtl(key: string, ttl: number): Promise<void> {
    if (this.profile.readOnly) throw new Error('This connection is read-only.');
    if (ttl <= 0) await this.client.persist(key);
    else await this.client.expire(key, Math.floor(ttl));
  }

  async delete(key: string): Promise<void> {
    if (this.profile.readOnly) throw new Error('This connection is read-only.');
    await this.client.del(key);
  }

  async rename(key: string, newKey: string): Promise<void> {
    if (this.profile.readOnly) throw new Error('This connection is read-only.');
    if (newKey === key) return;
    // Redis RENAME overwrites the target; refuse so an accidental name is not lost.
    if ((await this.client.exists(newKey)) > 0) {
      throw new Error(`Key “${newKey}” already exists; delete or rename it first.`);
    }
    await this.client.rename(key, newKey);
  }

  async saveValue(key: string, data: RedisValueData, ttl?: number): Promise<void> {
    if (this.profile.readOnly) throw new Error('This connection is read-only.');
    const multi = this.client.multi();
    multi.del(key);
    if (data.kind === 'string') {
      multi.set(key, data.value);
    } else if (data.kind === 'hash') {
      if (data.entries.length > 0) {
        multi.hSet(key, Object.fromEntries(data.entries));
      }
    } else if (data.kind === 'list') {
      if (data.values.length > 0) multi.rPush(key, data.values);
    } else if (data.kind === 'set') {
      if (data.values.length > 0) multi.sAdd(key, data.values);
    } else if (data.kind === 'zset') {
      if (data.values.length > 0) {
        multi.zAdd(
          key,
          data.values.map((item) => ({ score: Number(item.score), value: item.value })),
        );
      }
    } else if (data.kind === 'stream') {
      for (const entry of data.entries) {
        multi.xAdd(key, entry.id === '*' ? '*' : entry.id, Object.fromEntries(entry.fields));
      }
    }
    if (ttl !== undefined && ttl > 0) multi.expire(key, Math.floor(ttl));
    await multi.exec();
  }

  /** Creates a string key only when the name is free; never overwrites. */
  async createString(key: string, value: string): Promise<void> {
    if (this.profile.readOnly) throw new Error('This connection is read-only.');
    const created = await this.client.set(key, value, { NX: true });
    if (created === null) throw new Error('A key with that name already exists.');
  }

  /** Copies a key to a free name and returns the new name. */
  async duplicate(key: string): Promise<string> {
    if (this.profile.readOnly) throw new Error('This connection is read-only.');
    for (let index = 1; index < 50; index++) {
      const candidate = `${key}:copy${index === 1 ? '' : `-${index}`}`;
      if ((await this.client.exists(candidate)) === 0) {
        await this.client.copy(key, candidate);
        return candidate;
      }
    }
    throw new Error('Could not find a free name for the copy.');
  }

  /** Applies one field/member/index edit without rewriting the whole key. */
  async edit(edit: RedisEdit): Promise<void> {
    if (this.profile.readOnly) throw new Error('This connection is read-only.');
    switch (edit.op) {
      case 'hashSet':
        await this.client.hSet(edit.key, edit.field, edit.value);
        return;
      case 'hashDelete':
        await this.client.hDel(edit.key, edit.field);
        return;
      case 'listSet':
        await this.client.lSet(edit.key, edit.index, edit.value);
        return;
      case 'listPush':
        if (edit.position === 'head') await this.client.lPush(edit.key, edit.value);
        else await this.client.rPush(edit.key, edit.value);
        return;
      case 'listRemove': {
        // LREM matches by value and would remove the first duplicate; tag the
        // exact index first so only that slot disappears. One transaction keeps
        // a crash between the two steps from leaving the marker behind.
        const marker = `__lattice_removed_${Date.now()}_${Math.random().toString(36).slice(2)}`;
        await this.client.multi().lSet(edit.key, edit.index, marker).lRem(edit.key, 1, marker).exec();
        return;
      }
      case 'setAdd':
        await this.client.sAdd(edit.key, edit.member);
        return;
      case 'setRemove':
        await this.client.sRem(edit.key, edit.member);
        return;
      case 'zsetSet':
        await this.client.zAdd(edit.key, { score: edit.score, value: edit.member });
        return;
      case 'zsetRemove':
        await this.client.zRem(edit.key, edit.member);
        return;
      default:
        throw new Error('Unsupported Redis edit.');
    }
  }

  async dispose(): Promise<void> {
    try {
      await this.client.quit();
    } catch {
      this.client.destroy();
    }
  }
}

const WRITE_COMMANDS = new Set([
  'SET',
  'SETNX',
  'SETEX',
  'PSETEX',
  'GETSET',
  'GETDEL',
  'GETEX',
  'MSET',
  'MSETNX',
  'DEL',
  'UNLINK',
  'RENAME',
  'RENAMENX',
  'EXPIRE',
  'PEXPIRE',
  'EXPIREAT',
  'PEXPIREAT',
  'PERSIST',
  'INCR',
  'INCRBY',
  'INCRBYFLOAT',
  'DECR',
  'DECRBY',
  'APPEND',
  'SETRANGE',
  'HSET',
  'HMSET',
  'HSETNX',
  'HDEL',
  'HINCRBY',
  'HINCRBYFLOAT',
  'LPUSH',
  'RPUSH',
  'LPUSHX',
  'RPUSHX',
  'LPOP',
  'RPOP',
  'LSET',
  'LREM',
  'LTRIM',
  'LINSERT',
  'SADD',
  'SREM',
  'SPOP',
  'SMOVE',
  'SUNIONSTORE',
  'SINTERSTORE',
  'SDIFFSTORE',
  'ZADD',
  'ZINCRBY',
  'ZREM',
  'ZREMRANGEBYRANK',
  'ZREMRANGEBYSCORE',
  'ZREMRANGEBYLEX',
  'ZUNIONSTORE',
  'ZINTERSTORE',
  'XADD',
  'XDEL',
  'XTRIM',
  'XGROUP',
  'XACK',
  'FLUSHDB',
  'FLUSHALL',
  'RESTORE',
  'MIGRATE',
  'EVAL',
  'EVALSHA',
  'FCALL',
  'SCRIPT',
  'FUNCTION',
  'CONFIG',
  'ACL',
  'MODULE',
  'SLAVEOF',
  'REPLICAOF',
  'MOVE',
  'SWAPDB',
  'BITOP',
  'SETBIT',
  'BITFIELD',
  'LMOVE',
  'RPOPLPUSH',
  'LMPOP',
  'BLMPOP',
  'ZPOPMIN',
  'ZPOPMAX',
  'BZPOPMIN',
  'BZPOPMAX',
  'ZMPOP',
  'BZMPOP',
  'COPY',
  'XSETID',
  'XAUTOCLAIM',
  'GEOSEARCHSTORE',
  'PFADD',
  'PFMERGE',
  'GEOADD',
  'JSON.SET',
  'JSON.DEL',
  'FT.CREATE',
  'FT.DROPINDEX',
]);

function dataType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'object') return 'object';
  return typeof value;
}

function sanitize(value: unknown, depth = 0): unknown {
  if (depth > 6) return '<nested>';
  if (value === null || value === undefined) return value;
  if (Buffer.isBuffer(value)) return `\\x${value.toString('hex')}`;
  if (typeof value === 'bigint') return String(value);
  if (Array.isArray(value)) return value.map((item) => sanitize(item, depth + 1));
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, sanitize(item, depth + 1)]),
    );
  }
  return value;
}
