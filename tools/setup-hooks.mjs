// Points local clones at the repository's commit-msg hook. Safe outside git.
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
try {
  const inside = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  if (inside === 'true') {
    execFileSync('git', ['config', 'core.hooksPath', '.githooks'], {
      cwd: root,
      stdio: 'ignore',
    });
  }
} catch {
  // Not a git checkout or git is unavailable; nothing to configure.
}
