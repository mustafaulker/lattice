// Pure helpers behind the automated release flow: Conventional Commits
// validation, release planning and Keep a Changelog section rendering.

export const COMMIT_TYPES = [
  'feat',
  'fix',
  'perf',
  'refactor',
  'docs',
  'test',
  'build',
  'ci',
  'chore',
  'revert',
  'style',
];

const RELEASE_RULES = {
  feat: { bump: 'minor', section: 'Added' },
  fix: { bump: 'patch', section: 'Fixed' },
  perf: { bump: 'patch', section: 'Changed' },
  revert: { bump: 'patch', section: 'Changed' },
};

const SECTION_ORDER = ['Added', 'Changed', 'Fixed'];
const HEADER_RE =
  /^(?<type>[a-z]+)(?:\((?<scope>[a-z0-9][a-z0-9-]*)\))?(?<breaking>!)?: (?<description>\S.*)$/;
const BREAKING_FOOTER_RE = /^BREAKING[ -]CHANGE:\s+\S+/m;
const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_HEADER_LENGTH = 100;

export function parseCommitMessage(message) {
  const raw = String(message ?? '')
    .replace(/\r\n/g, '\n')
    .trim();
  const lines = raw.split('\n');
  const header = lines[0] ?? '';
  const errors = [];
  if (!raw) errors.push('commit message is empty');
  if (header.length > MAX_HEADER_LENGTH) {
    errors.push(`header is ${header.length} characters (maximum ${MAX_HEADER_LENGTH})`);
  }
  const match = raw ? HEADER_RE.exec(header) : null;
  if (raw && !match) {
    errors.push('header must match "type(scope)!: imperative summary" (Conventional Commits 1.0.0)');
  }
  let type;
  let scope = null;
  let description = '';
  let breaking = false;
  if (match) {
    type = match.groups.type;
    scope = match.groups.scope ?? null;
    description = match.groups.description;
    if (!COMMIT_TYPES.includes(type)) {
      errors.push(`unsupported type "${type}" (allowed: ${COMMIT_TYPES.join(', ')})`);
    }
    if (description.endsWith('.')) errors.push('summary must not end with a period');
    if (/\s$/.test(header)) errors.push('header must not end with whitespace');
    if (lines.length > 1 && lines[1].trim() !== '') {
      errors.push('separate the header from the body with a blank line');
    }
    breaking = match.groups.breaking === '!' || BREAKING_FOOTER_RE.test(lines.slice(1).join('\n'));
  }
  return {
    raw,
    header,
    type,
    scope,
    description,
    breaking,
    valid: errors.length === 0,
    errors,
  };
}

export function formatEntry(description) {
  const text = description
    .replace(/\s+\(#\d+\)$/, '')
    .trim()
    .replace(/\.+$/, '');
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

export function bumpVersion(version, bump) {
  const match = VERSION_RE.exec(version);
  if (!match) throw new Error(`Invalid version: ${version}`);
  const [major, minor, patch] = match.slice(1).map(Number);
  if (bump === 'major') return `${major + 1}.0.0`;
  if (bump === 'minor') return `${major}.${minor + 1}.0`;
  if (bump === 'patch') return `${major}.${minor}.${patch + 1}`;
  if (bump === 'none') return version;
  throw new Error(`Unknown bump: ${bump}`);
}

function emptyEntries() {
  return { Added: [], Changed: [], Fixed: [] };
}

function routeScope(scope) {
  if (scope === 'git') return ['git'];
  if (scope === 'db') return ['db'];
  return ['git', 'db'];
}

export function analyzeRelease({ currentVersion, commits, mode = 'auto', previousTag }) {
  if (!VERSION_RE.test(currentVersion ?? '')) throw new Error(`Invalid current version: ${currentVersion}`);
  if (mode !== 'auto' && mode !== 'major') throw new Error(`Unknown release mode: ${mode}`);
  const tag = previousTag ?? `v${currentVersion}`;
  const records = commits.map((commit, index) =>
    typeof commit === 'string' ? { hash: `commit-${index + 1}`, message: commit } : commit,
  );
  const parsedCommits = records.map((record) => {
    const parsed = parseCommitMessage(record.message);
    if (!parsed.valid) {
      throw new Error(
        `Commit ${record.hash} does not follow Conventional Commits:\n${parsed.errors
          .map((error) => `  - ${error}`)
          .join('\n')}`,
      );
    }
    return { ...parsed, hash: record.hash };
  });
  const breaking = parsedCommits.some((commit) => commit.breaking);
  if (mode === 'auto' && breaking) {
    throw new Error(
      `Breaking change detected since ${tag}; automated releases only create minor and patch versions. ` +
        `Run the Release workflow manually with bump=major (gh workflow run release.yml -f bump=major).`,
    );
  }
  if (mode === 'major' && parsedCommits.length === 0) {
    throw new Error(`No commits found since ${tag}; nothing to release.`);
  }
  let bump = 'none';
  if (mode === 'major') bump = 'major';
  else if (parsedCommits.some((commit) => commit.type === 'feat')) bump = 'minor';
  else if (parsedCommits.some((commit) => ['fix', 'perf', 'revert'].includes(commit.type))) {
    bump = 'patch';
  }
  if (bump === 'none') {
    return {
      skip: true,
      bump,
      previousVersion: currentVersion,
      nextVersion: currentVersion,
      previousTag: tag,
      breaking,
      changelogs: null,
      commits: parsedCommits,
    };
  }
  const nextVersion = bumpVersion(currentVersion, bump);
  const entries = { git: emptyEntries(), db: emptyEntries() };
  const add = (extension, section, text) => {
    const list = entries[extension][section];
    if (!list.includes(text)) list.push(text);
  };
  for (const commit of parsedCommits) {
    if (commit.breaking) {
      const text = `**Breaking:** ${formatEntry(commit.description)}`;
      for (const extension of routeScope(commit.scope)) add(extension, 'Changed', text);
      continue;
    }
    const rule = RELEASE_RULES[commit.type];
    if (!rule) continue;
    const text = formatEntry(commit.description);
    for (const extension of routeScope(commit.scope)) add(extension, rule.section, text);
  }
  for (const extension of ['git', 'db']) {
    if (SECTION_ORDER.every((section) => entries[extension][section].length === 0)) {
      add(extension, 'Changed', 'No user-facing changes.');
    }
  }
  return {
    skip: false,
    bump,
    previousVersion: currentVersion,
    nextVersion,
    previousTag: tag,
    breaking,
    changelogs: entries,
    commits: parsedCommits,
  };
}

function renderHeading(version, date) {
  if (!DATE_RE.test(date ?? '')) throw new Error(`Invalid changelog date: ${date}`);
  return `## [${version}] - ${date}`;
}

export function renderChangelogSection(version, date, entries) {
  const blocks = [renderHeading(version, date)];
  for (const section of SECTION_ORDER) {
    const items = entries?.[section] ?? [];
    if (items.length === 0) continue;
    blocks.push(`### ${section}\n\n${items.map((item) => `- ${item}`).join('\n')}`);
  }
  if (blocks.length === 1) throw new Error(`No changelog entries for ${version}`);
  return blocks.join('\n\n');
}

export function insertChangelogSection(changelog, version, date, entries) {
  const escapedVersion = version.replaceAll('.', '\\.');
  const existing = new RegExp(`^## \\[?${escapedVersion}\\]?(?:\\s|$)`, 'm');
  if (existing.test(changelog)) throw new Error(`Changelog already contains version ${version}`);
  const heading = /^## \[Unreleased\][^\n]*\n?/m.exec(changelog);
  if (!heading) throw new Error('Changelog does not contain a "## [Unreleased]" section');
  const rest = changelog.slice(heading.index + heading[0].length);
  const nextHeading = /^## /m.exec(rest);
  const end = nextHeading ? nextHeading.index : rest.length;
  const before = changelog.slice(0, heading.index + heading[0].length).trimEnd();
  const after = rest.slice(end).trim();
  // Notes written by hand under Unreleased replace the entries made from commit titles.
  const notes = rest.slice(0, end).trim();
  const section = notes
    ? `${renderHeading(version, date)}\n\n${notes}`
    : renderChangelogSection(version, date, entries);
  return after ? `${before}\n\n${section}\n\n${after}\n` : `${before}\n\n${section}\n`;
}

// Finds the commit a version was released from: its release commit on the first-parent history, matched to the
// version tag by tree. The tag need not be an ancestor of HEAD, so a rewritten history still works.
export function findReleaseBase(git, version) {
  const tag = `v${version}`;
  let tagTree;
  try {
    tagTree = git(['rev-parse', '--verify', '--quiet', `${tag}^{tree}`]).trim();
  } catch {
    throw new Error(`Release tag ${tag} for version ${version} was not found.`);
  }
  const subject = `chore(release): ${version}`;
  const release = git(['log', '--first-parent', '--format=%H %T %s', 'HEAD'])
    .split('\n')
    .map((line) => line.split(' '))
    .find(([, , ...words]) => words.join(' ') === subject);
  if (!release) throw new Error(`No "${subject}" commit on the first-parent history of HEAD.`);
  const [base, tree] = release;
  if (tree !== tagTree) throw new Error(`"${subject}" commit ${base} does not match the content of ${tag}.`);
  return { tag, base };
}
