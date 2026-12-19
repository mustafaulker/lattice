import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { GitActionResult } from '@lattice/protocol';
import { batchPaths, type GitService } from './gitService';

type UndoAction = () => Promise<GitActionResult>;

/** Larger files are not copied, and then the action cannot be undone. */
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_ENTRIES = 30;

/** A file of the working tree: the object that holds its content, or that it is missing. */
interface FileState {
  kind: 'file' | 'link' | 'missing';
  sha: string;
  mode: number;
}

const MISSING: FileState = { kind: 'missing', sha: '', mode: 0 };

/**
 * Keeps what an action is about to remove, and offers to bring it back. The content goes into the
 * object database of the repository, where Git keeps unreferenced objects for two weeks.
 */
export class UndoLog {
  private readonly actions = new Map<string, UndoAction>();

  async run(token: string): Promise<GitActionResult> {
    const action = this.actions.get(token);
    if (!action) return { ok: false, message: 'This can no longer be undone.' };
    const result = await action();
    if (result.ok) this.actions.delete(token);
    return result;
  }

  private offer(result: GitActionResult, undo: UndoAction | null): GitActionResult {
    if (!undo) return result;
    const token = randomUUID();
    this.actions.set(token, undo);
    if (this.actions.size > MAX_ENTRIES) this.actions.delete(this.actions.keys().next().value!);
    return { ...result, undo: token };
  }

  /** For actions that change files and their index entries, such as a discard. */
  async files(
    git: GitService,
    paths: string[],
    action: () => Promise<GitActionResult>,
  ): Promise<GitActionResult> {
    const names = await listFiles(git, paths);
    const before = await readStates(git, names, true);
    const index = await readIndex(git, names);
    const result = await action();
    if (!before) return result;
    const after = await readStates(git, names, false);
    const changed = names.filter((name) => after && !isSame(before.get(name)!, after.get(name)!));
    const indexChanged = (await readIndex(git, names)) !== index;
    if (!after || (changed.length === 0 && !indexChanged)) return result;
    return this.offer(result, () => restoreFiles(git, names, changed, before, after, index));
  }

  /** For actions that move the branch, such as a reset or a rebase. */
  async head(
    git: GitService,
    hard: boolean,
    action: () => Promise<GitActionResult>,
  ): Promise<GitActionResult> {
    const before = await headOf(git);
    // Holds uncommitted work, also the staged part; empty when there is none.
    const work = hard ? await text(git, ['stash', 'create']) : '';
    const result = await action();
    const after = await headOf(git);
    if (!before || !after || (before === after && !work)) return result;
    return this.offer(result, async () => {
      if ((await headOf(git)) !== after) {
        return { ok: false, message: 'The branch has moved on since, so this was not undone.' };
      }
      if (!hard) {
        // Refuses to touch files with uncommitted changes.
        const back = await git.run(['reset', '--keep', before]);
        return back.code === 0 ? { ok: true } : failed(back.stderr);
      }
      if (await text(git, ['status', '--porcelain', '--untracked-files=no'])) {
        return { ok: false, message: 'Files have changed since. Commit or stash them first, then undo.' };
      }
      const back = await git.run(['reset', '--hard', before]);
      if (back.code !== 0 || !work) return back.code === 0 ? { ok: true } : failed(back.stderr);
      const applied = await git.run(['stash', 'apply', '--index', work]);
      return applied.code === 0 ? { ok: true } : failed(applied.stderr);
    });
  }

  /** For a soft or mixed reset, which moves the branch and the index but no file. */
  async index(git: GitService, action: () => Promise<GitActionResult>): Promise<GitActionResult> {
    const before = await headOf(git);
    const tree = await text(git, ['write-tree']);
    const result = await action();
    const after = await headOf(git);
    if (!before || !after || !tree || before === after) return result;
    return this.offer(result, async () => {
      if ((await headOf(git)) !== after) {
        return { ok: false, message: 'The branch has moved on since, so this was not undone.' };
      }
      const back = await git.run(['reset', '--soft', before]);
      if (back.code !== 0) return failed(back.stderr);
      const staged = await git.run(['read-tree', tree]);
      return staged.code === 0 ? { ok: true } : failed(staged.stderr);
    });
  }

  async stashDrop(
    git: GitService,
    index: number,
    action: () => Promise<GitActionResult>,
  ): Promise<GitActionResult> {
    const entry = await text(git, ['stash', 'list', '--format=%H%x00%gs', '-n', '1', `--skip=${index}`]);
    const [sha, message = ''] = entry.split('\0');
    const result = await action();
    if (!result.ok || !sha) return result;
    return this.offer(result, async () => {
      const back = await git.run(['stash', 'store', '-m', message, sha]);
      return back.code === 0 ? { ok: true } : failed(back.stderr);
    });
  }

  /** For deleted branches and tags; a branch also gets its upstream back. */
  async refs(
    git: GitService,
    names: string[],
    action: () => Promise<GitActionResult>,
  ): Promise<GitActionResult> {
    const before = await readRefs(git, names);
    const result = await action();
    const left = await readRefs(git, names);
    const deleted = [...before].filter(([name]) => !left.has(name));
    if (deleted.length === 0) return result;
    return this.offer(result, async () => {
      for (const [name, { sha, upstream }] of deleted) {
        // The empty old value makes Git refuse when the name is taken again.
        const back = await git.run(['update-ref', name, sha, '']);
        if (back.code !== 0) return failed(back.stderr);
        const branch = name.replace('refs/heads/', '');
        if (upstream) await git.run(['branch', `--set-upstream-to=${upstream}`, branch]);
      }
      return { ok: true };
    });
  }
}

function failed(stderr: string): GitActionResult {
  return { ok: false, message: stderr.trim().split('\n')[0] || 'Git could not undo this.', stderr };
}

async function text(git: GitService, args: string[]): Promise<string> {
  const result = await git.run(args);
  return result.code === 0 ? result.stdout.trim() : '';
}

function headOf(git: GitService): Promise<string> {
  return text(git, ['rev-parse', '--verify', '--quiet', 'HEAD']);
}

async function readRefs(
  git: GitService,
  names: string[],
): Promise<Map<string, { sha: string; upstream: string }>> {
  const output = await text(git, [
    'for-each-ref',
    '--format=%(refname)%00%(objectname)%00%(upstream:short)',
    ...names,
  ]);
  const rows = output.split('\n').map((line) => line.split('\0'));
  return new Map(
    rows
      .filter((row) => row[1])
      .map(([name, sha, upstream]) => [name!, { sha: sha!, upstream: upstream ?? '' }]),
  );
}

/** Every file the paths stand for: those in the index, and what an untracked folder contains. */
async function listFiles(git: GitService, paths: string[]): Promise<string[]> {
  const names = new Set(paths.filter((name) => !name.endsWith('/')));
  for (const batch of batchPaths(paths)) {
    const listed = await git.run([
      'ls-files',
      '-z',
      '--cached',
      '--others',
      '--exclude-standard',
      '--',
      ...batch,
    ]);
    for (const name of listed.stdout.split('\0')) if (name && !name.endsWith('/')) names.add(name);
  }
  return [...names];
}

/** The index entries of the files, in the form `update-index --index-info` reads. */
async function readIndex(git: GitService, names: string[]): Promise<string> {
  let lines = '';
  for (const batch of batchPaths(names)) {
    lines += (await git.run(['ls-files', '-s', '-z', '--', ...batch])).stdout;
  }
  return lines;
}

/** Reads the files and, with `keep`, stores their content. Null when one is too large to keep. */
async function readStates(
  git: GitService,
  names: string[],
  keep: boolean,
): Promise<Map<string, FileState> | null> {
  const states = new Map<string, FileState>();
  const files: string[] = [];
  for (const name of names) {
    const target = path.join(git.root, name);
    const stat = await fs.lstat(target).catch(() => null);
    if (stat?.isSymbolicLink()) {
      const sha = await hash(git, keep, ['--stdin'], Buffer.from(await fs.readlink(target)));
      states.set(name, { kind: 'link', sha: sha[0]!, mode: 0 });
    } else if (stat?.isFile()) {
      if (stat.size > MAX_FILE_BYTES) return null;
      states.set(name, { kind: 'file', sha: '', mode: stat.mode & 0o777 });
      files.push(name);
    } else states.set(name, MISSING);
  }
  // Git reads one name per line, and a quote at the start as the begin of an escaped name.
  const plain = files.filter((name) => !/^"|[\r\n]/.test(name));
  const hashes = plain.length > 0 ? await hash(git, keep, ['--stdin-paths'], plain.join('\n') + '\n') : [];
  if (hashes.length !== plain.length) return null;
  plain.forEach((name, index) => (states.get(name)!.sha = hashes[index]!));
  for (const name of files) {
    const state = states.get(name)!;
    if (!state.sha) state.sha = (await hash(git, keep, ['--', name]))[0] ?? '';
    if (!state.sha) return null;
  }
  return states;
}

async function hash(
  git: GitService,
  keep: boolean,
  args: string[],
  input?: string | Buffer,
): Promise<string[]> {
  const result = await git.run(['hash-object', ...(keep ? ['-w'] : []), '--no-filters', ...args], { input });
  return result.code === 0 ? result.stdout.trim().split('\n').filter(Boolean) : [];
}

function isSame(a: FileState, b: FileState): boolean {
  return a.kind === b.kind && a.sha === b.sha && a.mode === b.mode;
}

/** Writes the files back, except those that were edited after the action. */
async function restoreFiles(
  git: GitService,
  names: string[],
  changed: string[],
  before: Map<string, FileState>,
  after: Map<string, FileState>,
  index: string,
): Promise<GitActionResult> {
  const now = await readStates(git, names, false);
  const edited = new Set(names.filter((name) => !now || !isSame(now.get(name)!, after.get(name)!)));
  for (const name of changed) {
    if (edited.has(name)) continue;
    const target = path.join(git.root, name);
    const { kind, sha, mode } = before.get(name)!;
    if (kind === 'missing') {
      await fs.rm(target, { force: true });
      continue;
    }
    const blob = await git.run(['cat-file', 'blob', sha], { encoding: 'latin1' });
    if (blob.code !== 0) return failed(blob.stderr);
    const content = Buffer.from(blob.stdout, 'latin1');
    await fs.mkdir(path.dirname(target), { recursive: true });
    if (kind === 'link') {
      await fs.rm(target, { force: true });
      await fs.symlink(content.toString('utf8'), target);
    } else {
      await fs.writeFile(target, content);
      await fs.chmod(target, mode);
    }
  }
  const entries = index.split('\0').filter((line) => line && !edited.has(line.slice(line.indexOf('\t') + 1)));
  const removals = names.filter((name) => !edited.has(name)).map((name) => `0 ${'0'.repeat(40)}\t${name}`);
  const staged = await git.run(['update-index', '-z', '--index-info'], {
    input: [...removals, ...entries].map((line) => `${line}\0`).join(''),
  });
  if (staged.code !== 0) return failed(staged.stderr);
  if (edited.size === 0) return { ok: true };
  return {
    ok: edited.size < names.length,
    message: `Kept ${[...edited].slice(0, 3).join(', ')}${edited.size > 3 ? ' and others' : ''}, changed since.`,
  };
}
