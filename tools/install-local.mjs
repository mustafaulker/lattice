// Builds both extensions and installs them into an editor.
// Usage: npm run install:local -- [editor CLI, default: code]
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const editor = process.argv[2] ?? 'code';
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

// npm and editor CLIs are .cmd shims on Windows, which execFile can only start through cmd.exe.
function run(command, args) {
  if (process.platform === 'win32') {
    execFileSync('cmd.exe', ['/c', command, ...args], { cwd: root, stdio: 'inherit' });
    return;
  }
  execFileSync(command, args, { cwd: root, stdio: 'inherit' });
}

run('npm', ['run', 'package']);

for (const name of ['git', 'db']) {
  const manifest = JSON.parse(readFileSync(join(root, 'extensions', name, 'package.json'), 'utf8'));
  const vsix = join(root, 'dist', `${manifest.name}-${manifest.version}.vsix`);
  if (!existsSync(vsix)) throw new Error(`Missing ${vsix}`);
  run(editor, ['--install-extension', vsix, '--force']);
  console.log(`Installed ${manifest.name} ${manifest.version}`);
}

console.log(`Lattice ${version} installed with ${editor}. Reload the editor window to use it.`);
