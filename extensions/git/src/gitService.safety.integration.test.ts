import { appendFile, copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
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
  });
});
