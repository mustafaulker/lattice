// Prepares the next version bump and changelog entries from conventional commits.
// Used by .github/workflows/release.yml and safe to preview with --dry-run.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { analyzeRelease, insertChangelogSection } from './lib/release.mjs';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const allowedArgs = new Set(['--major', '--dry-run']);
const unknownArgs = args.filter((arg) => !allowedArgs.has(arg));
if (unknownArgs.length > 0) {
  console.error('usage: node tools/prepare-release.mjs [--major] [--dry-run]');
  process.exit(2);
}
const major = args.includes('--major');
const dryRun = args.includes('--dry-run');

function fail(message) {
  console.error(message);
  if (process.env.GITHUB_ACTIONS === 'true') {
    console.error(`::error::${String(message).split('\n')[0]}`);
  }
  process.exit(1);
}

function git(gitArgs) {
  return execFileSync('git', gitArgs, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function writeOutputs(values) {
  const target = process.env.GITHUB_OUTPUT;
  if (!target) return;
  const lines = Object.entries(values).map(([key, value]) => `${key}=${value}`);
  appendFileSync(target, `${lines.join('\n')}\n`);
}

const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const currentVersion = manifest.version;
let previousTag;
try {
  previousTag = git(['describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*']).trim();
} catch {
  fail('No release tag (v*) found in history; cannot compute the release range.');
}
const tagVersion = previousTag.replace(/^v/, '');
if (tagVersion !== currentVersion) {
  fail(
    `package.json version ${currentVersion} does not match the latest release tag ${previousTag}. ` +
      'Restore the manifest version or remove the stray tag before releasing.',
  );
}

let log;
try {
  log = git(['log', '--reverse', '--no-merges', '--format=%H%x1f%B%x1e', `${previousTag}..HEAD`]);
} catch (error) {
  fail(`Could not read commits since ${previousTag}: ${error.message}`);
}
const commits = log
  .split('\x1e')
  .map((chunk) => chunk.replace(/^\n+/, ''))
  .filter(Boolean)
  .map((chunk) => {
    const separator = chunk.indexOf('\x1f');
    return {
      hash: chunk.slice(0, separator).trim(),
      message: chunk.slice(separator + 1).replace(/\n+$/, ''),
    };
  });

let plan;
try {
  plan = analyzeRelease({
    currentVersion,
    commits,
    mode: major ? 'major' : 'auto',
    previousTag,
  });
} catch (error) {
  fail(error.message);
}

if (dryRun) {
  console.log(
    JSON.stringify(
      {
        skip: plan.skip,
        bump: plan.bump,
        previousVersion: plan.previousVersion,
        nextVersion: plan.nextVersion,
        previousTag,
        commits: plan.commits.map((commit) => ({
          hash: commit.hash,
          type: commit.type,
          scope: commit.scope,
          breaking: commit.breaking,
          description: commit.description,
        })),
        changelogs: plan.changelogs,
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

if (plan.skip) {
  console.log(`No release-worthy commits since ${previousTag}; skipping release.`);
  writeOutputs({ skip: 'true' });
  process.exit(0);
}

try {
  execFileSync(process.execPath, [join(root, 'tools/bump-version.mjs'), plan.nextVersion], {
    cwd: root,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
} catch (error) {
  fail(`Could not bump versions to ${plan.nextVersion}: ${error.message}`);
}

const date = new Date().toISOString().slice(0, 10);
const changelogs = [
  ['git', 'extensions/git/CHANGELOG.md'],
  ['db', 'extensions/db/CHANGELOG.md'],
];
for (const [extension, relativePath] of changelogs) {
  const path = join(root, relativePath);
  const updated = insertChangelogSection(
    readFileSync(path, 'utf8'),
    plan.nextVersion,
    date,
    plan.changelogs[extension],
  );
  writeFileSync(path, updated);
}

writeOutputs({
  skip: 'false',
  version: plan.nextVersion,
  tag: `v${plan.nextVersion}`,
  bump: plan.bump,
  previous_tag: previousTag,
});
console.log(
  `Prepared Lattice ${plan.nextVersion} (${plan.bump}) from ${plan.commits.length} commits since ${previousTag}.`,
);
