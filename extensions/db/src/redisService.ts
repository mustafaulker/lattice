import { randomUUID } from 'node:crypto';
import { setMaxListeners } from 'node:events';
import { isIP } from 'node:net';
import { WatchError, createClient, type RedisClientType } from '@redis/client';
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
import { readCertificate, type DbService } from './services';

const MAX_STRING = 100_000;
const MAX_COLLECTION = 1000;
const COMMAND_TIMEOUT_MS = 30_000;
const QUIT_TIMEOUT_MS = 1_500;
/** A scan goes on until it has this many keys or has run this long. */
const MIN_SCAN_KEYS = 100;
const SCAN_BUDGET_MS = 1_500;
/** Databases that keep a connection at the same time. */
const MAX_DATABASES = 4;
const CHANGED =
  'The key has changed since it was loaded. Nothing was saved; reload it to see its current value.';
const GONE = 'The key no longer exists.';

// Each script changes a value only if it still is what the user saw.
const LIST_SET = `if redis.call('LINDEX', KEYS[1], ARGV[1]) ~= ARGV[2] then return 0 end
redis.call('LSET', KEYS[1], ARGV[1], ARGV[3]) return 1`;
/** LREM matches by value, so the slot gets a unique marker first and only that one is removed. */
const LIST_REMOVE = `if redis.call('LINDEX', KEYS[1], ARGV[1]) ~= ARGV[2] then return 0 end
redis.call('LSET', KEYS[1], ARGV[1], ARGV[3]) redis.call('LREM', KEYS[1], 1, ARGV[3]) return 1`;
/** HSET clears the expiry a field may have since Redis 7.4, so it is set again. */
const HASH_SET = `if redis.call('HGET', KEYS[1], ARGV[1]) ~= ARGV[2] then return 0 end
local ttl = redis.pcall('HPTTL', KEYS[1], 'FIELDS', 1, ARGV[1])
redis.call('HSET', KEYS[1], ARGV[1], ARGV[3])
if type(ttl[1]) == 'number' and ttl[1] > 0 then redis.call('HPEXPIRE', KEYS[1], ttl[1], 'FIELDS', 1, ARGV[1]) end
return 1`;
/** The new member goes in first: a set that runs empty would be deleted together with its expiry. */
const SET_REPLACE = `if redis.call('SISMEMBER', KEYS[1], ARGV[1]) == 0 then return 0 end
if redis.call('SISMEMBER', KEYS[1], ARGV[2]) == 1 then return 2 end
redis.call('SADD', KEYS[1], ARGV[2]) redis.call('SREM', KEYS[1], ARGV[1]) return 1`;
const ZSET_SET = `local score = redis.call('ZSCORE', KEYS[1], ARGV[1])
if not score or tonumber(score) ~= tonumber(ARGV[2]) then return 0 end
redis.call('ZADD', KEYS[1], ARGV[3], ARGV[1]) return 1`;

/** The command console; its SELECT, MULTI or BLPOP must not affect the key browser. */
interface ConsoleClient {
  client: RedisClientType;
  db: number;
  /** Inside MULTI, and the database a queued SELECT will switch to. */
  multi?: { db?: number };
}

export class RedisService implements DbService {
  /** One connection per open database, so every request names the database it is meant for. */
  private readonly clients = new Map<number, Promise<RedisClientType>>();
  private console?: ConsoleClient;
  private disposed = false;
  /** Ends every socket at once; see `abort`. */
  private readonly stop = new AbortController();
  private readonly writeFlags = new Map<string, boolean>();

  constructor(
    readonly profile: ConnectionProfile,
    private readonly password?: string,
  ) {
    // Every open socket listens to it: the databases, the console and parallel scans.
    setMaxListeners(0, this.stop.signal);
  }

  get defaultDatabase(): number {
    return this.profile.redisDatabase ?? 0;
  }

  private createConnection(database: number, ephemeral = false): RedisClientType {
    const client = createClient({
      socket: {
        host: this.profile.host,
        port: this.profile.port,
        connectTimeout: this.profile.connectTimeoutMs ?? 10_000,
        ...tlsOptions(this.profile),
        signal: this.stop.signal,
        // node-redis retries the first connect forever by default, which left
        // the window spinning on an unreachable server. A throwaway client gives
        // up immediately; the window's own client retries briefly, then errors.
        reconnectStrategy: ephemeral
          ? (false as const)
          : (retries: number) =>
              this.stop.signal.aborted || retries > 5
                ? new Error('Redis connection failed')
                : Math.min(retries * 250, 1200),
      },
      username: this.profile.user || undefined,
      password: this.password || undefined,
      database,
    }) as RedisClientType;
    client.on('error', () => undefined);
    return client;
  }

  async connect(): Promise<void> {
    await (await this.database()).ping();
  }

  /** The connection of a database; a new one when the old one gave up, for example after sleep. */
  private async database(index = this.defaultDatabase): Promise<RedisClientType> {
    for (;;) {
      if (this.disposed) throw new Error('This connection is closed.');
      const pending = this.clients.get(index) ?? this.openDatabase(index);
      const client = await pending;
      if (client.isOpen) return client;
      if (this.clients.get(index) === pending) this.clients.delete(index);
    }
  }

  private openDatabase(index: number): Promise<RedisClientType> {
    const client = this.createConnection(index);
    const pending = client.connect().then(() => client);
    this.clients.set(index, pending);
    pending.catch(() => {
      if (this.clients.get(index) === pending) this.clients.delete(index);
    });
    for (const [other, idle] of this.clients) {
      if (this.clients.size <= MAX_DATABASES) break;
      if (other === index || other === this.defaultDatabase) continue;
      this.clients.delete(other);
      void idle.then(quit).catch(() => undefined);
    }
    return pending;
  }

  async version(): Promise<string> {
    const info = await (await this.database()).info('server').catch(() => '');
    return `Redis ${/redis_version:([^\r\n]+)/.exec(info)?.[1] ?? ''}`.trim();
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
    const client = await this.database();
    let configured = 16;
    try {
      const config = (await client.configGet('databases')) as Record<string, string> | string[];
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
      const info = await client.info('keyspace');
      for (const line of info.split('\n')) {
        const match = /^db(\d+):keys=(\d+)/.exec(line.trim());
        if (match) keysByDb.set(Number(match[1]), Number(match[2]));
      }
    } catch {
      // INFO keyspace can be disabled; keep zero counts.
    }

    const count = Math.max(
      configured,
      ...[...keysByDb.keys()].map((index) => index + 1),
      this.defaultDatabase + 1,
    );
    return Array.from({ length: count }, (_, index) => ({ index, keys: keysByDb.get(index) ?? 0 }));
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
        await quit(client);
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
    const client = await this.database(params.db);
    const options: { MATCH?: string; COUNT: number; TYPE?: string } = {
      COUNT: Math.max(10, Math.min(params.count ?? 500, 2000)),
    };
    if (params.match?.trim()) options.MATCH = params.match.trim();
    if (params.type?.trim()) options.TYPE = params.type.trim();
    // A page may be empty although more keys follow, so a rare pattern needs several.
    const deadline = Date.now() + SCAN_BUDGET_MS;
    const found = new Set<string>();
    let cursor = params.cursor ?? '0';
    do {
      const page = await client.scan(cursor, options);
      cursor = String(page.cursor);
      for (const key of page.keys) found.add(key);
    } while (cursor !== '0' && found.size < MIN_SCAN_KEYS && Date.now() < deadline);
    const names = [...found];
    if (names.length === 0) return { cursor, done: cursor === '0', keys: [] };
    // One round trip for TYPE+TTL of every key instead of two per key.
    const batch = client.multi();
    for (const key of names) {
      batch.type(key);
      batch.ttl(key);
    }
    const replies = (await batch.exec()) as unknown[];
    const keys = names.map((key, index): RedisKeyInfo => {
      const type = replies[index * 2];
      const ttl = replies[index * 2 + 1];
      return {
        key,
        type: typeof type === 'string' ? type : 'unknown',
        ttl: typeof ttl === 'number' ? ttl : -1,
      };
    });
    return { cursor, done: cursor === '0', keys };
  }

  async value(db: number, key: string): Promise<RedisValue> {
    const client = await this.database(db);
    const [type, ttl] = await Promise.all([client.type(key), client.ttl(key)]);
    if (type === 'none') {
      return { key, type, ttl, data: { kind: 'none' }, truncated: false };
    }
    // Managed servers may refuse these two, and older ones may not know them.
    const [memoryBytes, encoding] = await Promise.all([
      client.memoryUsage(key).catch(() => undefined),
      client.objectEncoding(key).catch(() => undefined),
    ]);
    const { data, truncated } = await this.readData(client, key, type);
    return {
      key,
      type,
      ttl,
      memoryBytes: memoryBytes ?? undefined,
      encoding: encoding ?? undefined,
      data,
      truncated,
      binary: isBinary(data) || undefined,
    };
  }

  /** Reads a value without ever loading a huge key as a whole. */
  private async readData(
    client: RedisClientType,
    key: string,
    type: string,
  ): Promise<{ data: RedisValueData; truncated: boolean }> {
    switch (type) {
      case 'string': {
        const long = (await client.strLen(key)) > MAX_STRING * 4;
        const text = (long ? await client.getRange(key, 0, MAX_STRING * 4) : await client.get(key)) ?? '';
        const truncated = long || text.length > MAX_STRING;
        return { data: { kind: 'string', value: truncated ? text.slice(0, MAX_STRING) : text }, truncated };
      }
      case 'hash': {
        if ((await client.hLen(key)) <= MAX_COLLECTION) {
          const entries = Object.entries((await client.hGetAll(key)) ?? {});
          return { data: { kind: 'hash', entries }, truncated: false };
        }
        const entries = new Map<string, string>();
        for await (const page of client.hScanIterator(key, { COUNT: MAX_COLLECTION })) {
          for (const { field, value } of page) entries.set(field, value);
          if (entries.size >= MAX_COLLECTION) break;
        }
        return { data: { kind: 'hash', entries: [...entries].slice(0, MAX_COLLECTION) }, truncated: true };
      }
      case 'set': {
        if ((await client.sCard(key)) <= MAX_COLLECTION) {
          return { data: { kind: 'set', values: await client.sMembers(key) }, truncated: false };
        }
        const values = new Set<string>();
        for await (const page of client.sScanIterator(key, { COUNT: MAX_COLLECTION })) {
          for (const value of page) values.add(value);
          if (values.size >= MAX_COLLECTION) break;
        }
        return { data: { kind: 'set', values: [...values].slice(0, MAX_COLLECTION) }, truncated: true };
      }
      case 'list': {
        const values = await client.lRange(key, 0, MAX_COLLECTION);
        const truncated = values.length > MAX_COLLECTION;
        return { data: { kind: 'list', values: values.slice(0, MAX_COLLECTION) }, truncated };
      }
      case 'zset': {
        const values = await client.zRangeWithScores(key, 0, MAX_COLLECTION);
        const visible = values.slice(0, MAX_COLLECTION);
        return {
          data: {
            kind: 'zset',
            values: visible.map((item) => ({ value: String(item.value), score: String(item.score) })),
          },
          truncated: values.length > MAX_COLLECTION,
        };
      }
      case 'stream': {
        const entries = (await client.xRange(key, '-', '+', { COUNT: 101 })) ?? [];
        return {
          data: {
            kind: 'stream',
            entries: entries.slice(0, 100).map((entry) => ({
              id: entry.id,
              fields: Object.entries(entry.message).map(([field, value]) => [field, String(value)]),
            })),
          },
          truncated: entries.length > 100,
        };
      }
      default: {
        const raw = await client.sendCommand(['DUMP', key]);
        return {
          data: { kind: 'string', value: typeof raw === 'string' ? raw : '<binary value>' },
          truncated: true,
        };
      }
    }
  }

  /** Whether a read-only connection must refuse the command. */
  private async isBlocked(client: RedisClientType, argv: string[]): Promise<boolean> {
    const name = argv[0]!.toUpperCase();
    const allowed = READ_SUBCOMMANDS[name];
    if (allowed) return !allowed.includes((argv[1] ?? '').toUpperCase());
    const cached = this.writeFlags.get(name);
    if (cached !== undefined) return cached;
    let blocked = WRITE_COMMANDS.has(name);
    try {
      const reply = (await client.sendCommand(['COMMAND', 'INFO', name])) as unknown;
      const entry = Array.isArray(reply) && Array.isArray(reply[0]) ? reply[0] : reply;
      if (Array.isArray(entry) && Array.isArray(entry[2])) {
        // EVAL and similar commands carry no flag, so the curated list stays authoritative. `admin`
        // covers commands such as SHUTDOWN, which change the server without being writes.
        const flags = (entry[2] as unknown[]).map((flag) => String(flag).toLowerCase());
        blocked ||= flags.includes('write') || flags.includes('admin');
      }
    } catch {
      // Older or restricted servers: keep the curated list as the fallback.
    }
    this.writeFlags.set(name, blocked);
    return blocked;
  }

  /** Runs a console command in the given database, which is the one the prompt shows. */
  async command(argv: string[], db = this.defaultDatabase): Promise<RedisCommandResult> {
    if (argv.length === 0) throw new Error('Enter a Redis command.');
    const name = argv[0]!.toUpperCase();
    if (STREAMING_COMMANDS.has(name)) throw new Error(`${name} is not supported in this console.`);
    if (this.profile.readOnly && (await this.isBlocked(await this.database(), argv))) {
      throw new Error('This connection is read-only. This command is blocked.');
    }
    const console = await this.openConsole(db);
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        this.closeConsole();
        reject(new Error(`${name} was stopped after ${COMMAND_TIMEOUT_MS / 1000} seconds.`));
      }, COMMAND_TIMEOUT_MS);
    });
    try {
      const value = await Promise.race([console.client.sendCommand(argv), timeout]);
      noteState(console, name, argv, value);
      return {
        type: dataType(value),
        value: sanitize(value),
        durationMs: Date.now() - started,
        db: console.db,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private async openConsole(db: number): Promise<ConsoleClient> {
    const open = this.console;
    if (open && !open.client.isReady) {
      this.closeConsole();
      // The next command would run at once instead of being queued.
      if (open.multi) {
        throw new Error('The connection was lost and the open MULTI was discarded. The command was not run.');
      }
    } else if (open) {
      if (open.db !== db && !open.multi) {
        await open.client.sendCommand(['SELECT', String(db)]);
        open.db = db;
      }
      return open;
    }
    const client = this.createConnection(db, true);
    await client.connect();
    this.console = { client, db };
    return this.console;
  }

  private closeConsole(): void {
    const client = this.console?.client;
    this.console = undefined;
    if (client?.isOpen) client.destroy();
  }

  async setTtl(db: number, key: string, ttl: number): Promise<void> {
    const client = await this.writable(db);
    if (ttl <= 0) await client.persist(key);
    else if (!(await client.expire(key, Math.floor(ttl)))) throw new Error(GONE);
  }

  async delete(db: number, key: string): Promise<void> {
    if (!(await (await this.writable(db)).del(key))) throw new Error(GONE);
  }

  async rename(db: number, key: string, newKey: string): Promise<void> {
    if (newKey === key) return;
    // RENAME would overwrite the target.
    if (!(await (await this.writable(db)).renameNX(key, newKey))) {
      throw new Error(`Key “${newKey}” already exists. Choose another name.`);
    }
  }

  /** Replaces a text value, unless it has changed since the user loaded `expected`. */
  async saveString(db: number, key: string, value: string, expected: string, ttl?: number): Promise<void> {
    this.requireWritable();
    // WATCH applies to a whole connection, so the save gets one of its own.
    const client = this.createConnection(db, true);
    await client.connect();
    try {
      await client.watch(key);
      const current = await this.readData(client, key, await client.type(key));
      if (current.truncated || current.data.kind !== 'string' || current.data.value !== expected) {
        throw new Error(CHANGED);
      }
      const remaining = ttl ? ttl * 1000 : await client.pTTL(key);
      const multi = client.multi();
      if (remaining > 0) multi.set(key, value, { expiration: { type: 'PX', value: remaining } });
      else multi.set(key, value);
      await multi.exec().catch((error: unknown) => {
        throw error instanceof WatchError ? new Error(CHANGED) : error;
      });
    } finally {
      await quit(client);
    }
  }

  /** Copies a key to a free name and returns the new name. */
  async duplicate(db: number, key: string): Promise<string> {
    const client = await this.writable(db);
    if (!(await client.exists(key))) throw new Error(GONE);
    for (let index = 1; index < 50; index++) {
      const candidate = `${key}:copy${index === 1 ? '' : `-${index}`}`;
      // Without REPLACE, COPY refuses a name that is taken.
      if (await client.copy(key, candidate)) return candidate;
    }
    throw new Error('Could not find a free name for the copy.');
  }

  /** Applies one field, member or index edit without rewriting the whole key. */
  async edit(db: number, edit: RedisEdit): Promise<void> {
    const client = await this.writable(db);
    const run = async (script: string, ...args: string[]): Promise<void> => {
      const done = await client.eval(script, { keys: [edit.key], arguments: args });
      if (done === 2) throw new Error('That member already exists.');
      if (done !== 1) throw new Error(CHANGED);
    };
    switch (edit.op) {
      case 'hashSet':
        return run(HASH_SET, edit.field, edit.expected, edit.value);
      case 'hashAdd':
        if (!(await client.hSetNX(edit.key, edit.field, edit.value))) {
          throw new Error(`Field “${edit.field}” already exists. Edit it instead.`);
        }
        return;
      case 'hashDelete':
        await client.hDel(edit.key, edit.field);
        return;
      case 'listSet':
        return run(LIST_SET, String(edit.index), edit.expected, edit.value);
      case 'listPush':
        if (edit.position === 'head') await client.lPush(edit.key, edit.value);
        else await client.rPush(edit.key, edit.value);
        return;
      case 'listRemove':
        return run(LIST_REMOVE, String(edit.index), edit.expected, `__lattice_${randomUUID()}`);
      case 'setAdd':
        if (!(await client.sAdd(edit.key, edit.member))) throw new Error('That member already exists.');
        return;
      case 'setReplace':
        return run(SET_REPLACE, edit.member, edit.next);
      case 'setRemove':
        await client.sRem(edit.key, edit.member);
        return;
      case 'zsetAdd':
        if (!(await client.zAdd(edit.key, { score: edit.score, value: edit.member }, { condition: 'NX' }))) {
          throw new Error('That member already exists. Edit its score instead.');
        }
        return;
      case 'zsetSet':
        return run(ZSET_SET, edit.member, edit.expected, String(edit.score));
      case 'zsetRemove':
        await client.zRem(edit.key, edit.member);
        return;
      default:
        throw new Error('Unsupported Redis edit.');
    }
  }

  private async writable(db: number): Promise<RedisClientType> {
    this.requireWritable();
    return this.database(db);
  }

  private requireWritable(): void {
    if (this.profile.readOnly) throw new Error('This connection is read-only.');
  }

  abort(): void {
    this.disposed = true;
    this.stop.abort();
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.closeConsole();
    const clients = [...this.clients.values()];
    this.clients.clear();
    await Promise.all(clients.map((client) => client.then(quit).catch(() => undefined)));
  }
}

/** Follows the state a command leaves on the console connection. */
function noteState(console: ConsoleClient, name: string, argv: string[], reply: unknown): void {
  if (name === 'MULTI') console.multi = {};
  else if (name === 'SELECT' && console.multi) console.multi.db = Number(argv[1]);
  else if (name === 'SELECT') console.db = Number(argv[1]);
  else if (name === 'EXEC') {
    if (reply !== null && console.multi?.db !== undefined) console.db = console.multi.db;
    console.multi = undefined;
  } else if (name === 'DISCARD' || name === 'RESET') {
    console.multi = undefined;
    if (name === 'RESET') console.db = 0;
  }
}

/** As with PostgreSQL, only `verify-full` checks the server; a CA file adds a check of its issuer. */
function tlsOptions({ ssl, sslCaPath, host }: ConnectionProfile): object {
  if (!ssl || ssl === 'disable') return {};
  const servername = isIP(host) ? undefined : host;
  if (ssl !== 'verify-full' && !sslCaPath) return { tls: true, servername, rejectUnauthorized: false };
  return {
    tls: true,
    servername,
    ca: readCertificate(sslCaPath),
    ...(ssl !== 'verify-full' && { checkServerIdentity: () => undefined }),
  };
}

/** Ends a connection, but does not wait long for a server that no longer answers. */
async function quit(client: RedisClientType): Promise<void> {
  if (!client.isOpen) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => (timer = setTimeout(resolve, QUIT_TIMEOUT_MS)));
  await Promise.race([client.quit().catch(() => undefined), timeout]);
  clearTimeout(timer);
  if (client.isOpen) client.destroy();
}

/** Invalid UTF-8 decodes to U+FFFD, so writing such text back would change the stored bytes. */
function isBinary(data: RedisValueData): boolean {
  return JSON.stringify(data).includes('\uFFFD');
}

/** Container commands whose listed subcommands only read. */
const READ_SUBCOMMANDS: Record<string, string[]> = {
  ACL: ['CAT', 'GETUSER', 'LIST', 'USERS', 'WHOAMI'],
  CLIENT: ['GETNAME', 'ID', 'INFO', 'LIST', 'TRACKINGINFO'],
  CLUSTER: ['COUNTKEYSINSLOT', 'INFO', 'KEYSLOT', 'LINKS', 'MYID', 'NODES', 'SHARDS', 'SLOTS'],
  CONFIG: ['GET'],
  FUNCTION: ['DUMP', 'LIST', 'STATS'],
  LATENCY: ['DOCTOR', 'GRAPH', 'HISTOGRAM', 'HISTORY', 'LATEST'],
  MODULE: ['LIST'],
  SCRIPT: ['EXISTS'],
  SLOWLOG: ['GET', 'LEN'],
  XGROUP: [],
};

/** Commands that turn the connection into a stream of messages. */
const STREAMING_COMMANDS = new Set(['MONITOR', 'PSUBSCRIBE', 'PSYNC', 'SSUBSCRIBE', 'SUBSCRIBE', 'SYNC']);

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
  'XACK',
  'FLUSHDB',
  'FLUSHALL',
  'RESTORE',
  'MIGRATE',
  'EVAL',
  'EVALSHA',
  'FCALL',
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
