import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  analyzeRelease,
  bumpVersion,
  findReleaseBase,
  formatEntry,
  insertChangelogSection,
  parseCommitMessage,
} from './release.mjs';

const CHANGELOG = `# Changelog

Header text.

## [Unreleased]

## [0.20.1] - 2026-12-19

### Changed

- Previous change.

## [0.20.0] - 2026-12-19

### Added

- Older change.
`;

describe('parseCommitMessage', () => {
  it('parses a conventional header with scope', () => {
    const parsed = parseCommitMessage('feat(git): add background fetch');
    expect(parsed.valid).toBe(true);
    expect(parsed).toMatchObject({
      type: 'feat',
      scope: 'git',
      description: 'add background fetch',
      breaking: false,
    });
  });

  it('detects breaking changes with ! and with a footer', () => {
    expect(parseCommitMessage('feat(db)!: drop legacy settings').breaking).toBe(true);
    const footer = parseCommitMessage(
      'fix(protocol): keep empty diffs\n\nExplain the change.\n\nBREAKING CHANGE: removed the old parser export',
    );
    expect(footer.valid).toBe(true);
    expect(footer.breaking).toBe(true);
  });

  it('rejects malformed headers and unsupported types', () => {
    expect(parseCommitMessage('wip: temporary change').errors.join('\n')).toContain('unsupported type');
    expect(parseCommitMessage('feat(git): add feature.').errors.join('\n')).toContain('period');
    expect(parseCommitMessage('feat:missing space').valid).toBe(false);
    expect(parseCommitMessage('feat(Git): wrong scope').valid).toBe(false);
    expect(parseCommitMessage('feat: x'.padEnd(110, 'y')).valid).toBe(false);
    expect(parseCommitMessage('fix(git): change\nBody without blank line').valid).toBe(false);
    expect(parseCommitMessage('').valid).toBe(false);
  });

  it('formats changelog entries and strips PR suffixes', () => {
    expect(formatEntry('add background fetch (#42)')).toBe('Add background fetch.');
    expect(formatEntry('fix log filter.')).toBe('Fix log filter.');
  });
});

describe('analyzeRelease', () => {
  const base = { currentVersion: '0.20.1', previousTag: 'v0.20.1' };

  it('skips when only non-release types are present', () => {
    const plan = analyzeRelease({
      ...base,
      commits: [{ hash: 'a', message: 'docs(repo): update contributor guide' }],
    });
    expect(plan.skip).toBe(true);
    expect(plan.bump).toBe('none');
    expect(plan.nextVersion).toBe('0.20.1');
    expect(plan.changelogs).toBeNull();
  });

  it('bumps patch for fix and aligns the untouched extension', () => {
    const plan = analyzeRelease({
      ...base,
      commits: [{ hash: 'a', message: 'fix(git): fix log filter (#7)' }],
    });
    expect(plan.skip).toBe(false);
    expect(plan.bump).toBe('patch');
    expect(plan.nextVersion).toBe('0.20.2');
    expect(plan.changelogs.git.Fixed).toEqual(['Fix log filter.']);
    expect(plan.changelogs.db.Changed).toEqual(['No user-facing changes.']);
  });

  it('bumps minor for feat and resets patch', () => {
    const plan = analyzeRelease({
      ...base,
      currentVersion: '0.20.5',
      previousTag: 'v0.20.5',
      commits: [{ hash: 'a', message: 'feat(protocol): add rpc helper' }],
    });
    expect(plan.bump).toBe('minor');
    expect(plan.nextVersion).toBe('0.21.0');
    expect(plan.changelogs.git.Added).toEqual(['Add rpc helper.']);
    expect(plan.changelogs.db.Added).toEqual(['Add rpc helper.']);
  });

  it('combines commits and picks the highest minor bump', () => {
    const plan = analyzeRelease({
      ...base,
      commits: [
        { hash: 'a', message: 'fix(db): escape quotes' },
        { hash: 'b', message: 'feat(git): add fetch menu' },
        { hash: 'c', message: 'perf(git): speed up graph layout' },
        { hash: 'd', message: 'revert(git): undo fetch menu' },
      ],
    });
    expect(plan.bump).toBe('minor');
    expect(plan.changelogs.git.Added).toEqual(['Add fetch menu.']);
    expect(plan.changelogs.git.Changed).toEqual(['Speed up graph layout.', 'Undo fetch menu.']);
    expect(plan.changelogs.db.Fixed).toEqual(['Escape quotes.']);
  });

  it('requires a manual major release for breaking changes in auto mode', () => {
    expect(() =>
      analyzeRelease({
        ...base,
        commits: [{ hash: 'a', message: 'feat(git)!: drop legacy settings' }],
      }),
    ).toThrow(/bump=major/);
    expect(() =>
      analyzeRelease({
        ...base,
        commits: [
          {
            hash: 'b',
            message: 'fix(protocol): tighten parser\n\nDetails.\n\nBREAKING CHANGE: removed old export',
          },
        ],
      }),
    ).toThrow(/Breaking change detected/);
  });

  it('supports manual major releases with breaking notes', () => {
    const plan = analyzeRelease({
      ...base,
      mode: 'major',
      commits: [{ hash: 'a', message: 'feat(git)!: drop legacy settings' }],
    });
    expect(plan.bump).toBe('major');
    expect(plan.nextVersion).toBe('1.0.0');
    expect(plan.changelogs.git.Changed).toEqual(['**Breaking:** Drop legacy settings.']);
    expect(plan.changelogs.db.Changed).toEqual(['No user-facing changes.']);
  });

  it('fills both changelogs for manual major releases without extension entries', () => {
    const plan = analyzeRelease({
      ...base,
      mode: 'major',
      commits: [{ hash: 'a', message: 'docs(repo): refresh readme' }],
    });
    expect(plan.nextVersion).toBe('1.0.0');
    expect(plan.changelogs.git.Changed).toEqual(['No user-facing changes.']);
    expect(plan.changelogs.db.Changed).toEqual(['No user-facing changes.']);
  });

  it('rejects empty manual major releases and invalid commit messages', () => {
    expect(() => analyzeRelease({ ...base, mode: 'major', commits: [] })).toThrow(/nothing to release/);
    expect(() =>
      analyzeRelease({ ...base, commits: [{ hash: 'abc123', message: 'not conventional' }] }),
    ).toThrow(/Commit abc123 does not follow Conventional Commits/);
  });
});

describe('bumpVersion', () => {
  it('applies semantic version bumps', () => {
    expect(bumpVersion('0.20.1', 'patch')).toBe('0.20.2');
    expect(bumpVersion('0.20.9', 'minor')).toBe('0.21.0');
    expect(bumpVersion('0.20.9', 'major')).toBe('1.0.0');
    expect(bumpVersion('1.2.3', 'none')).toBe('1.2.3');
  });
});

describe('insertChangelogSection', () => {
  it('inserts a dated section after Unreleased and keeps older entries', () => {
    const updated = insertChangelogSection(CHANGELOG, '0.21.0', '2026-12-19', {
      Added: ['Add widget.'],
      Fixed: ['Fix widget.'],
    });
    expect(updated).toContain(
      `## [Unreleased]\n\n## [0.21.0] - 2026-12-19\n\n### Added\n\n- Add widget.\n\n### Fixed\n\n- Fix widget.\n\n## [0.20.1] - 2026-12-19`,
    );
    expect(updated.indexOf('## [Unreleased]')).toBeLessThan(updated.indexOf('## [0.21.0]'));
    expect(updated.indexOf('## [0.21.0]')).toBeLessThan(updated.indexOf('## [0.20.1]'));
    expect(updated.endsWith('- Older change.\n')).toBe(true);
  });

  it('releases the notes written under Unreleased instead of the commit titles', () => {
    const updated = insertChangelogSection(
      CHANGELOG.replace('## [Unreleased]', '## [Unreleased]\n\n### Added\n\n- Written by hand.'),
      '0.21.0',
      '2026-12-19',
      { Fixed: ['From a commit.'] },
    );
    expect(updated).toContain(
      '## [Unreleased]\n\n## [0.21.0] - 2026-12-19\n\n### Added\n\n- Written by hand.\n\n## [0.20.1]',
    );
    expect(updated).not.toContain('From a commit.');
  });

  it('rejects duplicates, missing Unreleased, empty entries and bad dates', () => {
    expect(() => insertChangelogSection(CHANGELOG, '0.20.1', '2026-12-19', { Fixed: ['Again.'] })).toThrow(
      /already contains/,
    );
    expect(() => insertChangelogSection('# Changelog\n', '0.21.0', '2026-12-19', { Fixed: ['x.'] })).toThrow(
      /Unreleased/,
    );
    expect(() => insertChangelogSection(CHANGELOG, '0.21.0', '2026-12-19', {})).toThrow(
      /No changelog entries/,
    );
    expect(() => insertChangelogSection(CHANGELOG, '0.21.0', '19.12.2026', { Fixed: ['Fix x.'] })).toThrow(
      /Invalid changelog date/,
    );
  });
});

describe('findReleaseBase', () => {
  let dir;
  const git = (args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'tag.gpgsign=false',
        ...args,
      ],
      { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
  const commit = (message, content = message) => {
    writeFileSync(join(dir, 'file.txt'), content);
    git(['add', '.']);
    git(['commit', '-q', '-m', message]);
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lattice-release-'));
    git(['init', '-q']);
    commit('feat: first');
    commit('chore(release): 1.0.0');
    git(['tag', '-a', 'v1.0.0', '-m', 'Lattice 1.0.0']);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('finds the release commit after the history under its tag was rewritten', () => {
    git(['commit', '-q', '--amend', '-m', 'chore(release): 1.0.0', '--date=2000-01-01T00:00:00Z']);
    commit('fix: second');
    const { tag, base } = findReleaseBase(git, '1.0.0');
    expect(tag).toBe('v1.0.0');
    expect(base).not.toBe(git(['rev-parse', 'v1.0.0^{commit}']).trim());
    expect(git(['log', '--format=%s', `${base}..HEAD`]).trim()).toBe('fix: second');
  });

  it('rejects a missing tag and a release commit that does not match its tag', () => {
    expect(() => findReleaseBase(git, '2.0.0')).toThrow(/v2\.0\.0/);
    commit('chore(release): 1.0.0', 'other content');
    expect(() => findReleaseBase(git, '1.0.0')).toThrow(/does not match/);
  });
});
