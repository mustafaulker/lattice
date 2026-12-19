// Packages one extension, naming the VSIX after its own manifest version so a
// version bump never leaves a stale filename in the scripts. Also writes the
// third-party notices that ship next to the extension's own license.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { collectPackages, formatNotices } from './lib/notices.mjs';

const root = resolve(import.meta.dirname, '..');
const dir = resolve(process.cwd(), process.argv[2] ?? '.');
const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
const outDir = join(root, 'dist');
mkdirSync(outDir, { recursive: true });
writeFileSync(
  join(dir, 'THIRD_PARTY_NOTICES.txt'),
  formatNotices(manifest.displayName, collectPackages(dir, root)),
);
const out = join(outDir, `${manifest.name}-${manifest.version}.vsix`);
const args = ['--no-install', 'vsce', 'package', '--no-dependencies', '-o', out];
const options = { cwd: dir, stdio: 'inherit' };

if (process.platform === 'win32') {
  execFileSync('cmd.exe', ['/c', 'npx', ...args], options);
} else {
  execFileSync('npx', args, options);
}
