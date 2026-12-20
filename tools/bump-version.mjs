// Writes a new version into every manifest and the lockfile.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const next = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(next ?? '')) {
  console.error('usage: node tools/bump-version.mjs <major.minor.patch>');
  process.exit(1);
}

const manifests = [
  'package.json',
  'packages/ui/package.json',
  'packages/protocol/package.json',
  'extensions/git/package.json',
  'extensions/db/package.json',
];
for (const path of manifests) {
  const text = readFileSync(path, 'utf8');
  const updated = text.replace(/("version":\s*)"\d+\.\d+\.\d+"/, `$1"${next}"`);
  if (updated === text) {
    console.error(`no version field in ${path}`);
    process.exit(1);
  }
  writeFileSync(path, updated);
}

const npmArgs = ['install', '--package-lock-only', '--ignore-scripts'];
if (process.platform === 'win32') {
  execFileSync('cmd.exe', ['/c', 'npm', ...npmArgs], { stdio: 'ignore' });
} else {
  execFileSync('npm', npmArgs, { stdio: 'ignore' });
}
console.log(`version ${next}`);
