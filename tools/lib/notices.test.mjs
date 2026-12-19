import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { collectPackages, formatNotices } from './notices.mjs';

let root;

function addPackage(path, manifest, files = {}) {
  const dir = join(root, path);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: '1.0.0', ...manifest }));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'lattice-notices-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('collectPackages', () => {
  it('follows runtime dependencies through workspace packages and skips the workspace itself', () => {
    const extension = addPackage('extensions/db', {
      name: 'lattice-db',
      dependencies: { '@lattice/ui': '*', b: '*' },
    });
    addPackage('node_modules/@lattice/ui', { name: '@lattice/ui', dependencies: { a: '*' } });
    addPackage('node_modules/a', { name: 'a', license: 'MIT' }, { LICENSE: 'Copyright A' });
    addPackage(
      'node_modules/b',
      { name: 'b', license: 'ISC', dependencies: { a: '*' } },
      { 'license.md': 'Copyright B' },
    );
    addPackage('node_modules/unused', { name: 'unused', license: 'MIT' }, { LICENSE: 'Copyright U' });

    const packages = collectPackages(extension, root);
    expect(packages.map((entry) => entry.name)).toEqual(['a', 'b']);
    expect(formatNotices('Lattice Database', packages)).toContain('b 1.0.0 (ISC)');
  });

  it('falls back to the README section, then to the declared license', () => {
    const extension = addPackage('extensions/db', { name: 'lattice-db', dependencies: { a: '*', b: '*' } });
    addPackage(
      'node_modules/a',
      { name: 'a', license: 'MIT' },
      { 'README.md': '# a\n\n## License\n\nCopyright (c) 2014 Someone\n\n## Other\n\nText\n' },
    );
    addPackage('node_modules/b', {
      name: 'b',
      license: 'MIT',
      author: 'Jane Doe <jane@example.com>',
      repository: { url: 'git://github.com/jane/b.git' },
    });

    const [a, b] = collectPackages(extension, root);
    expect(a.text).toMatch(/^Copyright \(c\) 2014 Someone\n\nPermission is hereby granted/);
    expect(a.text).not.toContain('Other');
    expect(b.text).toMatch(
      /^Declared license: MIT\nAuthor: Jane Doe\nSource: https:\/\/github\.com\/jane\/b\n\nPermission is hereby granted/,
    );
  });

  it('fails on a missing dependency or license, but not on a missing optional one', () => {
    const extension = addPackage('extensions/db', {
      name: 'lattice-db',
      optionalDependencies: { gone: '*' },
    });
    expect(collectPackages(extension, root)).toEqual([]);

    addPackage('extensions/db', { name: 'lattice-db', dependencies: { gone: '*' } });
    expect(() => collectPackages(extension, root)).toThrow('gone, required by lattice-db, is not installed');

    addPackage('node_modules/gone', { name: 'gone' });
    expect(() => collectPackages(extension, root)).toThrow('gone declares no license');
  });
});
