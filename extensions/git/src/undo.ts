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

/** What Git remembers about a merge or cherry-pick in progress; a reset and an abort delete it. */
const OPERATION_FILES = ['MERGE_HEAD', 'MERGE_MODE', 'MERGE_MSG', 'SQUASH_MSG'];
/** Refs of the operation; the last one holds changes that were set aside for a merge. */
const OPERATION_REFS = ['CHERRY_PICK_HEAD', 'REVERT_HEAD', 'MERGE_AUTOSTASH'];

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
    const listed = await listFiles(git, paths);
    const names = union(listed, await inTheWay(git, listed));
    const before = await readSnapshot(git, names, true);
    if (before.problem) return (await this.confirmLoss(before.problem)) ? action() : CANCELLED;
    const result = await action();
    const after = await readSnapshot(git, names, false);
    if (after.problem || !isChanged(before, after, names)) return result;
    return this.offer(result, () => restoreChanged(git, { before, after, names }));
  }

  /** For a hard reset, and for aborting a merge (`target` is then HEAD). */
  async hard(git: GitService, target: string, action: Action): Promise<GitActionResult> {
    const start = await position(git);
    const dirty = await dirtyFiles(git);
    const added = await changedFiles(git, ['--diff-filter=A', 'HEAD', target]);
    const names = union(dirty, await flaggedFiles(git), await inTheWay(git, union(dirty, added)));
    const before = await readSnapshot(git, names, true);
    if (before.problem) return (await this.confirmLoss(before.problem)) ? action() : CANCELLED;
    return this.moved(git, start, before, await action());
  }

  /**
   * For actions that write history again. Staged changes stay staged. `ranges` select the commits
   * that a rebase writes again, and `target` is the commit of a reset.
   */
  async history(
    git: GitService,
    { ranges = [], target }: { ranges?: string[][]; target?: string },
    action: Action,
  ): Promise<GitActionResult> {
    const start = await position(git);
    const dirty = await dirtyFiles(git);
    const flagged = await flaggedFiles(git);
    const written = target ? await changedFiles(git, ['--diff-filter=A', 'HEAD', target]) : [];
    for (const range of ranges) written.push(...(await removedFiles(git, range)));
    // A rebase sets uncommitted changes aside, which writes their files too.
    if (ranges.length > 0) written.push(...dirty);
    // Git replaces ignored files without a word, and it may stop halfway through a rebase.
    const found = await inTheWay(git, written);
    const tracked = new Set(await listed(git, ['ls-files', '-z'], found));
    const lost = found.filter((name) => !tracked.has(name));
    if (lost.length > 0) {
      return { ok: false, message: `Git would overwrite ${listNames(lost)}. Move it away first.` };
    }
    const names = union(dirty, flagged);
    const before = await readSnapshot(git, names, true);
    if (before.problem) return (await this.confirmLoss(before.problem)) ? action() : CANCELLED;
    const result = await action();
    if (start.head) await restage(git, start.head, before, new Set(flagged));
    // A rebase that stopped is taken back with Abort.
    return this.moved(git, start, before, result);
  }

  /** Offers the undo of an action that moved the branch, the index and files. */
  private async moved(
    git: GitService,
    start: Position,
    before: Snapshot,
    result: GitActionResult,
  ): Promise<GitActionResult> {
    const names = [...before.files.keys()];
    const end = await position(git);
    const after = await readSnapshot(git, names, true);
    if (!start.head || start.branch !== end.branch || after.problem) return result;
    if (isSamePosition(start, end) && !isChanged(before, after, names)) return result;
    const change = { before, after, names };
    return this.offer(result, () => moveBack(git, start, end, change));
  }

  /** For a soft or mixed reset, which moves the branch and perhaps the index, but no file. */
  async index(
    git: GitService,
    target: string,
    mode: 'soft' | 'mixed',
    action: Action,
  ): Promise<GitActionResult> {
    const start = await position(git);
    const names =
      mode === 'mixed'
        ? union(
            await changedFiles(git, ['--cached', '--ita-visible-in-index', 'HEAD']),
            await changedFiles(git, [target, 'HEAD']),
          )
        : [];
    const before = await readSnapshot(git, names, 'index');
    const result = await action();
    const end = await position(git);
    const after = await readSnapshot(git, names, 'index');
    if (!start.head || start.branch !== end.branch || before.problem) return result;
    if (isSamePosition(start, end) && !isChanged(before, after, names)) return result;
    return this.offer(result, async () => {
      const at = await position(git);
      const refused = refusal(at, start, end);
      if (refused) return refused;
      const moved = at.head === start.head ? { ok: true } : await movePointer(git, start, end);
      if (!moved.ok) return moved;
      const now = await readSnapshot(git, names, 'index');
      const entries = names.filter(
        (name) =>
          before.index.get(name) !== after.index.get(name) && now.index.get(name) === after.index.get(name),
      );
      const restored = await restoreIndex(git, entries, before);
      if (restored.ok) await restoreIntents(git, entries, before);
      return restored.ok ? writeOperation(git, start.operation) : restored;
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
  /** Full name of the branch, `rebase` during one, or empty when HEAD is detached. */
  branch: string;
  operation: Operation;
}

/** The merge or cherry-pick in progress. */
interface Operation {
  files: Map<string, Buffer>;
  refs: Map<string, string>;
}

/** What an action changed, and which of it an undo still has to bring back. */
interface Change {
  before: Snapshot;
  after: Snapshot;
  names: string[];
}

/** Whether something was left out because it has changed since. */
type Restored = GitActionResult & { kept?: boolean };

async function position(git: GitService): Promise<Position> {
  const head = await text(git, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  const branch = await text(git, ['symbolic-ref', '--quiet', 'HEAD']);
  const isRebase = !branch && (await git.getState()).operation === 'rebase';
  return { head, branch: isRebase ? 'rebase' : branch, operation: await readOperation(git) };
}

function isSamePosition(one: Position, other: Position): boolean {
  return one.head === other.head && isSameOperation(one.operation, other.operation);
}

function isChanged(before: Snapshot, after: Snapshot, names: string[]): boolean {
  return names.some(
    (name) =>
      before.files.get(name) !== after.files.get(name) || before.index.get(name) !== after.index.get(name),
  );
}

/** Restores files and index entries, except those that are no longer as the action left them. */
async function restoreChanged(git: GitService, { before, after, names }: Change): Promise<Restored> {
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
  let entries = pick('index');
  let files = pick('files');
  // A newer file may also stand where a folder has to go, and the other way round.
  const restorable = new Set(files);
  const others = (await inTheWay(git, files)).filter((name) => !restorable.has(name));
  if (others.length > 0) {
    const isFree = (name: string) =>
      !others.some((other) => other.startsWith(`${name}/`) || name.startsWith(`${other}/`));
    for (const name of files) if (!isFree(name)) kept.add(name);
    entries = entries.filter(isFree);
    files = files.filter(isFree);
  }
  // The index first: when it is locked, nothing has changed yet.
  const staged = await restoreIndex(git, entries, before);
  if (!staged.ok) return staged;
  const written = await restoreFiles(git, files, before);
  if (!written.ok) return written;
  await restoreIntents(git, entries, before);
  if (kept.size === 0) return { ok: true };
  return { ok: false, message: `Kept ${listNames(kept)}, changed since.`, kept: true };
}

/** Why the branch cannot move back: it is not where the action left it. */
function refusal(now: Position, start: Position, end: Position): GitActionResult | undefined {
  if (now.branch !== start.branch) {
    const name = /^refs\/heads\/(.+)/.exec(start.branch)?.[1];
    return name ? { ok: false, message: `Switch to ${name} first, then undo.` } : MOVED;
  }
  // Another merge may have started since.
  const { files, refs } = now.operation;
  const isKnown = [start, end].some(({ operation }) => isSameOperation(now.operation, operation));
  if ((refs.size > 0 || files.has('MERGE_HEAD')) && !isKnown) {
    return { ok: false, message: 'Finish the operation in progress first, then undo.' };
  }
  return now.head === start.head || now.head === end.head ? undefined : MOVED;
}

async function movePointer(git: GitService, start: Position, end: Position): Promise<GitActionResult> {
  return git_(git, ['update-ref', '-m', 'undo', 'HEAD', start.head, end.head]);
}

/** Moves the branch, the index and the files back, and returns uncommitted changes to their place. */
async function moveBack(
  git: GitService,
  start: Position,
  end: Position,
  change: Change,
): Promise<GitActionResult> {
  const now = await position(git);
  const refused = refusal(now, start, end);
  if (refused) return refused;
  if (now.head !== start.head) {
    const files = await moveFiles(git, start, end, change);
    if (!files.ok) return files;
    const moved = await movePointer(git, start, end);
    if (!moved.ok) return moved;
    change.after = await readSnapshot(git, change.names, false);
  }
  const { kept, ...restored } = await restoreChanged(git, change);
  if (restored.ok || kept) await writeOperation(git, start.operation);
  return restored;
}

/** Moves the index and the files between the two commits, or changes nothing. */
async function moveFiles(
  git: GitService,
  start: Position,
  end: Position,
  change: Change,
): Promise<GitActionResult> {
  const { before, after, names } = change;
  const current = await readSnapshot(git, names, false);
  const isLeft = (name: string) =>
    (['files', 'index'] as const).every(
      (part) =>
        current[part].get(name) === after[part].get(name) ||
        current[part].get(name) === before[part].get(name),
    );
  const movable = names.filter(isLeft);
  const known = new Set(movable);
  const newer = async (written: string[]) =>
    unsaved(
      git,
      (await inTheWay(git, written)).filter((name) => !known.has(name)),
    );
  const edited = union(
    names.filter((name) => isChanged(before, after, [name]) && !known.has(name)),
    // Git would replace ignored files here without a word.
    await newer(await changedFiles(git, ['--diff-filter=A', end.head, start.head])),
  );
  if (edited.length > 0) {
    return { ok: false, message: `${listNames(edited)} changed since, so this was not undone.` };
  }
  await git.run(['update-index', '-q', '--refresh']);
  // Like a checkout: it keeps staged and unstaged changes in other files, or refuses as a whole.
  const merge = ['read-tree', '-m', '-u', end.head, start.head];
  let merged = await git_(git, merge);
  if (!merged.ok && movable.length > 0 && (await newer(movable)).length === 0) {
    // Uncommitted changes are in the way. They are in the snapshot, so they can step aside.
    const aside = await readSnapshot(git, movable, true);
    if (aside.problem) return { ok: false, message: aside.problem };
    const cleaned = await toCommit(git, aside, end.head);
    if (cleaned.ok) merged = await git_(git, merge);
    if (!merged.ok) {
      await restoreIndex(git, movable, aside);
      await restoreFiles(git, movable, aside);
      await restoreIntents(git, movable, aside);
    }
  }
  if (!merged.ok) {
    return { ...merged, message: 'Files that changed since are in the way. Nothing was undone.' };
  }
  // The others were edited since, and Git has kept them.
  change.names = movable;
  return { ok: true };
}

/** Puts files and their index entries in the state of a commit. */
async function toCommit(git: GitService, { states }: Snapshot, commit: string): Promise<GitActionResult> {
  const names = [...states.keys()];
  for (const batch of batchPaths(names)) {
    const result = await git_(git, ['reset', '--quiet', commit, '--', ...batch]);
    if (!result.ok) return result;
  }
  const tracked = new Set(await listed(git, ['ls-files', '-z'], names));
  for (const [name, { kind }] of states) {
    if (tracked.has(name) || (kind !== 'file' && kind !== 'link')) continue;
    try {
      await fs.rm(path.join(git.root, name), { force: true });
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }
  for (const batch of batchPaths([...tracked])) {
    const result = await git_(git, ['checkout', '--quiet', '--', ...batch]);
    if (!result.ok) return result;
  }
  return { ok: true };
}

/**
 * `--autostash` brings uncommitted changes back unstaged, and not at all in files that Git was told
 * to overlook. Files that are the same in the new history get their state again.
 */
async function restage(git: GitService, head: string, before: Snapshot, flagged: Set<string>): Promise<void> {
  const names = [...before.files.keys()];
  const now = await readSnapshot(git, names, false);
  const lost = names.filter((name) =>
    flagged.has(name)
      ? isChanged(before, now, [name])
      : before.index.get(name) !== now.index.get(name) && before.files.get(name) === now.files.get(name),
  );
  if (lost.length === 0) return;
  const moved = new Set(await changedFiles(git, [head, 'HEAD']));
  const same = lost.filter((name) => !moved.has(name));
  await restoreIndex(git, same, before);
  await restoreFiles(
    git,
    same.filter((name) => flagged.has(name)),
    before,
  );
}

/** Tracked files with uncommitted changes. */
async function dirtyFiles(git: GitService): Promise<string[]> {
  return union(await changedFiles(git, ['HEAD']), await changedFiles(git, ['--cached', 'HEAD']));
}

/** Files that Git was told to overlook (`--assume-unchanged`, `--skip-worktree`). */
async function flaggedFiles(git: GitService): Promise<string[]> {
  const result = await git.run(['ls-files', '-v', '-z'], { timeout: 0 });
  const lines = result.stdout.split('\0').filter((line) => /^[a-zS] /.test(line));
  return lines.map((line) => line.slice(2));
}

/** Files that a commit of the range removes, so an older commit has them although HEAD does not. */
async function removedFiles(git: GitService, range: string[]): Promise<string[]> {
  const command = ['log', '--format=', '--name-only', '-z', '--no-renames', '--no-ext-diff'];
  const result = await git.run([...command, '--diff-filter=D', ...range, '--'], { timeout: 0 });
  return union(
    result.stdout
      .split('\0')
      .map((name) => name.replace(/^\n/, ''))
      .filter(Boolean),
  );
}

/**
 * What stands where Git is about to write these files: the files themselves, a file in place of a
 * folder, and everything in a folder in place of a file, ignored or not.
 */
async function inTheWay(git: GitService, names: string[]): Promise<string[]> {
  const found = new Set<string>();
  const folders: string[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    for (let parent = path.posix.dirname(name); parent !== '.'; parent = path.posix.dirname(parent)) {
      if (seen.has(parent)) break;
      seen.add(parent);
      const stat = await inspect(path.join(git.root, parent));
      if (stat && !stat.isDirectory()) found.add(parent);
    }
    const stat = await inspect(path.join(git.root, name));
    if (stat?.isDirectory()) folders.push(name);
    else if (stat) found.add(name);
  }
  for (const name of await listed(git, ['ls-files', '-z', '--cached', '--others'], folders)) {
    if (await inspect(path.join(git.root, name))) found.add(name);
  }
  return [...found];
}

/** Those of the files whose content is in no commit. */
async function unsaved(git: GitService, names: string[]): Promise<string[]> {
  if (names.length === 0) return [];
  const dirty = new Set(await dirtyFiles(git));
  const tracked = new Set(await listed(git, ['ls-files', '-z'], names));
  return names.filter((name) => dirty.has(name) || !tracked.has(name));
}

function inspect(target: string): Promise<Stats | null> {
  return fs.lstat(target).catch(() => null);
}

function union(...lists: string[][]): string[] {
  return [...new Set(lists.flat())];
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
  for (const command of [
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    // Files that were removed from the index.
    ['diff', '--cached', '--name-only', '-z', '--no-renames', '--no-ext-diff', 'HEAD'],
  ]) {
    for (const name of await listed(git, command, paths)) if (!name.endsWith('/')) names.add(name);
  }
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

async function readOperation(git: GitService): Promise<Operation> {
  const folder = await text(git, ['rev-parse', '--absolute-git-dir']);
  const steps = await fs.readdir(path.join(folder, 'sequencer')).catch(() => []);
  const files = new Map<string, Buffer>();
  for (const name of [...OPERATION_FILES, ...steps.map((step) => `sequencer/${step}`)]) {
    const content = await fs.readFile(path.join(folder, name)).catch(() => null);
    if (content) files.set(name, content);
  }
  const refs = new Map<string, string>();
  const { stdout } = await git.run(['cat-file', '--batch-check=%(objectname)'], {
    input: `${OPERATION_REFS.join('\n')}\n`,
  });
  for (const [at, line] of stdout.trim().split('\n').entries()) {
    if (/^[0-9a-f]+$/.test(line)) refs.set(OPERATION_REFS[at]!, line);
  }
  return { files, refs };
}

function isSameOperation(one: Operation, other: Operation): boolean {
  const list = ({ files, refs }: Operation) =>
    [files.get('MERGE_HEAD')?.toString(), ...OPERATION_REFS.map((name) => refs.get(name))].join();
  return list(one) === list(other);
}

async function writeOperation(git: GitService, operation: Operation): Promise<GitActionResult> {
  if (isSameOperation(await readOperation(git), operation)) return { ok: true };
  const folder = await text(git, ['rev-parse', '--absolute-git-dir']);
  for (const [name, content] of operation.files) {
    await fs.mkdir(path.dirname(path.join(folder, name)), { recursive: true });
    await fs.writeFile(path.join(folder, name), content);
  }
  for (const [name, sha] of operation.refs) {
    const written = await git_(git, ['update-ref', name, sha]);
    if (!written.ok) return written;
  }
  return { ok: true };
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
