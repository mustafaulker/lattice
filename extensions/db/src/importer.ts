import { execFile } from 'node:child_process';
import { promises as fs, type Dirent } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import type { ConnectionScope } from '@lattice/protocol';
import { ConnectionStore } from './connectionStore';
import {
  candidateLabel,
  dedupeCandidates,
  describeTarget,
  extractArdmConnections,
  extractHostObjects,
  fromArdmConnections,
  fromDataSourcesXml,
  fromPgAdminRows,
  fromPgAdminServersJson,
  fromProfilesJson,
  fromRedisInstances,
  fromRedisUris,
  parsePgpass,
  withPgpass,
  type ImportCandidate,
  type ImportResult,
  type PgAdminRow,
  type PgpassEntry,
} from './importSources';

const execFileAsync = promisify(execFile);

type SourceId = 'pgadmin' | 'jetbrains' | 'ardm' | 'resp' | 'redisinsight' | 'redisuri' | 'json';

const SOURCES: { id: SourceId; label: string; description: string }[] = [
  { id: 'pgadmin', label: 'pgAdmin 4', description: 'PostgreSQL' },
  { id: 'jetbrains', label: 'JetBrains IDEs (PyCharm, DataGrip)', description: 'PostgreSQL, Redis' },
  { id: 'ardm', label: 'Another Redis Desktop Manager', description: 'Redis' },
  { id: 'resp', label: 'RESP.app / Redis Desktop Manager', description: 'Redis' },
  { id: 'redisinsight', label: 'RedisInsight', description: 'Redis' },
  { id: 'redisuri', label: 'redis:// connection strings…', description: 'Redis' },
  { id: 'json', label: 'JSON file…', description: 'PostgreSQL, Redis' },
];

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

/**
 * Copy connection profiles out of another client. Every source is read-only:
 * the files belong to that client and stay untouched; only this window's
 * storage gains profiles.
 */
export async function importConnections(store: ConnectionStore, onImported: () => void): Promise<void> {
  const availability = await detectSources();
  const picked = await vscode.window.showQuickPick(
    SOURCES.map((source) => ({
      label: source.label,
      description: source.description,
      detail: availability[source.id],
      iconPath: new vscode.ThemeIcon(SOURCE_ICONS[source.id]),
      source,
    })),
    {
      title: 'Import connections',
      placeHolder: 'Pick the client to copy connections from',
      matchOnDescription: true,
    },
  );
  if (!picked) return;

  const scope = await pickScope();
  if (!scope) return;

  let read: ImportResult;
  try {
    read = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Reading ${picked.label} connections…` },
      () => readSource(picked.source.id),
    );
  } catch (error) {
    void vscode.window.showErrorMessage(
      `Lattice Database: could not read ${picked.label} connections. ${messageOf(error)}`,
    );
    return;
  }

  const { accepted, duplicates } = dedupeCandidates(read.candidates, store.list());
  if (accepted.length === 0) {
    void vscode.window.showInformationMessage(describeEmpty(read, duplicates.length));
    return;
  }

  const chosen = await pickCandidates(accepted);
  if (!chosen?.length) return;

  const failures: string[] = [];
  let imported = 0;
  let withoutPassword = 0;
  for (const candidate of chosen) {
    try {
      await store.save({
        profile: { ...candidate.profile, id: '', createdAt: 0, updatedAt: 0, scope },
        password: candidate.password,
      });
      imported += 1;
      if (!candidate.password) withoutPassword += 1;
    } catch (error) {
      failures.push(`${candidate.profile.name}: ${messageOf(error)}`);
    }
  }

  if (imported > 0) {
    // The candidates carry legacy group names; make them real groups before the
    // window hears about the new profiles and redraws its sidebar.
    await store.syncGroups();
    onImported();
  }
  report({ imported, withoutPassword, duplicates: duplicates.length, skipped: read.skipped, failures });
}

/** The password file of psql and the other PostgreSQL tools. */
async function readPgpass(): Promise<PgpassEntry[]> {
  const path =
    process.env.PGPASSFILE ||
    (process.platform === 'win32' && process.env.APPDATA
      ? join(process.env.APPDATA, 'postgresql', 'pgpass.conf')
      : join(homedir(), '.pgpass'));
  return parsePgpass(await readText(path));
}

/** Where this client's own files sit, for a QuickPick hint. */
async function detectSources(): Promise<Record<SourceId, string>> {
  const [pgAdmin, jetbrains, ardm, resp, redisinsight] = await Promise.all([
    firstExisting(pgAdminPaths()),
    firstExisting(jetBrainsPaths()),
    firstExisting(ardmPaths()),
    firstExisting(respPaths()),
    firstExisting(redisInsightPaths()),
  ]);
  return {
    pgadmin: pgAdmin ? shorten(pgAdmin) : 'not found',
    jetbrains: jetbrains ? shorten(jetbrains) : 'no project found',
    ardm: ardm ? shorten(ardm) : 'not found',
    resp: resp ? shorten(resp) : 'not found',
    redisinsight: redisinsight ? shorten(redisinsight) : 'not found',
    redisuri: 'paste or pick a .txt / .env file',
    json: 'any file with a profiles list',
  };
}

async function readSource(source: SourceId): Promise<ImportResult> {
  switch (source) {
    case 'pgadmin':
      return readPgAdmin();
    case 'jetbrains':
      return readJetBrains();
    case 'ardm':
      return readArdm();
    case 'resp':
      return readResp();
    case 'redisinsight':
      return readRedisInsight();
    case 'redisuri':
      return readRedisUris();
    default:
      return readJsonFile();
  }
}

async function readPgAdmin(): Promise<ImportResult> {
  let result: ImportResult | undefined;
  const database = await firstExisting(pgAdminPaths());
  if (database) {
    try {
      result = await readPgAdminDatabase(database);
    } catch {
      // The SQLite file may be locked or `sqlite3` may be missing; the exported
      // servers.json holds the same servers and is the documented fallback.
    }
  }
  if (!result) {
    const file = await pickFile('Select pgAdmin servers.json (File → Import/Export Servers)', 'json');
    if (!file) return { candidates: [], skipped: [] };
    result = file.endsWith('.json')
      ? fromPgAdminServersJson(await fs.readFile(file, 'utf8'))
      : await readPgAdminDatabase(file);
  }
  const entries = await readPgpass();
  return { ...result, candidates: withPgpass(result.candidates, entries) };
}

async function readPgAdminDatabase(path: string): Promise<ImportResult> {
  const { stdout } = await execFileAsync('sqlite3', ['-readonly', '-json', path, PGADMIN_SQL], {
    maxBuffer: 16 * 1024 * 1024,
  });
  const rows = stdout.trim() ? (JSON.parse(stdout) as PgAdminRow[]) : [];
  return fromPgAdminRows(rows);
}

async function readJetBrains(): Promise<ImportResult> {
  let files = await findDataSourcesFiles(jetBrainsRoots());
  if (files.length === 0) {
    files = await pickFiles('Select a .idea/dataSources.xml', 'xml');
    if (files.length === 0) return { candidates: [], skipped: [] };
  }
  const result: ImportResult = { candidates: [], skipped: [] };
  const entries = await readPgpass();
  for (const file of files) {
    const text = await readText(file);
    if (!text) continue;
    // The login name sits next to it, in the machine-local half of the pair.
    const local = await readText(join(file, '..', 'dataSources.local.xml'));
    try {
      const parsed = fromDataSourcesXml(text, shorten(file), local, entries);
      result.candidates.push(...parsed.candidates);
      result.skipped.push(...parsed.skipped);
    } catch {
      result.skipped.push({ name: shorten(file), reason: 'could not be parsed' });
    }
  }
  return result;
}

async function readArdm(): Promise<ImportResult> {
  const root = await firstExisting(ardmPaths());
  if (root) {
    const dump = await readLeveldb(root);
    const connections = extractArdmConnections(dump);
    if (connections) return fromArdmConnections(connections);
  }
  // A copy of the `connections` value is a small JSON object, so a hand-made
  // export is read as a profiles file when the LevelDB store cannot be opened.
  const file = await pickFile('Select an Another Redis Desktop Manager connections file', 'json');
  if (!file) return { candidates: [], skipped: [] };
  const text = await fs.readFile(file, 'utf8');
  const connections = extractArdmConnections(text);
  return connections ? fromArdmConnections(connections) : fromProfilesJson(text);
}

async function readResp(): Promise<ImportResult> {
  for (const path of respPaths()) {
    if (path.endsWith('.json')) {
      const text = await readText(path);
      if (text) {
        try {
          return fromRedisInstances(text);
        } catch {
          continue;
        }
      }
      continue;
    }
    const instances = await readRedisDump(path);
    if (instances.length > 0)
      return { candidates: fromRedisInstances(JSON.stringify(instances)).candidates, skipped: [] };
  }
  const file = await pickFile('Select a RESP.app / RDM connections file', 'json');
  if (!file) return { candidates: [], skipped: [] };
  return fromRedisInstances(await fs.readFile(file, 'utf8'));
}

async function readRedisInsight(): Promise<ImportResult> {
  for (const root of redisInsightPaths()) {
    const instances = await readRedisDump(root);
    if (instances.length > 0) {
      return { candidates: fromRedisInstances(JSON.stringify(instances)).candidates, skipped: [] };
    }
  }
  const file = await pickFile('Select a RedisInsight export', 'json');
  if (!file) return { candidates: [], skipped: [] };
  return fromRedisInstances(await fs.readFile(file, 'utf8'));
}

async function readRedisUris(): Promise<ImportResult> {
  const pasted = await vscode.window.showInputBox({
    title: 'Redis connection strings',
    prompt: 'Paste redis:// or rediss:// URLs, separated by spaces or commas. Leave empty to pick a file.',
    ignoreFocusOut: true,
    placeHolder: 'redis://user:secret@host:6379/0 rediss://cache.example.com:6380',
  });
  if (pasted && pasted.trim()) return fromRedisUris(pasted);
  const file = await pickFile('Select a file with Redis connection strings', 'txt');
  if (!file) return { candidates: [], skipped: [] };
  return fromRedisUris(await fs.readFile(file, 'utf8'));
}

/** Walks a LevelDB directory (or a JSON file) for objects that carry host + port. */
async function readRedisDump(path: string): Promise<Record<string, unknown>[]> {
  const filename = path.split('/').pop() ?? '';
  if (filename.endsWith('.json')) {
    const text = await readText(path);
    if (!text) return [];
    try {
      const parsed = fromRedisInstances(text);
      return parsed.candidates.map((candidate) => ({
        host: candidate.profile.host,
        port: candidate.profile.port,
        name: candidate.profile.name,
        auth: candidate.password,
        db: candidate.profile.redisDatabase,
      }));
    } catch {
      return [];
    }
  }
  const dump = await readLeveldb(path);
  return dump ? extractHostObjects(dump) : [];
}

async function readJsonFile(): Promise<ImportResult> {
  const file = await pickFile('Select a profiles JSON file', 'json');
  if (!file) return { candidates: [], skipped: [] };
  return fromProfilesJson(await fs.readFile(file, 'utf8'));
}

async function pickScope(): Promise<ConnectionScope | undefined> {
  const name = vscode.workspace.workspaceFolders?.[0]?.name;
  const items: { label: string; description: string; iconPath: vscode.ThemeIcon; scope: ConnectionScope }[] =
    [
      {
        label: 'All projects',
        description: 'Every window shows these connections',
        iconPath: new vscode.ThemeIcon('globe'),
        scope: 'global',
      },
    ];
  if (name) {
    items.push({
      label: 'This project',
      description: `${name} only`,
      iconPath: new vscode.ThemeIcon('folder'),
      scope: 'workspace',
    });
  }
  const picked = await vscode.window.showQuickPick(items, {
    title: 'Import connections',
    placeHolder: 'Where should the imported connections live?',
  });
  return picked?.scope;
}

const SOURCE_ICONS: Record<SourceId, string> = {
  pgadmin: 'database',
  jetbrains: 'symbol-namespace',
  ardm: 'layers',
  resp: 'layers',
  redisinsight: 'layers',
  redisuri: 'link',
  json: 'json',
};

interface CandidateItem extends vscode.QuickPickItem {
  candidate?: ImportCandidate;
}

/**
 * The pick list groups the profiles by the file they came from, names duplicates
 * by their project, and offers select-all / local-only / none as toolbar buttons
 * (a long list would otherwise start unchecked or all-checked).
 */
async function pickCandidates(accepted: ImportCandidate[]): Promise<ImportCandidate[] | undefined> {
  const origins = new Set(accepted.map((candidate) => candidate.origin));
  const grouped = origins.size > 1;
  const nameCount = new Map<string, number>();
  for (const candidate of accepted) {
    nameCount.set(candidate.profile.name, (nameCount.get(candidate.profile.name) ?? 0) + 1);
  }

  const items: CandidateItem[] = [];
  let origin = '';
  for (const candidate of accepted) {
    if (grouped && candidate.origin !== origin) {
      origin = candidate.origin;
      items.push({ label: origin, kind: vscode.QuickPickItemKind.Separator });
    }
    const ambiguous = (nameCount.get(candidate.profile.name) ?? 0) > 1;
    items.push({
      label: candidateLabel(candidate.profile.name, candidate.origin, ambiguous),
      description: describeTarget(candidate.profile),
      detail: candidate.password ? 'password found' : 'no saved password',
      iconPath: new vscode.ThemeIcon(candidate.profile.kind === 'redis' ? 'layers' : 'database'),
      candidate,
    });
  }

  let mode: 'local' | 'all' | 'none' = accepted.length <= 25 ? 'all' : 'local';
  for (;;) {
    const picker = vscode.window.createQuickPick<CandidateItem>();
    picker.title = 'Import connections';
    picker.canSelectMany = true;
    picker.matchOnDescription = true;
    picker.matchOnDetail = true;
    picker.items = items.map((item) => ({
      ...item,
      picked: item.candidate !== undefined && pick(item, mode),
    }));
    picker.placeholder = `${accepted.length} connection${accepted.length === 1 ? '' : 's'} found — ${countPicked(mode, accepted)} selected`;
    const buttons: vscode.QuickInputButton[] = [
      { iconPath: new vscode.ThemeIcon('home'), tooltip: 'Select local hosts only' },
      { iconPath: new vscode.ThemeIcon('check-all'), tooltip: 'Select all' },
      { iconPath: new vscode.ThemeIcon('clear-all'), tooltip: 'Select none' },
    ];
    picker.buttons = buttons;

    const next = await new Promise<'local' | 'all' | 'none' | CandidateItem[] | undefined>((resolve) => {
      picker.onDidTriggerButton((button) => {
        const index = buttons.indexOf(button);
        resolve(index === 0 ? 'local' : index === 1 ? 'all' : 'none');
        picker.hide();
      });
      picker.onDidAccept(() => {
        resolve([...picker.selectedItems].filter((item) => item.candidate));
        picker.hide();
      });
      picker.onDidHide(() => resolve(undefined));
      picker.show();
    });
    picker.dispose();

    if (Array.isArray(next)) return next.map((item) => item.candidate!);
    if (next === undefined) return undefined;
    mode = next;
  }
}

function pick(item: CandidateItem, mode: 'local' | 'all' | 'none'): boolean {
  if (!item.candidate) return false;
  if (mode === 'all') return true;
  if (mode === 'none') return false;
  return isLocalHost(item.candidate.profile.host);
}

function countPicked(mode: 'local' | 'all' | 'none', accepted: ImportCandidate[]): number {
  if (mode === 'all') return accepted.length;
  if (mode === 'none') return 0;
  return accepted.filter((candidate) => isLocalHost(candidate.profile.host)).length;
}

function isLocalHost(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0';
}

function describeEmpty(read: ImportResult, duplicates: number): string {
  if (duplicates > 0) return 'Every connection from that client is already in this window.';
  const reasons = [...new Set(read.skipped.map((item) => item.reason))];
  if (reasons.length > 0) return `No usable connection found (${reasons.join(', ')}).`;
  return 'No connection found in that client.';
}

function report(summary: {
  imported: number;
  withoutPassword: number;
  duplicates: number;
  skipped: ImportResult['skipped'];
  failures: string[];
}): void {
  const parts = [`Imported ${summary.imported} connection${summary.imported === 1 ? '' : 's'}.`];
  if (summary.duplicates > 0) parts.push(`${summary.duplicates} already existed.`);
  if (summary.skipped.length > 0) {
    const reasons = [...new Set(summary.skipped.map((item) => item.reason))];
    parts.push(`${summary.skipped.length} skipped (${reasons.join(', ')}).`);
  }
  if (summary.withoutPassword > 0) {
    parts.push(`${summary.withoutPassword} without a saved password — add it in the connection dialog.`);
  }
  const text = parts.join(' ');
  if (summary.failures.length > 0) {
    void vscode.window.showWarningMessage(`${text} ${summary.failures[0]}`);
    return;
  }
  void vscode.window.showInformationMessage(text);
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

function jetBrainsPaths(): string[] {
  return jetBrainsRoots().filter((root) => root.startsWith(homedir()));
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

async function readText(path: string): Promise<string> {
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

async function pickFile(title: string, extension: string): Promise<string | undefined> {
  const [file] = await pickFiles(title, extension);
  return file;
}

async function pickFiles(title: string, extension: string): Promise<string[]> {
  const picked = await vscode.window.showOpenDialog({
    title,
    canSelectMany: true,
    openLabel: 'Import',
    filters: { [extension.toUpperCase()]: [extension], 'All files': ['*'] },
  });
  return (picked ?? []).map((uri) => uri.fsPath);
}

/** Path with the home directory elided, for QuickPick descriptions. */
function shorten(path: string): string {
  const home = homedir();
  return path.startsWith(home) ? `~${path.slice(home.length)}` : path;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
