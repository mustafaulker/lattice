// Renders GitHub release notes from the extension changelogs for one version.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const version = process.argv[2] ?? manifest.version;
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error('usage: node tools/release-notes.mjs <major.minor.patch>');
  process.exit(1);
}

function changelogSection(path) {
  const text = readFileSync(join(root, path), 'utf8');
  const escaped = version.replaceAll('.', '\\.');
  const heading = new RegExp(`^## \\[?${escaped}\\]?(?:\\s+-\\s+.*)?$`, 'm');
  const match = heading.exec(text);
  if (!match) {
    console.error(`${path} has no entry for ${version}`);
    process.exit(1);
  }
  const rest = text.slice(match.index + match[0].length);
  const next = rest.search(/^## /m);
  const body = (next === -1 ? rest : rest.slice(0, next)).trim();
  if (!body) {
    console.error(`${path} has an empty entry for ${version}`);
    process.exit(1);
  }
  return body;
}

const gitNotes = changelogSection('extensions/git/CHANGELOG.md');
const dbNotes = changelogSection('extensions/db/CHANGELOG.md');

process.stdout.write(`## Lattice Git

${gitNotes}

## Lattice Database

${dbNotes}

Install from the Extensions view, or see [INSTALL.md](https://github.com/mustafaulker/lattice/blob/v${version}/docs/INSTALL.md).
`);
