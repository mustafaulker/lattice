import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GitService } from './gitService';
import { UndoLog } from './undo';

let root: string;
let git: GitService;
const run = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
const write = (name: string, content: string | Buffer) => writeFileSync(join(root, name), content);
const status = () => run('status', '--porcelain', '-uall');

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'lattice-undo-'));
  run('init', '-q', '-b', 'main');
  run('config', 'user.email', 'test@example.com');
  run('config', 'user.name', 'Test');
  run('config', 'core.autocrlf', 'false');
  write('a.txt', 'one\n');
  write('b.txt', 'two\n');
  run('add', '-A');
  run('commit', '-qm', 'first');
  git = new GitService(root);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('undo', () => {
  it('brings discarded files back with their bytes and staging', async () => {
    const undo = new UndoLog();
    const bytes = Buffer.from([0xff, 0x0d, 0x0a, 0x00, 0xfe]);
    write('a.txt', 'staged\n');
    run('add', 'a.txt');
    write('a.txt', bytes);
    rmSync(join(root, 'b.txt'));
    mkdirSync(join(root, 'new'));
    write('new/[id].ts', 'untracked\r\n');
    const before = status();

    const entries = [{ path: 'a.txt' }, { path: 'b.txt' }, { path: 'new/[id].ts' }];
    const result = await undo.files(
      git,
      entries.map((entry) => entry.path),
      () => git.discardMany({ entries, scope: 'all' }),
    );
    expect(result.ok).toBe(true);
    expect(status()).toBe('');

    expect(await undo.run(result.undo!)).toMatchObject({ ok: true });
    expect(status()).toBe(before);
    expect(readFileSync(join(root, 'a.txt'))).toEqual(bytes);
    expect(run('show', ':a.txt')).toBe('staged\n');
    expect(existsSync(join(root, 'b.txt'))).toBe(false);
    expect(readFileSync(join(root, 'new/[id].ts'), 'utf8')).toBe('untracked\r\n');
  });

  it('never overwrites what was written after the discard', async () => {
    const undo = new UndoLog();
    write('a.txt', 'old work\n');
    const result = await undo.files(git, ['a.txt'], () => git.discard({ path: 'a.txt', scope: 'all' }));
    write('a.txt', 'newer work\n');
    expect(await undo.run(result.undo!)).toMatchObject({ ok: false });
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('newer work\n');
  });

  it('takes back a hard reset with its uncommitted work', async () => {
    const undo = new UndoLog();
    const first = run('rev-parse', 'HEAD').trim();
    write('a.txt', 'second\n');
    run('commit', '-qam', 'second');
    write('b.txt', 'uncommitted\n');
    const result = await undo.head(git, true, () => git.reset({ sha: first, mode: 'hard' }));
    expect(readFileSync(join(root, 'b.txt'), 'utf8')).toBe('two\n');
    expect(await undo.run(result.undo!)).toMatchObject({ ok: true });
    expect(run('log', '-1', '--format=%s').trim()).toBe('second');
    expect(readFileSync(join(root, 'b.txt'), 'utf8')).toBe('uncommitted\n');
  });
});
