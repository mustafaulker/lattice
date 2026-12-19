import { DB_KINDS, isDbKind, parseAddress, parseSslMode } from '@lattice/protocol';
import type { ConnectionProfile, DbKind, PgSslMode } from '@lattice/protocol';

/** A profile found in another client, before the store assigns id and dates. */
export type ImportCandidate = {
  profile: Omit<ConnectionProfile, 'id' | 'createdAt' | 'updatedAt' | 'scope'>;
  /** Plain-text password the source kept next to the profile, when it keeps one. */
  password?: string;
  /** Where the profile came from, shown in the pick list and the summary. */
  origin: string;
};

/** One row of pgAdmin's `server` table, joined with its server group. */
export interface PgAdminRow {
  name: string;
  host: string | null;
  port: number | null;
  database: string | null;
  username: string | null;
  group?: string | null;
  color?: string | null;
  /** 1 when the server is reached through pgAdmin's SSH tunnel. */
  tunnel?: number | null;
  /** JSON text from `connection_params`; only `sslmode` is read. */
  params?: string | null;
}

export interface ImportResult {
  candidates: ImportCandidate[];
  /** Entries the source held but this client cannot use, with the reason. */
  skipped: { name: string; reason: string }[];
}

function sslMode(value: string | null | undefined): PgSslMode {
  return parseSslMode(value) ?? 'disable';
}

function port(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 65_535 ? parsed : fallback;
}

function text(value: unknown): string | undefined {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed || undefined;
}

/**
 * pgAdmin keeps every server in its own SQLite database; only the columns this
 * client can carry are read, and a tunneled server is reported instead of being
 * imported without its tunnel.
 */
export function fromPgAdminRows(rows: PgAdminRow[]): ImportResult {
  const result: ImportResult = { candidates: [], skipped: [] };
  for (const row of rows) {
    const host = text(row.host);
    const name = text(row.name) ?? host ?? 'pgAdmin server';
    if (row.tunnel) {
      result.skipped.push({ name, reason: 'uses an SSH tunnel' });
      continue;
    }
    if (!host) {
      result.skipped.push({ name, reason: 'has no host' });
      continue;
    }
    let ssl: string | null = null;
    if (row.params) {
      try {
        ssl = (JSON.parse(row.params) as { sslmode?: string }).sslmode ?? null;
      } catch {
        ssl = null;
      }
    }
    const database = text(row.database);
    result.candidates.push({
      origin: 'pgAdmin',
      profile: {
        kind: 'postgres',
        name,
        host,
        port: port(row.port, 5432),
        database,
        user: text(row.username),
        ssl: sslMode(ssl),
        group: text(row.group),
        color: text(row.color),
      },
    });
  }
  return result;
}

/**
 * The file pgAdmin writes from File → Import/Export Servers. It is the fallback
 * when the SQLite database cannot be read, and it can carry passwords.
 */
export function fromPgAdminServersJson(input: string): ImportResult {
  const parsed = JSON.parse(input) as unknown;
  const servers =
    parsed && typeof parsed === 'object' && 'Servers' in parsed
      ? (parsed as { Servers: unknown }).Servers
      : parsed;
  const result: ImportResult = { candidates: [], skipped: [] };
  if (!servers || typeof servers !== 'object') return result;
  for (const [key, value] of Object.entries(servers as Record<string, unknown>)) {
    const server = (value ?? {}) as Record<string, unknown>;
    const host = text(server.Host) ?? text(server.Hostaddr);
    const name = text(server.Name) ?? host ?? key;
    if (!host) {
      result.skipped.push({ name, reason: 'has no host' });
      continue;
    }
    const parameters = (server.ConnectionParameters ?? {}) as Record<string, unknown>;
    const ssl = text(parameters.sslmode) ?? text(server.SSLMode);
    const database = text(server.MaintenanceDB);
    result.candidates.push({
      origin: 'pgAdmin',
      password: text(server.Password) ?? text(parameters.password),
      profile: {
        kind: 'postgres',
        name,
        host,
        port: port(server.Port, 5432),
        database,
        user: text(server.Username),
        ssl: sslMode(ssl),
        group: text(server.Group),
      },
    });
  }
  return result;
}

export interface PgpassEntry {
  host: string;
  port: string;
  database: string;
  user: string;
  password: string;
}

/** `~/.pgpass`, the only place a local PostgreSQL password sits in clear text. */
export function parsePgpass(input: string): PgpassEntry[] {
  const entries: PgpassEntry[] = [];
  for (const raw of input.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts: string[] = [];
    let current = '';
    for (let index = 0; index < line.length; index += 1) {
      const char = line[index]!;
      if (char === '\\' && index + 1 < line.length) {
        current += line[index + 1];
        index += 1;
      } else if (char === ':') {
        parts.push(current);
        current = '';
      } else {
        current += char;
      }
    }
    parts.push(current);
    if (parts.length < 5) continue;
    const [host, port, database, user, ...rest] = parts;
    entries.push({
      host: host!,
      port: port!,
      database: database!,
      user: user!,
      password: rest.join(':'),
    });
  }
  return entries;
}

/** pgpass matches a literal field or `*`, the first matching line wins. */
export function pgpassPassword(
  entries: PgpassEntry[],
  target: { host: string; port: number; database?: string; user?: string },
): string | undefined {
  const matches = (pattern: string, value: string) =>
    pattern === '*' || pattern.toLowerCase() === value.toLowerCase();
  return entries.find(
    (entry) =>
      matches(entry.host, target.host) &&
      matches(entry.port, String(target.port)) &&
      matches(entry.database, target.database ?? '') &&
      matches(entry.user, target.user ?? ''),
  )?.password;
}

/** Attach a password from `~/.pgpass` to every PostgreSQL candidate missing one. */
export function withPgpass(candidates: ImportCandidate[], entries: PgpassEntry[]): ImportCandidate[] {
  return candidates.map((candidate) =>
    candidate.password || candidate.profile.kind !== 'postgres'
      ? candidate
      : {
          ...candidate,
          password: pgpassPassword(entries, {
            host: candidate.profile.host,
            port: candidate.profile.port,
            database: candidate.profile.database,
            user: candidate.profile.user,
          }),
        },
  );
}

function decodeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([\da-f]+);/gi, (_, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&amp;/g, '&');
}

interface LocalDataSource {
  uuid?: string;
  name?: string;
  user?: string;
  /** `pgpass` when the IDE itself takes this connection's password from there. */
  authProvider?: string;
}

/**
 * `.idea/dataSources.local.xml` holds the machine-specific half of a data
 * source, including `<user-name>`, which the committed `dataSources.xml` omits.
 */
export function parseLocalDataSources(input: string): LocalDataSource[] {
  const sources: LocalDataSource[] = [];
  for (const block of input.matchAll(/<data-source\b([^>]*)>([\s\S]*?)<\/data-source>/g)) {
    const attributes = block[1] ?? '';
    const body = block[2] ?? '';
    sources.push({
      uuid: /uuid="([^"]*)"/.exec(attributes)?.[1]?.trim() || undefined,
      name: decodeXml(/name="([^"]*)"/.exec(attributes)?.[1] ?? '').trim() || undefined,
      user: decodeXml(/<user-name>([\s\S]*?)<\/user-name>/.exec(body)?.[1] ?? '').trim() || undefined,
      authProvider:
        decodeXml(/<auth-provider>([\s\S]*?)<\/auth-provider>/.exec(body)?.[1] ?? '').trim() || undefined,
    });
  }
  return sources;
}

/**
 * JetBrains IDEs keep each project's data sources in `.idea/dataSources.xml`,
 * with the login name in the sibling `dataSources.local.xml`; passwords live in
 * the IDE keychain (or `~/.pgpass`), so an imported profile asks for one.
 */
export function fromDataSourcesXml(
  input: string,
  file?: string,
  local?: string,
  pgpass: PgpassEntry[] = [],
): ImportResult {
  const result: ImportResult = { candidates: [], skipped: [] };
  const localSources = local ? parseLocalDataSources(local) : [];
  const blocks = input.matchAll(/<data-source\b([^>]*)>([\s\S]*?)<\/data-source>/g);
  for (const block of blocks) {
    const attributes = block[1] ?? '';
    const body = block[2] ?? '';
    const name = decodeXml(/name="([^"]*)"/.exec(attributes)?.[1] ?? '').trim();
    const uuid = /uuid="([^"]*)"/.exec(attributes)?.[1]?.trim();
    const url = decodeXml(/<jdbc-url>([\s\S]*?)<\/jdbc-url>/.exec(body)?.[1] ?? '').trim();
    const driver = decodeXml(/<driver-ref>([\s\S]*?)<\/driver-ref>/.exec(body)?.[1] ?? '').trim();
    const label = name || url || 'JetBrains data source';
    if (!url) continue;
    const address = parseAddress(url.replace('$PROJECT_DIR$', projectOf(file)));
    if (!address) {
      const reason = /^jdbc:(?:postgresql|redis|sqlite):/i.test(url)
        ? 'has no server in its address'
        : `uses ${driver || 'a driver'}, which is not supported`;
      result.skipped.push({ name: label, reason });
      continue;
    }
    // The URL wins; the local file covers the usual case where it carries no user.
    const localEntry =
      localSources.find((entry) => uuid && entry.uuid === uuid) ??
      localSources.find((entry) => entry.name?.toLowerCase() === label.toLowerCase());
    const { password, ...profile } = address;
    const user = address.user ?? text(localEntry?.user);
    result.candidates.push({
      origin: file ? `JetBrains (${file})` : 'JetBrains',
      password:
        password ??
        // The IDE reads `~/.pgpass` for these; do the same, and only for these.
        (localEntry?.authProvider === 'pgpass'
          ? pgpassPassword(pgpass, { ...address, database: address.database ?? undefined, user })
          : undefined),
      profile: { ...profile, user, name: label },
    });
  }
  return result;
}

/** The folder a `.idea/dataSources.xml` belongs to. */
function projectOf(file = ''): string {
  return file.replace(/[\\/]\.idea[\\/].*$/, '');
}

interface ArdmEntry {
  host?: string;
  port?: number;
  auth?: string;
  username?: string;
  name?: string;
  cluster?: boolean;
  sslOptions?: unknown;
  sshOptions?: unknown;
  connectionReadOnly?: boolean;
}

/**
 * Another Redis Desktop Manager keeps its connection list in the webview's
 * localStorage, which is a LevelDB directory. Values are small and stored
 * uncompressed, so the JSON is read out of the log files directly.
 */
export function fromArdmConnections(input: Record<string, ArdmEntry>): ImportResult {
  const result: ImportResult = { candidates: [], skipped: [] };
  for (const entry of Object.values(input)) {
    const host = text(entry?.host);
    const name = text(entry?.name) ?? (host ? `${host}:${entry?.port ?? 6379}` : 'Redis connection');
    if (!host) {
      result.skipped.push({ name, reason: 'has no host' });
      continue;
    }
    if (entry.cluster) {
      result.skipped.push({ name, reason: 'is a cluster connection' });
      continue;
    }
    if (entry.sshOptions) {
      result.skipped.push({ name, reason: 'uses an SSH tunnel' });
      continue;
    }
    result.candidates.push({
      origin: 'Another Redis Desktop Manager',
      password: text(entry.auth),
      profile: {
        kind: 'redis',
        name,
        host,
        port: port(entry.port, 6379),
        user: text(entry.username),
        redisDatabase: 0,
        ssl: entry.sslOptions ? 'verify-full' : 'disable',
        readOnly: entry.connectionReadOnly === true || undefined,
      },
    });
  }
  return result;
}

/**
 * The `connections` value out of a LevelDB dump, as a JSON string. The marker
 * repeats once per write, so the newest (largest) record wins.
 */
export function extractArdmConnections(dump: string): Record<string, ArdmEntry> | null {
  let best: Record<string, ArdmEntry> | null = null;
  let bestSize = 0;
  for (
    let index = dump.indexOf('connections');
    index !== -1;
    index = dump.indexOf('connections', index + 1)
  ) {
    const json = readJsonObject(dump, index + 'connections'.length);
    if (!json) continue;
    try {
      const parsed = JSON.parse(json) as Record<string, ArdmEntry>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      const size = Object.keys(parsed).length;
      if (size === 0 || size < bestSize) continue;
      best = parsed;
      bestSize = size;
    } catch {
      // A torn record from an interrupted write; the next marker still parses.
    }
  }
  return best;
}

/** Balanced-brace slice starting at the first `{` after `from`. */
function readJsonObject(source: string, from: number): string | null {
  let start = from;
  // Between the key and the value LevelDB writes a length varint and a type
  // byte, so a handful of opaque bytes sit in between; nothing more.
  while (start < source.length && source[start] !== '{') {
    if (start - from > 16) return null;
    start += 1;
  }
  if (start >= source.length) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < source.length; index += 1) {
    const char = source[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1);
    }
  }
  return null;
}

/** Every address in a text, such as a list, a `.env` or a docker-compose file. */
export function fromAddresses(input: string): ImportResult {
  const result: ImportResult = { candidates: [], skipped: [] };
  const seen = new Set<string>();
  for (const [match] of input.matchAll(
    /\b(?:jdbc:)?(?:postgres(?:ql)?|rediss?|sqlite|file):[^\s"'`,;<>]+/gi,
  )) {
    if (seen.has(match)) continue;
    seen.add(match);
    const address = parseAddress(match);
    if (!address) {
      // The text may hold a password, so it is not repeated.
      result.skipped.push({
        name: match.replace(/:\/\/.*@/, '://…@').slice(0, 60),
        reason: 'cannot be read',
      });
      continue;
    }
    const { password, ...profile } = address;
    const name = address.file ? fileName(address.file) : (address.database ?? address.host);
    result.candidates.push({ origin: 'Addresses', password, profile: { ...profile, name } });
  }
  return result;
}

/** The last part of a path with either kind of separator. */
export function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

/**
 * Redis clients that dump their instance list as JSON: an array of objects, or an
 * object keyed by id. Every field name the popular clients use is accepted.
 */
export function fromRedisInstances(input: string): ImportResult {
  const parsed = JSON.parse(input) as unknown;
  const entries = (value: unknown): unknown[] =>
    Array.isArray(value) ? value : value && typeof value === 'object' ? Object.values(value) : [];
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object'
      ? entries((parsed as { connections?: unknown }).connections ?? parsed)
      : [];
  const result: ImportResult = { candidates: [], skipped: [] };
  for (const value of list) {
    if (!value || typeof value !== 'object') continue;
    const item = value as Record<string, unknown>;
    const host = text(item.host) ?? text(item.hostname);
    const name = text(item.name) ?? (host ? `${host}:${item.port ?? 6379}` : 'Redis instance');
    if (!host) {
      result.skipped.push({ name, reason: 'has no host' });
      continue;
    }
    if (item.cluster === true || text(item.mode) === 'cluster') {
      result.skipped.push({ name, reason: 'is a cluster connection' });
      continue;
    }
    const db = Number(item.db ?? item.database ?? item.redisDatabase ?? 0);
    result.candidates.push({
      origin: 'Redis client',
      password: text(item.auth) ?? text(item.password),
      profile: {
        kind: 'redis',
        name,
        host,
        port: port(item.port, 6379),
        user: text(item.username) ?? text(item.user),
        redisDatabase: Number.isInteger(db) && db >= 0 ? db : 0,
        ssl: item.tls === true || item.ssl === true ? 'verify-full' : sslMode(text(item.ssl)),
      },
    });
  }
  return result;
}

/** Tolerant scan: every JSON object in a dump that carries a host, port pair. */
export function extractHostObjects(dump: string): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  const collect = (json: string | null): void => {
    if (!json) return;
    const parsed = safeParse(json) as Record<string, unknown> | undefined;
    const host = parsed ? (text(parsed.host) ?? text(parsed.hostname)) : undefined;
    if (!parsed || !host || !('port' in parsed)) return;
    const key = `${host}:${parsed.port}`;
    if (seen.has(key)) return;
    seen.add(key);
    found.push(parsed);
  };
  for (const match of dump.matchAll(/"host(?:name)?"\s*:/gi)) {
    // Walk out through the enclosing objects. The record that holds the host may
    // wrap objects of its own (`{"meta":{…},"host":…}`) or itself sit inside a
    // wrapper that names a server too, so every `{` on the way out is tried.
    let start = match.index ?? 0;
    let attempts = 0;
    while (start > 0 && attempts < 6 && (match.index ?? 0) - start < 600) {
      while (start > 0 && dump[start] !== '{' && (match.index ?? 0) - start < 600) start -= 1;
      if (dump[start] !== '{') break;
      attempts += 1;
      collect(readJsonObject(dump, start));
      start -= 1;
    }
  }
  return found;
}

/** JSON.parse that reports failure as undefined instead of throwing. */
function safeParse(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

/** A neutral file so any script can hand over profiles without a named source. */
export function fromProfilesJson(input: string): ImportResult {
  const parsed = JSON.parse(input) as unknown;
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as { connections?: unknown })?.connections)
      ? (parsed as { connections: unknown[] }).connections
      : [];
  const result: ImportResult = { candidates: [], skipped: [] };
  for (const value of list) {
    const item = (value ?? {}) as Record<string, unknown>;
    const kind = isDbKind(item.kind) ? item.kind : undefined;
    const host = text(item.host) ?? '';
    const file = text(item.file);
    const name = text(item.name) ?? (host || 'Connection');
    if (!kind || !(kind === 'sqlite' ? file : host)) {
      result.skipped.push({ name, reason: kind ? 'has no host or file' : 'has no supported kind' });
      continue;
    }
    result.candidates.push({
      origin: 'JSON file',
      password: text(item.password),
      profile: {
        kind,
        name,
        host,
        port: kind === 'sqlite' ? 0 : port(item.port, DB_KINDS[kind].port!),
        file,
        database: text(item.database),
        user: text(item.user),
        ssl: sslMode(text(item.ssl)),
        redisDatabase: kind === 'redis' ? Number(item.redisDatabase ?? 0) || 0 : undefined,
        readOnly: item.readOnly === true ? true : undefined,
        group: text(item.group),
        color: text(item.color),
        sslCaPath: text(item.sslCaPath),
      },
    });
  }
  return result;
}

/** Server and database, or the file, as one line. */
export function describeTarget(profile: ImportCandidate['profile']): string {
  const { kind, host, port, file, database, redisDatabase, user } = profile;
  if (kind === 'sqlite') return file ?? '';
  const target = `${host}:${port}/${kind === 'redis' ? (redisDatabase ?? 0) : (database ?? '')}`;
  return user ? `${user}@${target}` : target;
}

/** Two profiles pointing at the same server and database are the same one. */
export function profileKey(profile: {
  kind: DbKind;
  host: string;
  port: number;
  file?: string;
  database?: string;
  user?: string;
  redisDatabase?: number;
}): string {
  if (profile.kind === 'sqlite') return `sqlite|${profile.file ?? ''}`;
  // A Redis server keeps its databases inside one process, so the logical index
  // is the part that tells two connections apart.
  const database = profile.kind === 'redis' ? `db${profile.redisDatabase ?? 0}` : (profile.database ?? '');
  return [
    profile.kind,
    profile.host.toLowerCase(),
    profile.port,
    database.toLowerCase(),
    profile.user ?? '',
  ].join('|');
}
