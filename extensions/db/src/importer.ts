import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs, type Dirent } from 'node:fs';
import { homedir } from 'node:os';
import { extname, join } from 'node:path';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import type { ConnectionScope, ImportResultSummary, ImportSource } from '@lattice/protocol';
import { ConnectionStore } from './connectionStore';
import {
  describeTarget,
  extractArdmConnections,
  extractHostObjects,
  fileName,
  fromAddresses,
  fromArdmConnections,
  fromDataSourcesXml,
  fromPgAdminRows,
  fromPgAdminServersJson,
  fromProfilesJson,
  fromRedisInstances,
  parsePgpass,
  profileKey,
  withPgpass,
  type ImportCandidate,
  type ImportResult,
  type PgAdminRow,
  type PgpassEntry,
} from './importSources';

const execFileAsync = promisify(execFile);

/** Directories a project scan never needs to enter. */
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'target',
  'vendor',
  '.venv',
  'venv',
  'Pods',
  '.next',
  '.gradle',
]);

const PGADMIN_SQL = `
select s.name as name, s.host as host, s.port as port, s.maintenance_db as database,
       s.username as username, s.bgcolor as color, s.use_ssh_tunnel as tunnel,
       s.connection_params as params, sg.name as "group"
from server s
left join servergroup sg on sg.id = s.servergroup_id
order by s.name;`;

/** Where connections may come from; a client that is not installed gives null. */
const CLIENTS: { label: string; read: () => Promise<ImportResult | null> }[] = [
  { label: 'pgAdmin 4', read: readPgAdmin },
  { label: 'JetBrains IDEs', read: readJetBrains },
  { label: 'Another Redis Desktop Manager', read: readArdm },
  { label: 'RESP.app', read: () => readRedisClient(respPaths()) },
  { label: 'RedisInsight', read: () => readRedisClient(redisInsightPaths()) },
];

/**
 * Copies connections out of other clients. Their files are only read, and passwords never leave the
 * host: the window gets a key for every connection it may pick.
 */
export class Importer {
  private readonly found = new Map<string, ImportCandidate>();

  constructor(private readonly store: ConnectionStore) {}

  /** Looks through every client on this computer. */
  async scan(): Promise<ImportSource[]> {
    this.found.clear();
    const results = await Promise.all(
      CLIENTS.map(async ({ label, read }) => {
        try {
          return { label, result: await read() };
        } catch (error) {
          return { label, result: { candidates: [], skipped: [{ name: label, reason: messageOf(error) }] } };
        }
      }),
    );
    return results.flatMap(({ label, result }) => (result ? this.describe(label, result) : []));
  }

  /** Reads files the user picks; null when they pick none. */
  async files(): Promise<ImportSource[] | null> {
    const picked = await vscode.window.showOpenDialog({
      title: 'Import connections',
      canSelectMany: true,
      openLabel: 'Read',
      filters: {
        'Exports and databases': ['json', 'xml', 'txt', 'env', 'yml', 'yaml', 'db', 'sqlite', 'sqlite3'],
        'All files': ['*'],
      },
    });
    if (!picked?.length) return null;
    const sources: ImportSource[] = [];
    for (const { fsPath } of picked) {
      const result = await readPicked(fsPath).catch((error: unknown): ImportResult => ({
        candidates: [],
        skipped: [{ name: fileName(fsPath), reason: messageOf(error) }],
      }));
      sources.push(...this.describe(fileName(fsPath), result));
    }
    return sources;
  }

  text(text: string): ImportSource[] {
    return this.describe('Pasted text', readText(text));
  }

  async apply(keys: string[], scope: ConnectionScope): Promise<ImportResultSummary> {
    const failed: ImportResultSummary['failed'] = [];
    let imported = 0;
    let withoutPassword = 0;
    for (const key of keys) {
      const candidate = this.found.get(key);
      if (!candidate) continue;
      const { profile, password } = candidate;
      try {
        await this.store.save({
          profile: { ...profile, id: '', createdAt: 0, updatedAt: 0, scope },
          password,
        });
        this.found.delete(key);
        imported += 1;
        if (!password && profile.kind !== 'sqlite') withoutPassword += 1;
      } catch (error) {
        failed.push({ name: profile.name, reason: messageOf(error) });
      }
    }
    // The candidates carry group names; make them real groups.
    const connections = await this.store.summaries();
    return { imported, withoutPassword, failed, connections, groups: this.store.listGroups() };
  }

  private describe(label: string, { candidates, skipped }: ImportResult): ImportSource[] {
    const saved = new Set(this.store.list().map(profileKey));
    const listed = new Set([...this.found.values()].map(({ profile }) => profileKey(profile)));
    const entries = candidates.flatMap((candidate) => {
      const { profile, password } = candidate;
      const identity = profileKey(profile);
      // Several projects often hold the same data source.
      if (listed.has(identity)) return [];
      listed.add(identity);
      const key = randomUUID();
      this.found.set(key, candidate);
      return {
        key,
        name: profile.name,
        kind: profile.kind,
        target: describeTarget(profile),
        hasPassword: !!password,
        exists: saved.has(identity),
      };
    });
    return entries.length + skipped.length > 0 ? [{ label, entries, skipped }] : [];
  }
}

/** A file the user picked: the export of a client, a list of addresses, or a database itself. */
async function readPicked(path: string): Promise<ImportResult> {
  const head = Buffer.alloc(16);
  const file = await fs.open(path);
  try {
    await file.read(head, 0, 16, 0);
  } finally {
    await file.close();
  }
  if (!head.toString('latin1').startsWith('SQLite format 3')) {
    const content = await fs.readFile(path, 'utf8');
    if (extname(path).toLowerCase() !== '.xml') return readText(content);
    const local = await readFile(join(path, '..', 'dataSources.local.xml'));
    return fromDataSourcesXml(content, shorten(path), local, await readPgpass());
  }
  if (fileName(path) === 'pgadmin4.db') return readPgAdminDatabase(path);
  const profile = { kind: 'sqlite', name: fileName(path), host: '', port: 0, file: path } as const;
  return { candidates: [{ origin: path, profile }], skipped: [] };
}

/** Recognizes the JSON of every client by its content, and otherwise looks for addresses. */
function readText(content: string): ImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return fromAddresses(content);
  }
  if (!parsed || typeof parsed !== 'object') return { candidates: [], skipped: [] };
  if ('Servers' in parsed) return fromPgAdminServersJson(content);
  const profiles = fromProfilesJson(content);
  if (profiles.candidates.length > 0) return profiles;
  const redis = fromRedisInstances(content);
  return redis.candidates.length > 0 ? redis : fromAddresses(content);
}

/** The password file of psql and the other PostgreSQL tools. */
async function readPgpass(): Promise<PgpassEntry[]> {
  const path =
    process.env.PGPASSFILE ||
    (process.platform === 'win32' && process.env.APPDATA
      ? join(process.env.APPDATA, 'postgresql', 'pgpass.conf')
      : join(homedir(), '.pgpass'));
  return parsePgpass(await readFile(path));
}

async function readPgAdmin(): Promise<ImportResult | null> {
  const database = await firstExisting(pgAdminPaths());
  if (!database) return null;
  const { candidates, skipped } = await readPgAdminDatabase(database);
  return { candidates: withPgpass(candidates, await readPgpass()), skipped };
}

async function readPgAdminDatabase(path: string): Promise<ImportResult> {
  return fromPgAdminRows(await queryPgAdmin(path));
}

async function queryPgAdmin(path: string): Promise<PgAdminRow[]> {
  const sqlite = await import('node:sqlite').catch(() => null);
  if (sqlite) {
    const database = new sqlite.DatabaseSync(path, { readOnly: true });
    try {
      return database.prepare(PGADMIN_SQL).all() as unknown as PgAdminRow[];
    } finally {
      database.close();
    }
  }
  try {
    const { stdout } = await execFileAsync('sqlite3', ['-readonly', '-json', path, PGADMIN_SQL], {
      maxBuffer: 16 * 1024 * 1024,
    });
    return stdout.trim() ? (JSON.parse(stdout) as PgAdminRow[]) : [];
  } catch {
    throw new Error('cannot be read here; export the servers from pgAdmin and pick that file');
  }
}

async function readJetBrains(): Promise<ImportResult | null> {
  const files = await findDataSourcesFiles(jetBrainsRoots());
  if (files.length === 0) return null;
  const result: ImportResult = { candidates: [], skipped: [] };
  const entries = await readPgpass();
  for (const file of files) {
    // The login name sits next to it, in the machine-local half of the pair.
    const local = await readFile(join(file, '..', 'dataSources.local.xml'));
    const parsed = fromDataSourcesXml(await readFile(file), shorten(file), local, entries);
    result.candidates.push(...parsed.candidates);
    result.skipped.push(...parsed.skipped);
  }
  return result;
}

async function readArdm(): Promise<ImportResult | null> {
  const root = await firstExisting(ardmPaths());
  const connections = root && extractArdmConnections(await readLeveldb(root));
  return connections ? fromArdmConnections(connections) : null;
}

/** Clients that keep their servers in a JSON file or in the storage of a web view. */
async function readRedisClient(paths: string[]): Promise<ImportResult | null> {
  for (const path of paths) {
    const result = path.endsWith('.json')
      ? fromRedisInstances((await readFile(path)) || '[]')
      : fromRedisInstances(JSON.stringify(extractHostObjects(await readLeveldb(path))));
    if (result.candidates.length > 0) return result;
  }
  return null;
}

function pgAdminPaths(): string[] {
  return [
    join(homedir(), '.pgadmin', 'pgadmin4.db'),
    join(appDataRoot(), 'pgAdmin', 'pgadmin4.db'),
    join(homedir(), '.config', 'pgadmin', 'pgadmin4.db'),
  ];
}

function ardmPaths(): string[] {
  return [join(appDataRoot(), 'another-redis-desktop-manager', 'Local Storage', 'leveldb')];
}

function appDataRoot(): string {
  return process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Application Support')
    : process.platform === 'win32'
      ? (process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'))
      : (process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'));
}

/** RESP.app writes to app data; the older Redis Desktop Manager to ~/.rdm. */
function respPaths(): string[] {
  return [
    join(homedir(), '.rdm', 'connections.json'),
    join(appDataRoot(), 'resp.app', 'Local Storage', 'leveldb'),
    join(appDataRoot(), 'RedisDesktopManager', 'Local Storage', 'leveldb'),
  ];
}

/** RedisInsight keeps its instances in a LevelDB directory and a JSON file. */
function redisInsightPaths(): string[] {
  return [
    join(appDataRoot(), 'RedisInsight'),
    join(homedir(), '.redisinsight'),
    join(homedir(), '.redisinsight-app'),
  ];
}

function jetBrainsRoots(): string[] {
  const roots = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
  const names = [
    'Documents/Workspace',
    'DataGripProjects',
    'PycharmProjects',
    'IdeaProjects',
    'WebstormProjects',
    'Projects',
    'workspace',
    'dev',
  ];
  // Only Linux tells these apart by case.
  if (process.platform === 'linux') names.push('projects');
  return [...roots, ...names.map((name) => join(homedir(), name))];
}

async function firstExisting(paths: string[]): Promise<string | undefined> {
  for (const path of paths) {
    try {
      await fs.access(path);
      return path;
    } catch {
      continue;
    }
  }
  return undefined;
}

async function readFile(path: string): Promise<string> {
  try {
    return await fs.readFile(path, 'utf8');
  } catch {
    return '';
  }
}

/** Every `.idea/dataSources.xml` under the roots, at most two levels deep. */
async function findDataSourcesFiles(roots: string[]): Promise<string[]> {
  const found = new Set<string>();
  const walk = async (dir: string, depth: number): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (entries.some((entry) => entry.isDirectory() && entry.name === '.idea')) {
      const file = join(dir, '.idea', 'dataSources.xml');
      try {
        await fs.access(file);
        found.add(file);
      } catch {
        // An .idea directory without data sources is normal.
      }
    }
    if (depth <= 0) return;
    for (const entry of entries) {
      if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue;
      await walk(join(dir, entry.name), depth - 1);
    }
  };
  for (const root of roots) await walk(root, 2);
  return [...found];
}

/** LevelDB log and table files, concatenated: the newest record parses last. */
async function readLeveldb(dir: string): Promise<string> {
  let names: string[] = [];
  try {
    names = await fs.readdir(dir);
  } catch {
    return '';
  }
  const chunks: string[] = [];
  for (const name of names.filter((entry) => /\.(log|ldb)$/.test(entry)).sort()) {
    try {
      chunks.push((await fs.readFile(join(dir, name))).toString('utf8'));
    } catch {
      // A file rotated away between the listing and the read.
    }
  }
  return chunks.join('\n');
}

/** Path with the home directory elided. */
function shorten(path: string): string {
  const home = homedir();
  return path.startsWith(home) ? `~${path.slice(home.length)}` : path;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
