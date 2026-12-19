import {
  appendFile,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { GitRebaseStep } from '@lattice/protocol';
import { GitService } from './gitService';

/** Regression tests for operations that once changed or deleted the wrong thing. */

const folders: string[] = [];

afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

async function tempFolder(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'lattice-git-test-'));
  folders.push(dir);
  return dir;
}

async function emptyRepo(): Promise<{ dir: string; service: GitService }> {
  const dir = await tempFolder();
  const service = new GitService(dir);
  await service.run(['init', '-q', '-b', 'main']);
  await appendFile(
    join(dir, '.git', 'config'),
    '[user]\n\tname = Lattice Test\n\temail = test@example.com\n[core]\n\tautocrlf = false\n',
  );
  return { dir, service };
}

async function repo(files: Record<string, string | Buffer>): Promise<{ dir: string; service: GitService }> {
  const created = await emptyRepo();
  await write(created.dir, files);
  await commitAll(created.service, 'initial');
  return created;
}

async function write(dir: string, files: Record<string, string | Buffer>): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), content);
  }
}

async function commitAll(service: GitService, message: string): Promise<string> {
  await service.run(['add', '-A']);
  await service.run(['commit', '-qm', message]);
  return (await service.run(['rev-parse', 'HEAD'])).stdout.trim();
}

const read = (dir: string, name: string) => readFile(join(dir, name), 'utf8');
const exists = async (dir: string, name: string) => !!(await lstat(join(dir, name)).catch(() => null));
const status = async (service: GitService) => (await service.run(['status', '--short'])).stdout.trim();
const subjects = async (service: GitService) =>
  (await service.run(['log', '--format=%s'])).stdout.trim().split('\n');

describe('discard', () => {
  it('keeps nested repositories and ignored files', async () => {
    const { dir, service } = await repo({ '.gitignore': '.env\n' });
    await write(dir, { 'lib/code.ts': 'x', 'svc/main.ts': 'x', 'svc/.env': 'secret' });
    await new GitService(join(dir, 'lib')).run(['init', '-q']);

    const nested = await service.discard({ path: 'lib/', scope: 'worktree' });
    expect(nested).toMatchObject({ ok: false, message: expect.stringContaining('separate Git repository') });
    expect(await exists(dir, 'lib/code.ts')).toBe(true);

    const folder = await service.discardMany({ entries: [{ path: 'svc/' }], scope: 'worktree' });
    expect(folder).toMatchObject({ ok: true, message: expect.stringContaining('ignored files') });
    expect(await exists(dir, 'svc/main.ts')).toBe(false);
    expect(await read(dir, 'svc/.env')).toBe('secret');
  });

  it('deletes nothing for the repository root or when git fails', async () => {
    const { dir, service } = await repo({ 'a.txt': 'one\n' });
    await write(dir, { 'a.txt': 'edited\n', 'new.txt': 'new\n' });
    for (const path of ['', '.', './']) expect((await service.discard({ path })).ok).toBe(false);

    await writeFile(join(dir, '.git', 'index'), 'not an index');
    expect((await service.discard({ path: 'a.txt', scope: 'worktree' })).ok).toBe(false);
    expect(await read(dir, 'a.txt')).toBe('edited\n');
    expect(await read(dir, 'new.txt')).toBe('new\n');
  });

  it('keeps the staged version before the first commit', async () => {
    const { dir, service } = await emptyRepo();
    await write(dir, { 'a.txt': 'staged\n' });
    await service.stage([{ path: 'a.txt' }]);
    await write(dir, { 'a.txt': 'staged\nedited\n' });

    expect((await service.discard({ path: 'a.txt', scope: 'worktree' })).ok).toBe(true);
    expect(await read(dir, 'a.txt')).toBe('staged\n');

    await write(dir, { 'a.txt': 'staged\nedited\n' });
    expect((await service.unstage([{ path: 'a.txt' }])).ok).toBe(true);
    expect(await status(service)).toBe('?? a.txt');
    expect(await read(dir, 'a.txt')).toBe('staged\nedited\n');
  });

  it('does not overwrite a new file that took the old name of a rename', async () => {
    const { dir, service } = await repo({ 'old.txt': 'content\n' });
    await service.run(['mv', 'old.txt', 'new.txt']);
    await write(dir, { 'old.txt': 'unrelated\n' });

    const entry = { path: 'new.txt', origPath: 'old.txt', scope: 'all' as const };
    expect((await service.discard(entry)).ok).toBe(false);
    expect(await read(dir, 'old.txt')).toBe('unrelated\n');

    await rm(join(dir, 'old.txt'));
    expect((await service.discard(entry)).ok).toBe(true);
    expect(await status(service)).toBe('');
    expect(await read(dir, 'old.txt')).toBe('content\n');
  });

  it('undoes a rename that only changes case', async () => {
    const { dir, service } = await repo({ 'Name.txt': 'content\n' });
    await service.run(['mv', 'Name.txt', 'name.txt']);
    const result = await service.discard({ path: 'name.txt', origPath: 'Name.txt', scope: 'all' });
    expect(result.ok).toBe(true);
    expect(await read(dir, 'Name.txt')).toBe('content\n');
    expect(await status(service)).toBe('');
  });
});

describe('paths', () => {
  it('treats names with pattern characters as plain names', async () => {
    const { dir, service } = await repo({ 'p/[id].tsx': '1\n', 'p/i.tsx': '1\n' });
    await write(dir, { 'p/[id].tsx': '2\n', 'p/i.tsx': 'keep\n' });

    await service.stage([{ path: 'p/[id].tsx' }]);
    expect(await status(service)).toBe('M  p/[id].tsx\n M p/i.tsx');
    await service.unstage([{ path: 'p/[id].tsx' }]);
    expect((await service.discard({ path: 'p/[id].tsx', scope: 'worktree' })).ok).toBe(true);
    expect(await read(dir, 'p/[id].tsx')).toBe('1\n');
    expect(await read(dir, 'p/i.tsx')).toBe('keep\n');
  });

  it('stages and discards an edited rename together with other files', async () => {
    const { dir, service } = await repo({ 'old.txt': '1\n2\n3\n4\n5\n', 'other.txt': 'one\n' });
    await service.run(['mv', 'old.txt', 'new.txt']);
    await write(dir, { 'new.txt': '1\n2\n3\n4\n5\n6\n', 'other.txt': 'two\n' });
    const renamed = { path: 'new.txt', origPath: 'old.txt' };

    expect((await service.discard({ ...renamed, scope: 'worktree' })).ok).toBe(true);
    expect(await read(dir, 'new.txt')).toBe('1\n2\n3\n4\n5\n');

    await write(dir, { 'new.txt': '1\n2\n3\n4\n5\n6\n' });
    expect(await service.stage([renamed, { path: 'other.txt' }])).toEqual({ ok: true });
    expect((await service.getState()).entries.every((entry) => entry.worktree === '.')).toBe(true);

    expect((await service.unstage([renamed])).ok).toBe(true);
    expect(await status(service)).toBe('D old.txt\nM  other.txt\n?? new.txt');
  });

  it('handles more paths than one Windows command line can hold', async () => {
    const { dir, service } = await repo({ 'a.txt': 'one\n' });
    const names = Array.from(
      { length: 400 },
      (_, index) => `${'long-folder-name/'.repeat(4)}file-${index}.txt`,
    );
    await mkdir(join(dir, dirname(names[0]!)), { recursive: true });
    await Promise.all(names.map((name) => writeFile(join(dir, name), 'x')));
    const paths = names.map((path) => ({ path }));

    expect(await service.stage(paths)).toEqual({ ok: true });
    expect((await service.getState()).entries).toHaveLength(400);
    expect((await service.commit({ message: 'many files', paths })).ok).toBe(true);
    expect(await status(service)).toBe('');
  });

  it('commits and exports a selected untracked folder', async () => {
    const { dir, service } = await repo({ '.gitignore': '*.log\n' });
    await write(dir, { 'new/a.txt': 'a\n', 'new/b/c.txt': 'c\n', 'new/debug.log': 'log' });

    const patch = await service.createPatch({ scope: 'local', paths: [{ path: 'new/' }] });
    expect(patch).toContain('+++ b/new/a.txt');
    expect(patch).toContain('+++ b/new/b/c.txt');
    expect(patch).not.toContain('debug.log');

    expect((await service.commit({ message: 'add folder', paths: [{ path: 'new/' }] })).ok).toBe(true);
    const files = await service.run(['show', '--format=', '--name-only', 'HEAD']);
    expect(files.stdout.trim().split('\n')).toEqual(['new/a.txt', 'new/b/c.txt']);
  });
});

describe('hunks and lines', () => {
  it('refuses a selection from an out-of-date diff', async () => {
    const { dir, service } = await repo({ 'a.txt': '1\n2\n3\n4\n5\n' });
    await write(dir, { 'a.txt': '1\n2\nDEBUG\n3\n4\n5\n' });
    const hunk = (await service.getFileDiff({ path: 'a.txt', scope: 'worktree' }))!.hunks[0]!;
    const lines = [hunk.lines.findIndex((line) => line.kind === 'add')];
    const edited = '1\n2\nKEEP\nDEBUG\n3\n4\n5\n';
    await write(dir, { 'a.txt': edited });

    const selection = { path: 'a.txt', hunks: [{ hunkId: hunk.id, lines }] };
    const results = [
      await service.discardLines(selection),
      await service.stageLines(selection),
      await service.discardHunks({ path: 'a.txt', hunkIds: [hunk.id] }),
      await service.stageHunks({ path: 'a.txt', hunkIds: [hunk.id] }),
    ];
    for (const result of results) {
      expect(result).toMatchObject({ ok: false, message: expect.stringContaining('changed') });
    }
    expect(await read(dir, 'a.txt')).toBe(edited);
    expect((await service.run(['diff', '--cached'])).stdout).toBe('');
  });

  it('keeps the bytes of files that are not UTF-8', async () => {
    const before = Buffer.from('a\nold \xfe\xf0\nb\n', 'latin1');
    const after = Buffer.from('a\nnew caf\xe9\nb\n', 'latin1');
    const { dir, service } = await repo({ 'a.txt': before });
    await write(dir, { 'a.txt': after });
    const hunkIds = [(await service.getFileDiff({ path: 'a.txt', scope: 'worktree' }))!.hunks[0]!.id];
    const patch = await service.createPatchData({ scope: 'local' });

    expect((await service.stageHunks({ path: 'a.txt', hunkIds })).ok).toBe(true);
    expect((await service.run(['diff'])).stdout).toBe('');
    await service.run(['reset', '-q']);
    expect((await service.discardHunks({ path: 'a.txt', hunkIds })).ok).toBe(true);
    expect((await readFile(join(dir, 'a.txt'))).equals(before)).toBe(true);
    expect((await service.applyPatch(patch)).ok).toBe(true);
    expect((await readFile(join(dir, 'a.txt'))).equals(after)).toBe(true);
  });

  it('stages and discards lines at a missing final newline, whatever the diff prefix', async () => {
    const { dir, service } = await repo({ 'src/a.txt': 'one\ntwo' });
    await service.run(['config', 'diff.noprefix', 'true']);
    await write(dir, { 'src/a.txt': 'ONE\ntwo\nthree' });
    const select = async (text: string) => {
      const hunk = (await service.getFileDiff({ path: 'src/a.txt', scope: 'worktree' }))!.hunks[0]!;
      const lines = hunk.lines.flatMap((line, index) =>
        line.kind === 'add' && line.text === text ? [index] : [],
      );
      return { path: 'src/a.txt', hunks: [{ hunkId: hunk.id, lines }] };
    };

    expect((await service.stageLines(await select('three'))).ok).toBe(true);
    expect((await service.run(['show', ':src/a.txt'])).stdout).toBe('one\ntwo\nthree');
    expect((await service.discardLines(await select('ONE'))).ok).toBe(true);
    expect(await read(dir, 'src/a.txt')).toBe('two\nthree');
  });
});

describe('force push', () => {
  it('refuses to overwrite fetched commits that were never in the branch', async () => {
    const remote = await tempFolder();
    const { dir, service } = await repo({ 'a.txt': 'one\n' });
    await service.run(['init', '-q', '--bare', '-b', 'main', remote]);
    await service.run(['remote', 'add', 'origin', remote]);
    await service.run(['push', '-qu', 'origin', 'main']);

    await write(dir, { 'a.txt': 'two\n' });
    await service.run(['commit', '-qa', '--amend', '-m', 'amended']);
    expect((await service.push({ forceWithLease: true })).ok).toBe(true);

    const other = await tempFolder();
    const colleague = new GitService(other);
    await colleague.run(['clone', '-q', remote, '.']);
    const author = ['-c', 'user.name=Other', '-c', 'user.email=other@example.com'];
    await colleague.run([...author, 'commit', '-q', '--allow-empty', '-m', 'their work']);
    await colleague.run(['push', '-q']);

    await service.run(['commit', '-q', '--amend', '-m', 'amended again']);
    await service.fetch({ remote: 'origin' });
    expect(await service.push({ forceWithLease: true })).toMatchObject({
      ok: false,
      message: expect.stringContaining('never part of this branch'),
    });
    expect(await subjects(new GitService(remote))).toEqual(['their work', 'amended']);
  });
});

describe('rebase messages', () => {
  async function history(names: string[]) {
    const { dir, service } = await repo({ 'base.txt': 'base\n' });
    const shas: string[] = [];
    for (const name of names) {
      await write(dir, { [`${name}.txt`]: name });
      shas.push(await commitAll(service, name));
    }
    const base = (await service.run(['rev-parse', `HEAD~${names.length}`])).stdout.trim();
    const rebase = (steps: Array<Omit<GitRebaseStep, 'sha'>>) =>
      service.interactiveRebase({
        base,
        root: false,
        steps: steps.map((step, i) => ({ sha: shas[i]!, ...step })),
      });
    return { service, rebase };
  }

  it('gives each message to its own commit after a squash chain', async () => {
    const { service, rebase } = await history(['a', 'b', 'c', 'd']);
    const result = await rebase([
      { action: 'pick' },
      { action: 'squash', message: 'first three' },
      { action: 'squash' },
      { action: 'reword', message: 'last\n\n#42 stays\n# so does this' },
    ]);
    expect(result.ok).toBe(true);
    expect(await subjects(service)).toEqual(['last', 'first three', 'initial']);
    const body = await service.run(['log', '-1', '--format=%b']);
    expect(body.stdout.trim()).toBe('#42 stays\n# so does this');
  });

  it('keeps the message of a pick that stopped at a conflict', async () => {
    const { dir, service } = await repo({ 'a.txt': 'base\n' });
    const shas: string[] = [];
    for (const name of ['one', 'two']) {
      await write(dir, { 'a.txt': `${name}\n` });
      shas.push(await commitAll(service, name));
    }
    await write(dir, { 'b.txt': 'three\n' });
    shas.push(await commitAll(service, 'three'));
    await service.run(['config', 'core.commentChar', ';']);

    const started = await service.interactiveRebase({
      base: (await service.run(['rev-parse', 'HEAD~3'])).stdout.trim(),
      root: false,
      steps: [
        { sha: shas[0]!, action: 'drop' },
        { sha: shas[1]!, action: 'pick' },
        { sha: shas[2]!, action: 'reword', message: '; three reworded' },
      ],
    });
    expect(started.ok).toBe(false);
    await write(dir, { 'a.txt': 'two\n' });
    await service.stage([{ path: 'a.txt' }]);
    expect((await service.continueOperation()).ok).toBe(true);
    const log = await service.run(['log', '--format=%B%x00']);
    expect(log.stdout.split('\0').map((message) => message.trim())).toEqual([
      '; three reworded',
      'two',
      'initial',
      '',
    ]);
  });
});

describe('conflicts', () => {
  it('removes the file only when the chosen side deleted it', async () => {
    const { dir, service } = await repo({ 'a.txt': 'base\n', 'b.txt': 'base\n' });
    await service.run(['switch', '-qc', 'other']);
    await rm(join(dir, 'b.txt'));
    await write(dir, { 'a.txt': 'theirs\n' });
    await commitAll(service, 'theirs');
    await service.run(['switch', '-q', 'main']);
    await write(dir, { 'a.txt': 'ours\n', 'b.txt': 'ours\n' });
    await commitAll(service, 'ours');
    await service.run(['merge', 'other']);

    // Checking out fails here, as it does when Git LFS cannot download a file.
    await appendFile(
      join(dir, '.git', 'config'),
      '[filter "broken"]\n\tsmudge = false\n\tclean = cat\n\trequired = true\n',
    );
    await write(dir, { '.git/info/attributes': 'a.txt filter=broken\n' });
    expect((await service.resolveConflict({ path: 'a.txt', side: 'theirs' })).ok).toBe(false);
    expect((await service.run(['ls-files', '-u', '--', 'a.txt'])).stdout).not.toBe('');

    expect((await service.resolveConflict({ path: 'b.txt', side: 'theirs' })).ok).toBe(true);
    expect(await exists(dir, 'b.txt')).toBe(false);
    expect((await service.resolveConflict({ path: 'b.txt', side: 'ours' })).ok).toBe(false);
  });
});

describe('repository state', () => {
  it('reports a failed status instead of a clean repository, and never rewrites the index', async () => {
    const { dir, service } = await repo({ 'a.txt': 'one\n' });
    // Same content with a new timestamp: a plain `git status` would refresh the index.
    await rename(join(dir, 'a.txt'), join(dir, 'b.txt'));
    await write(dir, { 'a.txt': 'one\n' });
    await rm(join(dir, 'b.txt'));
    const index = await readFile(join(dir, '.git', 'index'));
    expect((await service.getState()).entries).toEqual([]);
    expect((await readFile(join(dir, '.git', 'index'))).equals(index)).toBe(true);

    await writeFile(join(dir, '.git', 'index'), 'not an index');
    await expect(service.getState()).rejects.toThrow('Could not read the repository status.');
  });

  it.runIf(process.platform === 'win32')('never runs a git.exe from the repository', async () => {
    const { dir } = await repo({ 'a.txt': 'one\n' });
    await copyFile(process.env.ComSpec!, join(dir, 'git.exe'));
    expect(await GitService.discover(dir)).not.toBeNull();
  });

  it('opens a commit detached and the log of a branch named like a folder', async () => {
    const { dir, service } = await repo({ 'docs/a.txt': 'one\n' });
    await service.run(['branch', 'docs']);
    await write(dir, { 'docs/a.txt': 'two\n' });
    await commitAll(service, 'second');

    const log = await service.getLog({ limit: 10, branch: 'docs' });
    expect(log.commits.map((commit) => commit.subject)).toEqual(['initial']);
    expect((await service.checkout({ ref: log.commits[0]!.sha })).ok).toBe(true);
    expect(await service.getState()).toMatchObject({ detached: true, head: log.commits[0]!.sha });
    expect(await service.commitSignature(log.commits[0]!.sha)).toBe('N');
  });
});
