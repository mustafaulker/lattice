import { randomUUID } from 'node:crypto';
import { promises as fs, type Stats } from 'node:fs';
import * as path from 'node:path';
import type { GitActionResult } from '@lattice/protocol';
import { batchPaths, type GitService } from './gitService';

/** More is not copied into the repository just in case. */
const MAX_TOTAL_BYTES = 1024 * 1024 * 1024;
/** Blobs are read together up to this size, and a larger one on its own. */
const BATCH_BYTES = 16 * 1024 * 1024;

const EMPTY_BLOBS = [
  'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391',
  '473a0f4c3be8a93681a267e3b1e9a7dcda1185436fe141f7749120a303721813',
];

/** The copies are for an undo in the near future, so they need not survive a power cut. */
const QUICK_WRITES = ['core.fsync=none', 'core.fsyncObjectFiles=false'];

interface FileState {
  kind: 'file' | 'link' | 'folder' | 'missing';
  /** Object with the exact content, without any filter. */
  sha: string;
  mode: number;
  size: number;
}

/** Files and their index entries at one moment, by name. Equal texts mean equal states. */
export interface Snapshot {
  files: Map<string, string>;
  /** Records as `<tag> <mode> <object> <stage>`; the tag `N` marks an intent to add. */
  index: Map<string, string>;
  states: Map<string, FileState>;
  /** Whether the content was stored, so that files can be restored. */
  kept: boolean;
  /** Why files could not be restored from here. */
  problem?: string;
}

/** `index` reads no files, `true` also stores their content. */
export async function readSnapshot(
  git: GitService,
  names: string[],
  keep: boolean | 'index',
): Promise<Snapshot> {
  const states = new Map<string, FileState>();
  const snapshot: Snapshot = { files: new Map(), index: new Map(), states, kept: keep === true };
  // Git allows any bytes in a name, which cannot be told from its decoded text any more.
  if (names.some((name) => name.includes('\uFFFD'))) {
    return { ...snapshot, problem: 'A file name is not valid text.' };
  }
  const nested = names.find((name) => name.endsWith('/'));
  if (nested) return { ...snapshot, problem: `${nested} is a repository of its own.` };
  snapshot.index = await readIndex(git, names);
  if (keep === 'index') return snapshot;

  const links = new Map<string, Buffer>();
  const folders = new Map<string, boolean>();
  for (const name of names) {
    const target = path.join(git.root, name);
    const stat = (await isBehindLink(git.root, name, folders)) ? null : await lstat(target);
    const kind = !stat
      ? 'missing'
      : stat.isSymbolicLink()
        ? 'link'
        : stat.isFile()
          ? 'file'
          : stat.isDirectory()
            ? 'folder'
            : undefined;
    if (!kind) return { ...snapshot, problem: `${name} is not a regular file.` };
    states.set(name, {
      kind,
      sha: '',
      mode: kind === 'file' ? stat!.mode & 0o777 : 0,
      size: kind === 'file' ? stat!.size : 0,
    });
    if (kind === 'link') links.set(name, await fs.readlink(target, 'buffer'));
  }
  const total = [...states.values()].reduce((sum, { size }) => sum + size, 0);
  if (keep && total > MAX_TOTAL_BYTES)
    return { ...snapshot, problem: 'The files are too large to keep a copy.' };

  const files = names.filter((name) => states.get(name)!.kind === 'file');
  // Git reads one name per line, and a quote at the start as the begin of an escaped name.
  const plain = files.filter((name) => !/^"|[\r\n]/.test(name));
  const hashes = plain.length ? await hash(git, keep, ['--stdin-paths'], `${plain.join('\n')}\n`) : [];
  if (hashes.length === plain.length) plain.forEach((name, at) => (states.get(name)!.sha = hashes[at]!));
  for (const name of files) {
    const state = states.get(name)!;
    state.sha ||= (await hash(git, keep, ['--', name]))[0] ?? '';
    if (!state.sha) return { ...snapshot, problem: `${name} cannot be read.` };
  }
  for (const [name, target] of links) {
    states.get(name)!.sha = (await hash(git, keep, ['--stdin'], target))[0] ?? '';
  }
  for (const [name, { kind, mode, sha }] of states) snapshot.files.set(name, `${kind} ${mode} ${sha}`);
  return snapshot;
}

async function readIndex(git: GitService, names: string[]): Promise<Map<string, string>> {
  const records = new Map(names.map((name) => [name, [] as string[]]));
  const maybeIntents: string[] = [];
  for (const batch of batchPaths(names)) {
    const listed = await git.run(['ls-files', '-s', '-v', '-z', '--', ...batch], { timeout: 0 });
    for (const line of listed.stdout.split('\0')) {
      const tab = line.indexOf('\t');
      const name = line.slice(tab + 1);
      if (tab === -1 || !records.has(name)) continue;
      records.get(name)!.push(line.slice(0, tab));
      if (EMPTY_BLOBS.includes(line.split(' ')[2]!)) maybeIntents.push(name);
    }
  }
  for (const batch of batchPaths(maybeIntents)) {
    const added = await git.run(['diff-files', '--name-only', '-z', '--diff-filter=A', '--', ...batch]);
    for (const name of added.stdout.split('\0')) {
      const list = records.get(name);
      if (list)
        records.set(
          name,
          list.map((record) => `N${record.slice(1)}`),
        );
    }
  }
  return new Map([...records].map(([name, list]) => [name, list.join('\0')]));
}

async function hash(
  git: GitService,
  keep: boolean,
  args: string[],
  input?: string | Buffer,
): Promise<string[]> {
  const result = await git.run(['hash-object', ...(keep ? ['-w'] : []), '--no-filters', ...args], {
    input,
    timeout: 0,
    config: QUICK_WRITES,
  });
  return result.code === 0 ? result.stdout.trim().split('\n').filter(Boolean) : [];
}

/** Puts index entries back, with their flags and the stages of a conflict. */
export async function restoreIndex(
  git: GitService,
  names: string[],
  { index }: Snapshot,
): Promise<GitActionResult> {
  if (names.length === 0) return { ok: true };
  const zeros = '0'.repeat((await hash(git, false, ['--stdin'], ''))[0]?.length ?? 40);
  let input = '';
  const marked = { skip: [] as string[], assume: [] as string[] };
  for (const name of names) {
    input += `0 ${zeros}\t${name}\0`;
    for (const record of index.get(name)?.split('\0').filter(Boolean) ?? []) {
      const tag = record[0]!;
      // Needs the file, see `restoreIntents`.
      if (tag === 'N') continue;
      input += `${record.slice(2)}\t${name}\0`;
      if (tag.toLowerCase() === 's') marked.skip.push(name);
      if (tag !== tag.toUpperCase()) marked.assume.push(name);
    }
  }
  const steps: { args: string[]; input: string }[] = [
    { args: ['-z', '--index-info'], input },
    ...(marked.skip.length
      ? [{ args: ['--skip-worktree', '-z', '--stdin'], input: marked.skip.join('\0') }]
      : []),
    ...(marked.assume.length
      ? [{ args: ['--assume-unchanged', '-z', '--stdin'], input: marked.assume.join('\0') }]
      : []),
  ];
  for (const step of steps) {
    const result = await git.run(['update-index', ...step.args], { input: step.input, timeout: 0 });
    if (result.code !== 0) return failed(result.stderr);
  }
  return { ok: true };
}

/** Files that were announced with `git add -N`; they have to exist again first. */
export async function restoreIntents(git: GitService, names: string[], { index }: Snapshot): Promise<void> {
  const intents = names.filter((name) => index.get(name)?.startsWith('N'));
  for (const batch of batchPaths(intents)) await git.run(['add', '-N', '-f', '--', ...batch]);
}

/** Writes files back exactly as they were. */
export async function restoreFiles(
  git: GitService,
  names: string[],
  { states }: Snapshot,
): Promise<GitActionResult> {
  const wanted = names.map((name) => ({ name, target: path.join(git.root, name), ...states.get(name)! }));
  const files = wanted.filter(({ kind }) => kind === 'file' || kind === 'link');
  try {
    // First what did not exist, because it may stand where a folder or file has to go.
    for (const { name, target, kind } of [...wanted].sort((a, b) => a.name.length - b.name.length)) {
      if ((kind !== 'missing' && kind !== 'folder') || (await isBehindLink(git.root, name))) continue;
      const stat = await lstat(target);
      if (stat && !stat.isDirectory()) await fs.unlink(target);
    }
    for (const { name, target } of files) {
      if (await isBehindLink(git.root, name)) {
        return { ok: false, message: `${name} is behind a symbolic link now, so it was not restored.` };
      }
      if ((await lstat(target))?.isDirectory()) await removeEmptyFolders(target);
    }
    for (const group of groupBySize(files)) {
      if (group.length === 1 && group[0]!.size > BATCH_BYTES) {
        const { target, sha, mode } = group[0]!;
        await replace(target, mode, async (part) => {
          const result = await git.runToFile(['cat-file', 'blob', sha], part);
          if (result.code !== 0) throw new Error(result.stderr);
        });
        continue;
      }
      const contents = await readBlobs(
        git,
        group.map(({ sha }) => sha),
      );
      for (const [at, { target, kind, mode }] of group.entries()) {
        const content = contents[at]!;
        if (kind === 'link') {
          await fs.mkdir(path.dirname(target), { recursive: true });
          await fs.rm(target, { force: true });
          await fs.symlink(content, target);
        } else await replace(target, mode, (part) => fs.writeFile(part, content));
      }
    }
    return { ok: true };
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
}

/** Writes next to the file and then takes its place, so it is never half written or followed as a link. */
async function replace(target: string, mode: number, write: (part: string) => Promise<void>): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const part = path.join(path.dirname(target), `.lattice-${randomUUID()}`);
  try {
    await write(part);
    await fs.chmod(part, mode);
    await fs.rename(part, target);
  } catch (error) {
    await fs.rm(part, { force: true });
    throw error;
  }
}

async function readBlobs(git: GitService, shas: string[]): Promise<Buffer[]> {
  const result = await git.run(['cat-file', '--batch'], {
    input: `${shas.join('\n')}\n`,
    encoding: 'latin1',
    timeout: 0,
  });
  if (result.code !== 0) throw new Error(result.stderr);
  const contents: Buffer[] = [];
  let at = 0;
  for (const sha of shas) {
    const end = result.stdout.indexOf('\n', at);
    const size = Number(/^\S+ blob (\d+)$/.exec(result.stdout.slice(at, end))?.[1] ?? NaN);
    if (!Number.isFinite(size)) throw new Error(`The copy ${sha} is gone.`);
    contents.push(Buffer.from(result.stdout.slice(end + 1, end + 1 + size), 'latin1'));
    at = end + 1 + size + 1;
  }
  return contents;
}

function groupBySize<T extends { size: number }>(files: T[]): T[][] {
  const groups: T[][] = [];
  let size = Infinity;
  for (const file of files) {
    if (size + file.size > BATCH_BYTES) {
      groups.push([]);
      size = 0;
    }
    groups.at(-1)!.push(file);
    size += file.size;
  }
  return groups;
}

/** Whether a folder of the path is a symbolic link, which may lead anywhere. Git never follows one. */
async function isBehindLink(
  root: string,
  name: string,
  known = new Map<string, boolean>(),
): Promise<boolean> {
  const parent = path.posix.dirname(name);
  if (parent === '.') return false;
  let result = known.get(parent);
  if (result === undefined) {
    result =
      (await isBehindLink(root, parent, known)) || !!(await lstat(path.join(root, parent)))?.isSymbolicLink();
    known.set(parent, result);
  }
  return result;
}

async function removeEmptyFolders(folder: string): Promise<void> {
  for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
    if (entry.isDirectory()) await removeEmptyFolders(path.join(folder, entry.name));
  }
  // Fails when something is left in it, and then the file is not restored either.
  await fs.rmdir(folder);
}

function lstat(target: string): Promise<Stats | null> {
  return fs.lstat(target).catch(() => null);
}

function failed(stderr: string): GitActionResult {
  return { ok: false, message: stderr.trim().split('\n')[0] || 'Git could not undo this.', stderr };
}
