import { randomUUID } from 'node:crypto';
import { promises as fs, type Stats } from 'node:fs';
import * as path from 'node:path';
import type { GitActionResult } from '@lattice/protocol';
import { batchPaths, type GitService } from './gitService';
import { readSnapshot, restoreFiles, restoreIndex, restoreIntents, type Snapshot } from './snapshot';

type UndoAction = () => Promise<GitActionResult>;
type Action = () => Promise<GitActionResult>;

const MAX_ENTRIES = 30;
const CANCELLED: GitActionResult = { ok: false, message: 'Cancelled.' };
const MOVED: GitActionResult = {
  ok: false,
  message: 'The branch has moved on since, so this was not undone.',
};

/** What Git remembers about a merge or cherry-pick in progress; a hard reset and an abort delete it. */
const OPERATION_FILES = [
  'MERGE_HEAD',
  'MERGE_MODE',
  'MERGE_MSG',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'SQUASH_MSG',
];

/**
 * Keeps what an action is about to remove, and offers to bring it back. The content goes into the
 * object database of the repository, where Git keeps unreferenced objects for two weeks.
 *
 * An undo only touches what is still as the action left it. It can be run again after a failure.
 */
export class UndoLog {
  private readonly actions = new Map<string, UndoAction>();

  /** `confirmLoss` asks whether to go on although the action could not be undone. */
  constructor(private readonly confirmLoss: (reason: string) => Promise<boolean>) {}

  async run(token: string): Promise<GitActionResult> {
    const action = this.actions.get(token);
    if (!action) return { ok: false, message: 'This can no longer be undone.' };
    const result = await action();
    if (!result.ok) return { ...result, undo: token };
    this.actions.delete(token);
    return result;
  }

  private offer(result: GitActionResult, undo: UndoAction): GitActionResult {
    const token = randomUUID();
    this.actions.set(token, undo);
    if (this.actions.size > MAX_ENTRIES) this.actions.delete(this.actions.keys().next().value!);
    return { ...result, undo: token };
  }

  /** For actions that change files and their index entries, such as a discard. */
  async files(git: GitService, paths: string[], action: Action): Promise<GitActionResult> {
    const names = await listFiles(git, paths);
    const before = await readSnapshot(git, names, true);
    if (before.problem) return (await this.confirmLoss(before.problem)) ? action() : CANCELLED;
    const result = await action();
    const after = await readSnapshot(git, names, false);
    if (after.problem || !isChanged(before, after, names)) return result;
    return this.offer(result, () => restoreChanged(git, before, after));
  }

  /** For a hard reset, and for aborting a merge (`target` is then HEAD). */
  async hard(git: GitService, target: string, action: Action): Promise<GitActionResult> {
    const start = await position(git);
    const names = [...(await dirtyFiles(git)), ...(await overwrittenFiles(git, target))];
    const before = await readSnapshot(git, names, true);
    if (before.problem) return (await this.confirmLoss(before.problem)) ? action() : CANCELLED;
    const operation = await readOperation(git);
    const result = await action();
    const end = await position(git);
    const after = await readSnapshot(git, names, false);
    if (!start.head || start.branch !== end.branch || after.problem) return result;
    if (start.head === end.head && !isChanged(before, after, names)) return result;
    return this.offer(result, async () => {
      const moved = await moveBack(git, start, end, before, after);
      if (!moved.ok) return moved;
      await writeOperation(git, operation);
      return moved;
    });
  }

  /** For actions that write history again, such as a rebase. Staged changes stay staged. */
  async history(git: GitService, action: Action): Promise<GitActionResult> {
    const start = await position(git);
    const names = await dirtyFiles(git);
    const before = await readSnapshot(git, names, true);
    if (before.problem) return (await this.confirmLoss(before.problem)) ? action() : CANCELLED;
    const result = await action();
    const end = await position(git);
    // A rebase that stopped is taken back with Abort.
    if (!start.head || start.branch !== end.branch) return result;
    await restage(git, start.head, before);
    const after = await readSnapshot(git, names, true);
    if (after.problem || (start.head === end.head && !isChanged(before, after, names))) return result;
    return this.offer(result, () => moveBack(git, start, end, before, after));
  }

  /** For a soft or mixed reset, which moves the branch and perhaps the index, but no file. */
  async index(
    git: GitService,
    target: string,
    mode: 'soft' | 'mixed',
    action: Action,
  ): Promise<GitActionResult> {
    const start = await position(git);
    const names = new Set<string>();
    if (mode === 'mixed') {
      for (const range of [
        ['--cached', 'HEAD'],
        [target, 'HEAD'],
      ]) {
        for (const name of await changedFiles(git, range)) names.add(name);
      }
    }
    const before = await readSnapshot(git, [...names], 'index');
    const result = await action();
    const end = await position(git);
    const after = await readSnapshot(git, [...names], 'index');
    if (!start.head || start.branch !== end.branch || before.problem) return result;
    if (start.head === end.head && !isChanged(before, after, [...names])) return result;
    return this.offer(result, async () => {
      const moved = await movePointer(git, start, end);
      if (!moved.ok) return moved;
      const now = await readSnapshot(git, [...names], 'index');
      const entries = [...names].filter(
        (name) =>
          before.index.get(name) !== after.index.get(name) && now.index.get(name) === after.index.get(name),
      );
      return restoreIndex(git, entries, before);
    });
  }

  async stashDrop(git: GitService, sha: string, action: Action): Promise<GitActionResult> {
    const message = await text(git, ['log', '-1', '--format=%B', sha]);
    const result = await action();
    if (!result.ok) return result;
    return this.offer(result, () => git_(git, ['stash', 'store', '-m', message, sha]));
  }

  /** For deleted branches and tags; a branch also gets its upstream back. */
  async refs(git: GitService, names: string[], action: Action): Promise<GitActionResult> {
    const before = await readRefs(git, names);
    const result = await action();
    const left = await readRefs(git, names);
    const deleted = [...before].filter(([name]) => !left.has(name));
    if (deleted.length === 0) return result;
    return this.offer(result, async () => {
      for (const [name, { sha, upstream }] of deleted) {
        if ((await text(git, ['rev-parse', '--verify', '--quiet', name])) === sha) continue;
        // The empty old value makes Git refuse when the name is taken again.
        const back = await git_(git, ['update-ref', name, sha, '']);
        if (!back.ok) return back;
        const branch = name.replace('refs/heads/', '');
        if (upstream) await git.run(['branch', `--set-upstream-to=${upstream}`, branch]);
      }
      return { ok: true };
    });
  }
}

interface Position {
  head: string;
  /** Full name of the branch; empty when HEAD is detached. */
  branch: string;
}

async function position(git: GitService): Promise<Position> {
  return {
    head: await text(git, ['rev-parse', '--verify', '--quiet', 'HEAD']),
    branch: await text(git, ['symbolic-ref', '--quiet', 'HEAD']),
  };
}

function isChanged(before: Snapshot, after: Snapshot, names: string[]): boolean {
  return names.some(
    (name) =>
      before.files.get(name) !== after.files.get(name) || before.index.get(name) !== after.index.get(name),
  );
}

/** Restores files and index entries, except those that are no longer as the action left them. */
async function restoreChanged(git: GitService, before: Snapshot, after: Snapshot): Promise<GitActionResult> {
  const names = [...before.files.keys()];
  const now = await readSnapshot(git, names, false);
  const kept = new Set<string>();
  const pick = (part: 'files' | 'index') =>
    names.filter((name) => {
      const wanted = before[part].get(name);
      const current = now[part].get(name);
      if (wanted === after[part].get(name) || wanted === current) return false;
      if (current === after[part].get(name)) return true;
      kept.add(name);
      return false;
    });
  // The index first: when it is locked, nothing has changed yet.
  const entries = pick('index');
  const files = pick('files');
  const staged = await restoreIndex(git, entries, before);
  if (!staged.ok) return staged;
  const written = await restoreFiles(git, files, before);
  if (!written.ok) return written;
  await restoreIntents(git, entries, before);
  return kept.size === 0 ? { ok: true } : { ok: false, message: `Kept ${listNames(kept)}, changed since.` };
}

/** Moves the branch back, as long as it is where the action left it. */
async function movePointer(git: GitService, start: Position, end: Position): Promise<GitActionResult> {
  const now = await position(git);
  if (now.branch !== start.branch) {
    const name = start.branch.replace('refs/heads/', '');
    return { ok: false, message: name ? `Switch to ${name} first, then undo.` : MOVED.message };
  }
  if (now.head === start.head) return { ok: true };
  if (now.head !== end.head) return MOVED;
  return git_(git, ['update-ref', '-m', 'undo', 'HEAD', start.head, end.head]);
}

/** Moves the branch, the index and the files back, and returns uncommitted changes to their place. */
async function moveBack(
  git: GitService,
  start: Position,
  end: Position,
  before: Snapshot,
  after: Snapshot,
): Promise<GitActionResult> {
  const now = await position(git);
  if (now.branch !== start.branch || (now.head !== end.head && now.head !== start.head)) {
    return movePointer(git, start, end);
  }
  const names = [...before.files.keys()];
  if (now.head === end.head && start.head !== end.head) {
    const current = await readSnapshot(git, names, false);
    const isLeft = (name: string) =>
      (['files', 'index'] as const).every(
        (part) =>
          current[part].get(name) === after[part].get(name) ||
          current[part].get(name) === before[part].get(name),
      );
    const edited = names.filter((name) => isChanged(before, after, [name]) && !isLeft(name));
    if (edited.length > 0) {
      return { ok: false, message: `${listNames(edited)} changed since, so this was not undone.` };
    }
    await git.run(['update-index', '-q', '--refresh']);
    // Like a checkout: it keeps staged and unstaged changes in other files, or refuses as a whole.
    const merge = ['read-tree', '-m', '-u', end.head, start.head];
    let merged = await git_(git, merge);
    const movable = names.filter(isLeft);
    if (!merged.ok && after.kept && movable.length > 0) {
      // Uncommitted changes are in the way. They are in the snapshot, so they can step aside.
      const cleaned = await toCommit(git, movable, end.head);
      if (cleaned.ok) merged = await git_(git, merge);
      if (!merged.ok) {
        await restoreIndex(git, movable, after);
        await restoreFiles(git, movable, after);
        await restoreIntents(git, movable, after);
      }
    }
    if (!merged.ok)
      return { ...merged, message: 'Files that changed since are in the way. Nothing was undone.' };
    const moved = await movePointer(git, start, end);
    if (!moved.ok) return moved;
    after = await readSnapshot(git, names, false);
  }
  return restoreChanged(git, before, after);
}

/** Puts files and their index entries in the state of a commit. */
async function toCommit(git: GitService, names: string[], commit: string): Promise<GitActionResult> {
  for (const batch of batchPaths(names)) {
    const result = await git_(git, ['reset', '--quiet', commit, '--', ...batch]);
    if (!result.ok) return result;
  }
  const tracked = new Set(await listed(git, ['ls-files', '-z'], names));
  for (const name of names) {
    if (!tracked.has(name)) await fs.rm(path.join(git.root, name), { force: true });
  }
  for (const batch of batchPaths([...tracked])) {
    const result = await git_(git, ['checkout', '--quiet', '--', ...batch]);
    if (!result.ok) return result;
  }
  return { ok: true };
}

/**
 * `--autostash` brings uncommitted changes back unstaged. Files that are the same in the new history
 * get their staged version again.
 */
async function restage(git: GitService, head: string, before: Snapshot): Promise<void> {
  const names = [...before.files.keys()];
  const now = await readSnapshot(git, names, false);
  const lost = names.filter(
    (name) =>
      before.index.get(name) !== now.index.get(name) && before.files.get(name) === now.files.get(name),
  );
  if (lost.length === 0) return;
  const moved = new Set(await changedFiles(git, [head, 'HEAD']));
  await restoreIndex(
    git,
    lost.filter((name) => !moved.has(name)),
    before,
  );
}

/** Tracked files with uncommitted changes. */
async function dirtyFiles(git: GitService): Promise<string[]> {
  const unstaged = await changedFiles(git, ['HEAD']);
  return [...new Set([...unstaged, ...(await changedFiles(git, ['--cached', 'HEAD']))])];
}

/** Untracked files that a hard reset replaces, because the target commit tracks their names. */
async function overwrittenFiles(git: GitService, target: string): Promise<string[]> {
  const found = new Set<string>();
  const inspect = async (name: string): Promise<Stats | null> =>
    fs.lstat(path.join(git.root, name)).catch(() => null);
  const folders = new Map<string, boolean>();
  for (const name of await changedFiles(git, ['--diff-filter=A', 'HEAD', target])) {
    // A file may also stand where the commit has a folder, and the other way round.
    for (let parent = path.posix.dirname(name); parent !== '.'; parent = path.posix.dirname(parent)) {
      if (folders.has(parent)) break;
      const stat = await inspect(parent);
      folders.set(parent, !!stat?.isDirectory());
      if (stat && !stat.isDirectory()) found.add(parent);
    }
    const stat = await inspect(name);
    if (stat?.isDirectory()) {
      for (const inner of await listed(git, ['ls-files', '-z', '--others'], [name])) found.add(inner);
    } else if (stat) found.add(name);
  }
  return [...found];
}

async function changedFiles(git: GitService, range: string[]): Promise<string[]> {
  const result = await git.run(
    ['diff', '--name-only', '-z', '--no-renames', '--no-ext-diff', ...range, '--'],
    {
      timeout: 0,
    },
  );
  return result.stdout.split('\0').filter(Boolean);
}

/** Every file the paths stand for: those in the index, and what an untracked folder contains. */
async function listFiles(git: GitService, paths: string[]): Promise<string[]> {
  const names = new Set(paths.filter((name) => !name.endsWith('/')));
  const command = ['ls-files', '-z', '--cached', '--others', '--exclude-standard'];
  for (const name of await listed(git, command, paths)) if (!name.endsWith('/')) names.add(name);
  return [...names];
}

async function listed(git: GitService, command: string[], paths: string[]): Promise<string[]> {
  const names: string[] = [];
  for (const batch of batchPaths(paths)) {
    const result = await git.run([...command, '--', ...batch], { timeout: 0 });
    names.push(...result.stdout.split('\0').filter(Boolean));
  }
  return names;
}

async function readOperation(git: GitService): Promise<Map<string, Buffer>> {
  const folder = await text(git, ['rev-parse', '--absolute-git-dir']);
  const files = new Map<string, Buffer>();
  for (const name of OPERATION_FILES) {
    const content = await fs.readFile(path.join(folder, name)).catch(() => null);
    if (content) files.set(path.join(folder, name), content);
  }
  return files;
}

async function writeOperation(git: GitService, files: Map<string, Buffer>): Promise<void> {
  const current = await readOperation(git);
  // Another operation may have started since.
  if ([...current.keys()].some((name) => name.endsWith('_HEAD'))) return;
  for (const [name, content] of files) await fs.writeFile(name, content);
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

async function text(git: GitService, args: string[]): Promise<string> {
  const result = await git.run(args);
  return result.code === 0 ? result.stdout.trim() : '';
}

async function git_(git: GitService, args: string[]): Promise<GitActionResult> {
  const { code, stderr } = await git.run(args, { timeout: 0 });
  if (code === 0) return { ok: true };
  return { ok: false, message: stderr.trim().split('\n')[0] || 'Git could not undo this.', stderr };
}

function listNames(names: Iterable<string>): string {
  const all = [...names];
  return `${all.slice(0, 3).join(', ')}${all.length > 3 ? ` and ${all.length - 3} more` : ''}`;
}
