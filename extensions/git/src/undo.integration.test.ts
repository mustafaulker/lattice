import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GitActionResult } from '@lattice/protocol';
import { GitService } from './gitService';
import { UndoLog } from './undo';

let root: string;
let git: GitService;
let undo: UndoLog;
let lossAsked: string[];
const run = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
const write = (name: string, content: string | Buffer) => writeFileSync(join(root, name), content);
const read = (name: string) => readFileSync(join(root, name), 'utf8');
const remove = (name: string) => rmSync(join(root, name), { recursive: true, force: true });
const commit = (message: string) => {
  run('add', '-A');
  run('commit', '-qm', message);
  return run('rev-parse', 'HEAD').trim();
};
/** Everything an undo has to bring back: files, staging and the branch. */
const state = () => [
  run('status', '--porcelain=v2', '-uall'),
  run('ls-files', '-s', '-v'),
  run('rev-parse', 'HEAD'),
  run('symbolic-ref', 'HEAD'),
  run('diff', '--binary'),
];
const discard = (...names: string[]) =>
  undo.files(git, names, () =>
    git.discardMany({ entries: names.map((name) => ({ path: name })), scope: 'all' }),
  );
const hardReset = (sha: string) => undo.hard(git, sha, () => git.reset({ sha, mode: 'hard' }));
const since = (sha: string) => ({ ranges: [['HEAD', '--not', `${sha}^@`]] });
const takeBack = (result: GitActionResult) => undo.run(result.undo ?? 'none');

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'lattice-undo-'));
  run('init', '-q', '-b', 'main');
  run('config', 'user.email', 'test@example.com');
  run('config', 'user.name', 'Test');
  run('config', 'core.autocrlf', 'false');
  write('a.txt', 'one\n');
  write('b.txt', 'two\n');
  commit('first');
  git = new GitService(root);
  lossAsked = [];
  undo = new UndoLog(async (reason) => {
    lossAsked.push(reason);
    return false;
  });
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('undo of a discard', () => {
  it('brings files back with their bytes and staging', async () => {
    const bytes = Buffer.from([0xff, 0x0d, 0x0a, 0x00, 0xfe]);
    write('a.txt', 'staged\n');
    run('add', 'a.txt');
    write('a.txt', bytes);
    remove('b.txt');
    mkdirSync(join(root, 'new'));
    write('new/[id].ts', 'untracked\r\n');
    write('intent.txt', 'intent\n');
    run('add', '-N', 'intent.txt');
    const before = state();

    const result = await discard('a.txt', 'b.txt', 'new/[id].ts', 'intent.txt');
    expect(result.ok).toBe(true);
    expect(run('status', '--porcelain')).toBe('');

    expect(await takeBack(result)).toMatchObject({ ok: true });
    expect(state()).toEqual(before);
    expect(readFileSync(join(root, 'a.txt'))).toEqual(bytes);
    expect(read('new/[id].ts')).toBe('untracked\r\n');
    expect(read('intent.txt')).toBe('intent\n');
  });

  it('never overwrites what was written after it, and can be run again', async () => {
    write('a.txt', 'old work\n');
    write('b.txt', 'other work\n');
    const result = await discard('a.txt', 'b.txt');
    write('a.txt', 'newer work\n');
    expect(await takeBack(result)).toMatchObject({ ok: false, undo: result.undo });
    expect([read('a.txt'), read('b.txt')]).toEqual(['newer work\n', 'other work\n']);
    write('a.txt', 'one\n');
    expect(await takeBack(result)).toMatchObject({ ok: true });
    expect(read('a.txt')).toBe('old work\n');
  });

  it('does not stage a reversal of a commit made since', async () => {
    write('a.txt', 'one\nkeep\ndrop\n');
    const result = await undo.files(git, ['a.txt'], async () => {
      write('a.txt', 'one\nkeep\n');
      return { ok: true };
    });
    commit('keep');
    expect(await takeBack(result)).toMatchObject({ ok: true });
    expect(run('diff', '--cached')).toBe('');
    expect(read('a.txt')).toBe('one\nkeep\ndrop\n');
  });

  it('asks before something is removed that it could not bring back', async () => {
    const name = Buffer.concat([Buffer.from(join(root, 'bad-')), Buffer.from([0xff])]);
    // Only Linux allows any bytes in a name.
    if (process.platform !== 'linux') return;
    writeFileSync(name, 'x');
    const result = await undo.files(git, ['bad-\uFFFD'], () => Promise.reject(new Error('must not run')));
    expect(result).toMatchObject({ ok: false });
    expect(lossAsked).toHaveLength(1);
  });

  it.skipIf(process.platform === 'win32')('never writes through a symbolic link', async () => {
    const outside = join(root, '.git', 'outside.txt');
    writeFileSync(outside, 'outside\n');
    symlinkSync(outside, join(root, 'link'));
    mkdirSync(join(root, 'folder'));
    write('folder/file.txt', 'inside\n');
    commit('link');
    remove('link');
    write('link', 'replaced\n');
    remove('folder');
    write('folder', 'a file now\n');
    chmodSync(join(root, 'link'), 0o755);
    const before = state();
    const result = await discard('link', 'folder', 'folder/file.txt');
    expect(read('folder/file.txt')).toBe('inside\n');
    expect(await takeBack(result)).toMatchObject({ ok: true });
    expect(readFileSync(outside, 'utf8')).toBe('outside\n');
    expect(state()).toEqual(before);
  });

  it('brings back a conflict with its resolution', async () => {
    run('checkout', '-qb', 'side');
    write('a.txt', 'side\n');
    commit('side');
    run('checkout', '-q', 'main');
    write('a.txt', 'main\n');
    commit('main');
    expect(() => run('merge', '-q', 'side')).toThrow();
    write('a.txt', 'by hand\n');
    const before = state();
    const taken = await undo.files(git, ['a.txt'], () =>
      git.resolveConflict({ path: 'a.txt', side: 'ours' }),
    );
    expect(await takeBack(taken)).toMatchObject({ ok: true });
    expect(state()).toEqual(before);

    const aborted = await undo.hard(git, 'HEAD', () => git.abortOperation());
    expect(run('status', '--porcelain')).toBe('');
    expect(await takeBack(aborted)).toMatchObject({ ok: true });
    expect(state()).toEqual(before);
    expect(existsSync(join(root, '.git', 'MERGE_HEAD'))).toBe(true);

    const head = run('rev-parse', 'HEAD').trim();
    const mixed = await undo.index(git, head, 'mixed', () => git.reset({ sha: head, mode: 'mixed' }));
    expect(await takeBack(mixed)).toMatchObject({ ok: true });
    expect(state()).toEqual(before);
    expect(existsSync(join(root, '.git', 'MERGE_HEAD'))).toBe(true);
  });
});

describe('undo of a reset', () => {
  it('brings back commits, uncommitted work and replaced untracked files', async () => {
    write('later.txt', 'tracked\n');
    const second = commit('second');
    const first = run('rev-parse', 'HEAD~').trim();
    write('a.txt', 'staged\n');
    run('add', 'a.txt');
    write('a.txt', 'unstaged\n');
    write('intent.txt', 'intent\n');
    run('add', '-N', 'intent.txt');
    const before = state();
    const result = await hardReset(first);
    expect(read('a.txt')).toBe('one\n');
    expect(await takeBack(result)).toMatchObject({ ok: true });
    expect(state()).toEqual(before);

    run('reset', '-q', '--hard', first);
    write('later.txt', 'mine\n');
    const untracked = state();
    const forward = await hardReset(second);
    expect(read('later.txt')).toBe('tracked\n');
    expect(await takeBack(forward)).toMatchObject({ ok: true });
    expect(state()).toEqual(untracked);
    expect(read('later.txt')).toBe('mine\n');
  });

  it('refuses when a newer file or branch is in the way', async () => {
    write('new.txt', 'committed\n');
    const second = commit('second');
    const result = await hardReset(run('rev-parse', 'HEAD~').trim());
    write('new.txt', 'written since\n');
    expect(await takeBack(result)).toMatchObject({ ok: false });
    expect(read('new.txt')).toBe('written since\n');
    remove('new.txt');
    run('checkout', '-qb', 'feature');
    expect(await takeBack(result)).toMatchObject({ ok: false, message: 'Switch to main first, then undo.' });
    run('checkout', '-q', 'main');
    expect(await takeBack(result)).toMatchObject({ ok: true });
    expect(run('rev-parse', 'HEAD').trim()).toBe(second);
  });

  it('brings back files in a folder that a commit has as a file, and keeps newer ignored files', async () => {
    write('.gitignore', '*.local\n');
    const second = commit('second');
    remove('a.txt');
    mkdirSync(join(root, 'a.txt'));
    write('a.txt/new.txt', 'new\n');
    write('a.txt/secret.local', 'ignored\n');
    const result = await hardReset(second);
    expect(read('a.txt')).toBe('one\n');
    expect(await takeBack(result)).toMatchObject({ ok: true });
    expect([read('a.txt/new.txt'), read('a.txt/secret.local')]).toEqual(['new\n', 'ignored\n']);

    remove('a.txt');
    run('checkout', '--', 'a.txt');
    write('env.local', 'example\n');
    run('add', '-f', 'env.local');
    commit('third');
    const back = await hardReset(second);
    write('env.local', 'secret\n');
    expect(await takeBack(back)).toMatchObject({ ok: false });
    expect(read('env.local')).toBe('secret\n');
  });

  it('keeps hidden files and later staging', async () => {
    write('hidden.txt', 'shared\n');
    commit('second');
    run('update-index', '--skip-worktree', 'hidden.txt');
    write('hidden.txt', 'local\n');
    write('a.txt', 'staged\n');
    run('add', 'a.txt');
    const before = state();
    const sha = run('rev-parse', 'HEAD~').trim();
    for (const mode of ['soft', 'mixed'] as const) {
      const result = await undo.index(git, sha, mode, () => git.reset({ sha, mode }));
      write('b.txt', 'later\n');
      run('add', 'b.txt');
      expect(await takeBack(result)).toMatchObject({ ok: true });
      expect(run('show', ':b.txt')).toBe('later\n');
      run('reset', '-q', '--', 'b.txt');
      write('b.txt', 'two\n');
      expect(state()).toEqual(before);
    }
  });
});

describe('history edits', () => {
  it('keep partly staged files, also after an undo', async () => {
    write('c.txt', 'three\n');
    const second = commit('second');
    write('d.txt', 'four\n');
    commit('third');
    write('a.txt', 'staged\n');
    run('add', 'a.txt');
    write('a.txt', 'unstaged\n');
    const before = state();
    const result = await undo.history(git, since(second), () => git.rewordCommit(second, 'renamed'));
    expect(run('log', '--format=%s').split('\n').slice(0, 3)).toEqual(['third', 'renamed', 'first']);
    expect([run('show', ':a.txt'), read('a.txt')]).toEqual(['staged\n', 'unstaged\n']);
    expect(await takeBack(result)).toMatchObject({ ok: true });
    expect(state()).toEqual(before);
  });

  it('never overwrite newer edits or ignored files', async () => {
    write('secret.txt', 'example\n');
    commit('second');
    run('rm', '-q', '--cached', 'secret.txt');
    write('.gitignore', 'secret.txt\n');
    const third = commit('third');
    write('b.txt', 'committed\n');
    const fourth = commit('fourth');
    write('secret.txt', 'secret\n');
    expect(await undo.history(git, since(third), () => git.rewordCommit(third, 'x'))).toMatchObject({
      ok: false,
      message: 'Git would overwrite secret.txt. Move it away first.',
    });

    write('a.txt', 'dirty\n');
    const result = await undo.history(git, since(fourth), () => git.dropCommits({ shas: [fourth] }));
    expect(result.ok).toBe(true);
    write('a.txt', 'dirty and newer\n');
    expect(await takeBack(result)).toMatchObject({ ok: true });
    expect([read('a.txt'), read('b.txt')]).toEqual(['dirty and newer\n', 'committed\n']);
  });

  it('bring back changes that no longer applied', async () => {
    write('a.txt', 'changed by the commit\n');
    const second = commit('second');
    write('a.txt', 'changed by the commit\nand by me\n');
    const before = state();
    const result = await undo.history(git, since(second), () => git.dropCommits({ shas: [second] }));
    expect(result.ok).toBe(false);
    expect(await takeBack(result)).toMatchObject({ ok: true });
    expect(state()).toEqual(before);
  });
});
