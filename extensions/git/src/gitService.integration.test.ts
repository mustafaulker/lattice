import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GitService } from './gitService';

let root: string;
let git: GitService;

async function initRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'lattice-git-test-'));
  const service = new GitService(dir);
  await service.run(['init', '-q', '-b', 'main']);
  await service.run(['config', 'user.email', 'test@example.com']);
  await service.run(['config', 'user.name', 'Lattice Test']);
  await service.run(['config', 'core.autocrlf', 'false']);
  const content = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join('\n') + '\n';
  await writeFile(join(dir, 'a.txt'), content);
  await writeFile(join(dir, 'keep.txt'), 'keep\n');
  await service.run(['add', '-A']);
  await service.run(['commit', '-qm', 'initial commit']);
  return dir;
}

beforeAll(async () => {
  root = await initRepo();
  git = new GitService(root);
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('GitService against a real repository', () => {
  it('lists only the commits the upstream does not have', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lattice-git-test-'));
    const remote = await mkdtemp(join(tmpdir(), 'lattice-git-remote-'));
    try {
      const service = new GitService(dir);
      await service.run(['init', '-q', '-b', 'main']);
      await service.run(['config', 'user.email', 'test@example.com']);
      await service.run(['config', 'user.name', 'Lattice Test']);
      await service.run(['config', 'core.autocrlf', 'false']);
      await writeFile(join(dir, 'a.txt'), 'one\n');
      await service.run(['add', '-A']);
      await service.run(['commit', '-qm', 'first']);
      await service.run(['init', '--bare', '-q', remote]);
      await service.run(['remote', 'add', 'origin', remote]);
      await service.run(['push', '-q', '-u', 'origin', 'main']);

      await writeFile(join(dir, 'a.txt'), 'one\ntwo\n');
      await service.run(['add', '-A']);
      await service.run(['commit', '-qm', 'second']);

      const unpushed = await service.getLog({ limit: 50, unpushed: true });
      expect(unpushed.commits.map((commit) => commit.subject)).toEqual(['second']);

      const branch = await service.getLog({ limit: 50 });
      expect(branch.commits.map((commit) => commit.subject)).toEqual(['second', 'first']);
    } finally {
      await rm(dir, { recursive: true, force: true });
      await rm(remote, { recursive: true, force: true });
    }
  });

  it('unstages only the selected lines of a hunk', async () => {
    const dir = await initRepo();
    try {
      const service = new GitService(dir);
      const file = join(dir, 'a.txt');
      const base = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join('\n') + '\n';
      await writeFile(file, base);
      await service.run(['add', '-A']);
      await service.run(['commit', '-qm', 'base']);

      await writeFile(file, `${base}first addition\nsecond addition\n`);
      await service.run(['add', '-A']);
      const diff = await service.getFileDiff({ path: 'a.txt', scope: 'staged' });
      const hunk = diff!.hunks[0]!;
      const firstIndex = hunk.lines.findIndex(
        (line) => line.kind === 'add' && line.text === 'first addition',
      );
      const secondIndex = hunk.lines.findIndex(
        (line) => line.kind === 'add' && line.text === 'second addition',
      );
      expect(firstIndex).toBeGreaterThanOrEqual(0);
      expect(secondIndex).toBeGreaterThanOrEqual(0);

      const result = await service.unstageLines({
        path: 'a.txt',
        hunks: [{ hunkId: hunk.id, lines: [firstIndex] }],
      });
      expect(result.ok).toBe(true);

      const staged = await service.run(['show', ':a.txt']);
      expect(staged.stdout).not.toContain('first addition');
      expect(staged.stdout).toContain('second addition');
      const worktree = await service.run(['diff', '--', 'a.txt']);
      expect(worktree.stdout).toContain('first addition');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('lists files for a merge commit', async () => {
    const dir = await initRepo();
    try {
      const service = new GitService(dir);
      await writeFile(join(dir, 'a.txt'), 'base\n');
      await service.run(['add', '-A']);
      await service.run(['commit', '-qm', 'base']);
      await service.run(['checkout', '-q', '-b', 'feature']);
      await writeFile(join(dir, 'feature.txt'), 'feature\n');
      await service.run(['add', '-A']);
      await service.run(['commit', '-qm', 'feature']);
      await service.run(['checkout', '-q', 'main']);
      await writeFile(join(dir, 'main.txt'), 'main\n');
      await service.run(['add', '-A']);
      await service.run(['commit', '-qm', 'main']);
      await service.run(['merge', '--no-ff', '-m', 'merge feature', 'feature']);

      const merge = (await service.run(['rev-parse', 'HEAD'])).stdout.trim();
      const files = await service.getCommitFiles({ sha: merge });
      expect(files.map((file) => file.path).sort()).toEqual(['feature.txt']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('stages only the selected lines of a hunk', async () => {
    const dir = await initRepo();
    try {
      const service = new GitService(dir);
      const file = join(dir, 'a.txt');
      const original = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join('\n') + '\n';
      await writeFile(file, original);
      await service.run(['add', '-A']);
      await service.run(['commit', '-qm', 'base']);

      const changed = original.replace('line 3\n', 'line 3 changed\n') + 'extra line\n';
      await writeFile(file, changed);

      const diff = await service.getFileDiff({ path: 'a.txt', scope: 'worktree' });
      const hunk = diff?.hunks.find((item) =>
        item.lines.some((line) => line.kind === 'add' && line.text === 'extra line'),
      );
      expect(hunk).toBeTruthy();
      const index = hunk!.lines.findIndex((line) => line.kind === 'add' && line.text === 'extra line');

      const result = await service.stageLines({
        path: 'a.txt',
        hunks: [{ hunkId: hunk!.id, lines: [index] }],
      });
      expect(result.ok).toBe(true);

      const staged = await service.run(['show', ':a.txt']);
      expect(staged.stdout).toContain('extra line');
      expect(staged.stdout).not.toContain('line 3 changed');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('reads repository state and log', async () => {
    const state = await git.getState();
    expect(state.isRepo).toBe(true);
    expect(state.branch).toBe('main');
    expect(state.entries).toHaveLength(0);
    expect(state.refs.some((ref) => ref.name === 'main' && ref.isCurrent)).toBe(true);

    const log = await git.getLog({ limit: 10, all: true });
    expect(log.commits[0]?.subject).toBe('initial commit');
    expect(log.commits[0]?.refs.some((ref) => ref.kind === 'local')).toBe(true);
    expect(log.hasMore).toBe(false);
  });

  it('stages and unstages a single hunk', async () => {
    const lines = (await readFile(join(root, 'a.txt'), 'utf8')).split('\n');
    lines[1] = 'line 2 changed';
    lines[17] = 'line 18 changed';
    await writeFile(join(root, 'a.txt'), lines.join('\n'));

    const state = await git.getState();
    expect(state.entries).toContainEqual(expect.objectContaining({ path: 'a.txt', status: 'modified' }));

    const diff = await git.getFileDiff({ path: 'a.txt', scope: 'worktree' });
    expect(diff?.hunks.length).toBe(2);

    const staged = await git.stageHunks({ path: 'a.txt', hunkIds: [diff!.hunks[0]!.id] });
    expect(staged.ok).toBe(true);

    const cached = await git.run(['diff', '--cached', '--', 'a.txt']);
    expect(cached.stdout).toContain('line 2 changed');
    expect(cached.stdout).not.toContain('line 18 changed');

    const stagedDiff = await git.getFileDiff({ path: 'a.txt', scope: 'staged' });
    expect(stagedDiff?.hunks.length).toBe(1);
    const unstaged = await git.unstageHunks({ path: 'a.txt', hunkIds: [stagedDiff!.hunks[0]!.id] });
    expect(unstaged.ok).toBe(true);
    const after = await git.run(['diff', '--cached', '--', 'a.txt']);
    expect(after.stdout.trim()).toBe('');
  });

  it('commits staged changes', async () => {
    await git.stage([{ path: 'a.txt' }]);
    const result = await git.commit({ message: 'change both lines' });
    expect(result.ok).toBe(true);
    const state = await git.getState();
    expect(state.entries).toHaveLength(0);
    expect(state.head).not.toBeNull();

    const log = await git.getLog({ limit: 5, all: false });
    expect(log.commits[0]?.subject).toBe('change both lines');
    expect(log.commits[0]?.parents).toHaveLength(1);
  });

  it('detects renames and untracked files', async () => {
    await rename(join(root, 'keep.txt'), join(root, 'kept file.txt'));
    await git.run(['add', '-A']);
    const state = await git.getState();
    const entry = state.entries.find((item) => item.path === 'kept file.txt');
    expect(entry).toMatchObject({ status: 'renamed', origPath: 'keep.txt' });

    await writeFile(join(root, 'notes.txt'), 'hello\nworld\n');
    const synthesized = await git.getFileDiff({ path: 'notes.txt', scope: 'worktree' });
    expect(synthesized?.isNew).toBe(true);
    expect(synthesized?.hunks[0]?.lines.filter((line) => line.kind === 'add')).toHaveLength(2);
  });

  it('reads blame for a tracked file', async () => {
    const blame = await git.blame('a.txt');
    expect(blame.lines.length).toBeGreaterThan(10);
    expect(blame.lines[0]?.content).toContain('line 1');
    expect(blame.lines[0]?.sha).toHaveLength(40);
  });

  it('stashes and restores changes', async () => {
    await writeFile(join(root, 'a.txt'), 'line 1\nstashed\n');
    const stashed = await git.stash({ action: 'push', message: 'wip' });
    expect('ok' in stashed && stashed.ok).toBe(true);
    const state = await git.getState();
    expect(state.stashCount).toBeGreaterThanOrEqual(1);
    const entries = await git.stash({ action: 'list' });
    expect(Array.isArray(entries)).toBe(true);
    const popped = await git.stash({ action: 'pop', sha: (entries as { sha: string }[])[0]!.sha });
    expect('ok' in popped && popped.ok).toBe(true);
    expect(await readFile(join(root, 'a.txt'), 'utf8')).toContain('stashed');
  });

  it('commits selected untracked files and includes them in local patches', async () => {
    const dir = await initRepo();
    const other = await initRepo();
    try {
      const service = new GitService(dir);
      await writeFile(join(dir, 'staged.txt'), 'staged\n');
      await service.run(['add', 'staged.txt']);
      await writeFile(join(dir, 'new file.txt'), 'hello\n');

      const before = await service.getState();
      const untracked = before.entries.filter((entry) => entry.path === 'new file.txt');
      expect(untracked).toHaveLength(1);
      const committed = await service.commit({
        message: 'add selected untracked',
        paths: untracked.map((entry) => ({ path: entry.path })),
      });
      expect(committed.ok).toBe(true);

      const after = await service.getState();
      expect(after.entries.map((entry) => entry.path)).toEqual(['staged.txt']);
      const log = await service.getLog({ limit: 5 });
      expect(log.commits[0]?.subject).toBe('add selected untracked');

      await writeFile(join(dir, 'fresh.txt'), 'fresh line\n');
      const patch = await service.createPatch({ scope: 'local', paths: [{ path: 'fresh.txt' }] });
      expect(patch).toContain('diff --git a/fresh.txt b/fresh.txt');
      expect(patch).toContain('+fresh line');

      const applied = await new GitService(other).applyPatch(patch);
      expect(applied.ok).toBe(true);
      expect(await readFile(join(other, 'fresh.txt'), 'utf8')).toBe('fresh line\n');
    } finally {
      await rm(dir, { recursive: true, force: true });
      await rm(other, { recursive: true, force: true });
    }
  });

  it('rewrites local history with reword, fixup, squash and drop', async () => {
    const dir = await initRepo();
    try {
      const service = new GitService(dir);
      const commitFile = async (name: string, message: string) => {
        await writeFile(join(dir, name), `${message}\n`);
        await service.run(['add', name]);
        await service.run(['commit', '-qm', message]);
        return (await service.run(['rev-parse', 'HEAD'])).stdout.trim();
      };
      const secondSha = await commitFile('b.txt', 'second');
      await commitFile('c.txt', 'third');
      await commitFile('d.txt', 'fourth');

      const reworded = await service.rewordCommit(secondSha, 'second reworded');
      expect(reworded.ok).toBe(true);
      let commits = (await service.getLog({ limit: 10 })).commits;
      expect(commits.map((commit) => commit.subject)).toEqual([
        'fourth',
        'third',
        'second reworded',
        'initial commit',
      ]);

      const fixed = await service.fixupCommit({
        sha: commits[0]!.sha,
        target: commits[2]!.sha,
      });
      expect(fixed.ok).toBe(true);
      commits = (await service.getLog({ limit: 10 })).commits;
      expect(commits.map((commit) => commit.subject)).toEqual(['third', 'second reworded', 'initial commit']);
      const fixedTree = await service.run(['show', 'HEAD~1:d.txt']);
      expect(fixedTree.stdout).toContain('fourth');

      const squashed = await service.squashCommits({
        shas: [commits[0]!.sha, commits[1]!.sha],
        message: 'combined',
      });
      expect(squashed.ok).toBe(true);
      commits = (await service.getLog({ limit: 10 })).commits;
      expect(commits.map((commit) => commit.subject)).toEqual(['combined', 'initial commit']);
      expect((await service.run(['show', 'HEAD:b.txt'])).stdout).toContain('second');
      expect((await service.run(['show', 'HEAD:c.txt'])).stdout).toContain('third');

      const dropSha = await commitFile('e.txt', 'drop me');
      const dropped = await service.dropCommits({ shas: [dropSha] });
      expect(dropped.ok).toBe(true);
      commits = (await service.getLog({ limit: 10 })).commits;
      expect(commits.map((commit) => commit.subject)).toEqual(['combined', 'initial commit']);
      expect((await service.run(['show', 'HEAD:e.txt'])).code).not.toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('discards selected lines and resolves a conflict by side', async () => {
    const dir = await initRepo();
    try {
      const service = new GitService(dir);
      const file = join(dir, 'a.txt');
      const original = await readFile(file, 'utf8');
      await writeFile(file, `${original}first extra\nsecond extra\n`);
      const diff = await service.getFileDiff({ path: 'a.txt', scope: 'worktree' });
      const hunk = diff?.hunks.find((item) =>
        item.lines.some((line) => line.kind === 'add' && line.text === 'first extra'),
      );
      expect(hunk).toBeTruthy();
      const index = hunk!.lines.findIndex((line) => line.kind === 'add' && line.text === 'first extra');
      const discarded = await service.discardLines({
        path: 'a.txt',
        hunks: [{ hunkId: hunk!.id, lines: [index] }],
      });
      expect(discarded.ok).toBe(true);
      const worktree = await readFile(file, 'utf8');
      expect(worktree).not.toContain('first extra');
      expect(worktree).toContain('second extra');

      await writeFile(join(dir, 'c.txt'), 'base\n');
      await service.run(['add', '-A']);
      await service.run(['commit', '-qm', 'conflict base']);
      await service.run(['checkout', '-q', '-b', 'other']);
      await writeFile(join(dir, 'c.txt'), 'theirs\n');
      await service.run(['add', '-A']);
      await service.run(['commit', '-qm', 'theirs']);
      await service.run(['checkout', '-q', 'main']);
      await writeFile(join(dir, 'c.txt'), 'ours\n');
      await service.run(['add', '-A']);
      await service.run(['commit', '-qm', 'ours']);
      const merged = await service.run(['merge', 'other']);
      expect(merged.code).not.toBe(0);

      const conflicted = await service.getState();
      expect(conflicted.operation).toBe('merge');
      expect(conflicted.entries.some((entry) => entry.path === 'c.txt' && entry.conflicted)).toBe(true);
      const resolved = await service.resolveConflict({ path: 'c.txt', side: 'ours' });
      expect(resolved.ok).toBe(true);
      expect(await readFile(join(dir, 'c.txt'), 'utf8')).toBe('ours\n');
      const after = await service.getState();
      expect(after.entries.some((entry) => entry.conflicted)).toBe(false);
      await service.abortOperation();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
