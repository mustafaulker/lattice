import { delimiter, dirname, basename } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  batchPaths,
  findOnPath,
  parseBlame,
  parseLog,
  parseNameStatusZ,
  parseNumstat,
  parseRefs,
  parseRemotes,
  parseStashList,
  parseStatusV2,
} from './gitService';

const HEAD = 'd5746bb3d4e7bdd7f796b7383f4fe7c99f07aa54';
const OTHER = '29436159c8769eb4e0bf72aa17bcd59cb236c8fe';

describe('parseStatusV2', () => {
  it('parses headers and all entry kinds from porcelain v2 -z', () => {
    const raw = [
      '# branch.oid ' + HEAD,
      '# branch.head main',
      '# branch.upstream origin/main',
      '# branch.ab +2 -1',
      '# stash 1',
      '1 .M N... 100644 100644 100644 aaaaaaa bbbbbbb src/app.ts',
      '2 R. N... 100644 100644 100644 ccccccc ddddddd R100 src/new.ts',
      'src/old.ts',
      'u UU N... 100644 100644 100644 100644 eeeeeee fffffff 1111111 src/conflict.ts',
      '? notes.txt',
      '',
    ].join('\0');

    const parsed = parseStatusV2(raw);
    expect(parsed.branch).toBe('main');
    expect(parsed.upstream).toBe('origin/main');
    expect(parsed.ahead).toBe(2);
    expect(parsed.behind).toBe(1);
    expect(parsed.stash).toBe(1);
    expect(parsed.entries).toHaveLength(4);

    expect(parsed.entries[0]).toMatchObject({
      path: 'src/app.ts',
      status: 'modified',
      worktree: 'M',
      conflicted: false,
    });
    expect(parsed.entries[1]).toMatchObject({
      path: 'src/new.ts',
      origPath: 'src/old.ts',
      status: 'renamed',
    });
    expect(parsed.entries[2]).toMatchObject({
      path: 'src/conflict.ts',
      status: 'unmerged',
      conflicted: true,
    });
    expect(parsed.entries[3]).toMatchObject({ path: 'notes.txt', status: 'untracked' });
  });

  it('handles an unborn branch', () => {
    const parsed = parseStatusV2('# branch.oid (initial)\0# branch.head main\0? a.txt\0');
    expect(parsed.oid).toBeNull();
    expect(parsed.branch).toBe('main');
    expect(parsed.entries[0]!.status).toBe('untracked');
  });
});

describe('parseRefs', () => {
  it('parses local, remote and peeled tag refs and skips noise', () => {
    const raw = [
      `refs/heads/main\0${HEAD}\0\0*\0\0\0first commit`,
      `refs/remotes/origin/main\0${HEAD}\0\0 \0origin/main\0\0first commit`,
      `refs/remotes/origin/HEAD\0${HEAD}\0\0 \0\0\0first commit`,
      `refs/tags/v1.0.0\0tagobject\0${OTHER}\0 \0\0\0release`,
      `refs/stash\0${OTHER}\0\0 \0\0\0WIP`,
      `refs/heads/feature/x\0${OTHER}\0\0 \0origin/main\0[ahead 1, behind 2]\0feature work`,
    ].join('\n');

    const refs = parseRefs(raw);
    expect(refs.map((r) => r.name)).toEqual(['main', 'origin/main', 'v1.0.0', 'feature/x']);
    expect(refs[0]).toMatchObject({ kind: 'local', isCurrent: true, sha: HEAD });
    expect(refs[2]).toMatchObject({ kind: 'tag', sha: OTHER });
    expect(refs[3]).toMatchObject({ kind: 'local', ahead: 1, behind: 2, upstream: 'origin/main' });
  });
});

describe('parseLog', () => {
  it('parses NUL fields, RS records, parents and ref labels', () => {
    const raw =
      `${OTHER}\0${HEAD}\0Test\0test@example.com\0` +
      `1797249054\x001797249054\x00second commit\x00body line\x1e\n` +
      `${HEAD}\x00\x00Test\x00test@example.com\x00` +
      `1797249000\x001797249000\x00first commit\x00\x1e\n`;

    const refs = parseRefs(
      [
        `refs/heads/main\0${HEAD}\0\0*\0\0\0first commit`,
        `refs/remotes/origin/main\0${HEAD}\0\0 \0\0\0first commit`,
      ].join('\n'),
    );
    const commits = parseLog(raw, refs, HEAD);
    expect(commits).toHaveLength(2);
    expect(commits[0]).toMatchObject({
      sha: OTHER,
      parents: [HEAD],
      author: 'Test',
      email: 'test@example.com',
      subject: 'second commit',
      body: 'body line',
    });
    expect(commits[1]!.refs).toEqual([
      { name: 'HEAD', kind: 'head' },
      { name: 'main', kind: 'local' },
      { name: 'origin/main', kind: 'remote' },
    ]);
    expect(commits[1]!.parents).toEqual([]);
  });
});

describe('parseStashList', () => {
  it('parses stash entries', () => {
    const entries = parseStashList(
      `stash@{0}\x00${HEAD}\x00` +
        `1797249054\x00On main: wip\nstash@{1}\x00${OTHER}\x00` +
        `1797248000\x00On main: older\n`,
    );
    expect(entries).toEqual([
      { index: 0, ref: 'stash@{0}', sha: HEAD, time: 1797249054, message: 'On main: wip' },
      { index: 1, ref: 'stash@{1}', sha: OTHER, time: 1797248000, message: 'On main: older' },
    ]);
  });
});

describe('parseBlame', () => {
  it('parses line porcelain output including uncommitted lines', () => {
    const raw = [
      `${HEAD} 1 1 1`,
      'author Test User',
      'author-mail <test@example.com>',
      'author-time 1797249054',
      'author-tz +0300',
      'summary first commit',
      'filename src/app.ts',
      '\tconst a = 1;',
      '0000000000000000000000000000000000000000 2 2 1',
      'author Not Committed Yet',
      'author-mail <not.committed.yet>',
      'author-time 1797249999',
      'summary Version of src/app.ts from src/app.ts',
      'filename src/app.ts',
      '\tconst b = 2;',
    ].join('\n');

    const lines = parseBlame(raw);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ sha: HEAD, line: 1, author: 'Test User', content: 'const a = 1;' });
    expect(lines[1]).toMatchObject({ line: 2, author: 'Not Committed Yet', uncommitted: true });
  });
});

describe('parseNameStatusZ and parseNumstat', () => {
  it('parses changed files for a commit', () => {
    const files = parseNameStatusZ(`M\0src/a.ts\0R100\0src/old.ts\0src/new.ts\0D\0gone.txt\0`);
    expect(files).toEqual([
      {
        path: 'src/a.ts',
        origPath: undefined,
        status: 'modified',
        additions: null,
        deletions: null,
        binary: false,
      },
      {
        path: 'src/new.ts',
        origPath: 'src/old.ts',
        status: 'renamed',
        additions: null,
        deletions: null,
        binary: false,
      },
      {
        path: 'gone.txt',
        origPath: undefined,
        status: 'deleted',
        additions: null,
        deletions: null,
        binary: false,
      },
    ]);

    const stats = parseNumstat('12\t3\tsrc/a.ts\0-\t-\timage.png\0-\t-\t\0src/old.ts\0src/new.ts\0');
    expect(stats.get('src/a.ts')).toEqual({ additions: 12, deletions: 3, binary: false });
    expect(stats.get('image.png')).toEqual({ additions: null, deletions: null, binary: true });
    expect(stats.get('src/new.ts')).toEqual({ additions: null, deletions: null, binary: true });
    const numeric = parseNumstat('5\t2\t\0src/old.ts\0src/new.ts\0');
    expect(numeric.get('src/new.ts')).toEqual({ additions: 5, deletions: 2, binary: false });
  });
});

describe('parseRemotes', () => {
  it('reads partial clones and URLs with spaces', () => {
    const raw = [
      'origin\thttps://example.com/a.git (fetch) [blob:none]',
      'origin\thttps://example.com/a.git (push)',
      'local\tC:/My Repos/a.git (fetch)',
      'local\tC:/My Repos/a.git (push)',
    ].join('\n');
    expect(parseRemotes(raw)).toEqual([
      { name: 'origin', url: 'https://example.com/a.git' },
      { name: 'local', url: 'C:/My Repos/a.git' },
    ]);
  });
});

describe('batchPaths', () => {
  it('splits long lists, drops repeats and marks pattern characters', () => {
    expect(batchPaths(['a.ts', 'a.ts', '', ':b.ts', '[id].tsx'])).toEqual([
      ['a.ts', ':(literal):b.ts', ':(literal)[id].tsx'],
    ]);
    expect(batchPaths(['aaaa', 'bbbb', 'cccc'], 14)).toEqual([['aaaa', 'bbbb'], ['cccc']]);
    expect(batchPaths([])).toEqual([]);
  });
});

describe('findOnPath', () => {
  it('ignores relative entries, which would resolve inside the repository', async () => {
    const folder = dirname(process.execPath);
    const name = basename(process.execPath);
    expect(await findOnPath(name, ['.', '', 'bin', `"${folder}"`].join(delimiter))).toBeTruthy();
    expect(await findOnPath('vitest.config.mts', ['.', ''].join(delimiter))).toBeUndefined();
  });
});
