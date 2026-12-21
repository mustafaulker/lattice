import { execFile, spawn, type ExecFileException } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import type {
  FileDiff,
  GitActionResult,
  GitAddRemoteParams,
  GitApplyPatchResult,
  GitAutoFetchTags,
  GitBlameLine,
  GitBlameResult,
  GitBranchParams,
  GitChangeStatus,
  GitCheckoutParams,
  GitCommitFile,
  GitContainingBranch,
  GitCommitFilesParams,
  GitCommitParams,
  GitCompareParams,
  GitCompareResult,
  GitConsoleEntry,
  GitDeleteBranchParams,
  GitDeleteBranchesParams,
  GitDiscardManyParams,
  GitDiscardParams,
  GitDropParams,
  GitFileChangesParams,
  GitFileDiffParams,
  GitFileHistoryResult,
  GitFixupParams,
  GitHunkSelection,
  GitInteractiveRebaseParams,
  GitLineSelection,
  GitLogParams,
  GitLogResult,
  GitMergeParams,
  GitOperation,
  GitPatchParams,
  GitPathParam,
  GitPullParams,
  GitPushParams,
  GitRebaseCommit,
  GitRebaseParams,
  GitRebasePlan,
  GitRebasePlanParams,
  GitRebaseStep,
  GitRef,
  GitReflogEntry,
  GitResolveConflictParams,
  GitRenameBranchParams,
  GitInsights,
  GitRepoState,
  GitResetParams,
  GitSquashParams,
  GitStashEntry,
  GitStashParams,
  GitStatusEntry,
  GitTagParams,
  GitWorktree,
  GitWorktreeAddParams,
  GitWorktreeRemoveParams,
} from '@lattice/protocol';
import { buildLinePatch, buildPatch, parseUnifiedDiff, unquotePath } from '@lattice/protocol';

interface GitRunOptions {
  input?: string | Buffer;
  /** Milliseconds; 0 waits for as long as the command needs. */
  timeout?: number;
  env?: Record<string, string>;
  /** Settings for this command only, as `key=value`. */
  config?: string[];
  /** `latin1` keeps every byte of files that are not UTF-8. Defaults to `utf8`. */
  encoding?: 'utf8' | 'latin1';
  /** Log this command to the Git console even when it is normally quiet. */
  forceLog?: boolean;
  /** Hide this command from the Git console even when it normally logs. */
  quiet?: boolean;
}

export interface GitFetchOptions {
  /** Remote name. When omitted, `all` picks every remote or Git's default remote. */
  remote?: string;
  /** Fetch every configured remote (`--all`). Defaults to true when no remote is named. */
  all?: boolean;
  /** Delete remote-tracking branches gone from the remote (`--prune`). Defaults to true. */
  prune?: boolean;
  /** Tag handling: Git's default auto-follow, `--tags` or `--no-tags`. */
  tags?: GitAutoFetchTags;
  timeoutMs?: number;
  /** Runs without the user asking for it. */
  background?: boolean;
}

const REF_FORMAT =
  '%(refname)%00%(objectname)%00%(*objectname)%00%(HEAD)%00%(upstream:short)%00%(upstream:track)%00%(subject)%00%(authoremail)';

const LOGGED_COMMANDS = new Set([
  'add',
  'restore',
  'rm',
  'clean',
  'reset',
  'apply',
  'commit',
  'fetch',
  'pull',
  'push',
  'switch',
  'checkout',
  'branch',
  'merge',
  'rebase',
  'cherry-pick',
  'revert',
  'tag',
  'stash',
  'worktree',
  'remote',
]);

/** Commands that write the working tree or the index. Stopping one halfway leaves files half updated. */
const UNLIMITED_COMMANDS = new Set([
  'add',
  'apply',
  'checkout',
  'cherry-pick',
  'clean',
  'commit',
  'merge',
  'pull',
  'rebase',
  'reset',
  'restore',
  'revert',
  'rm',
  'stash',
  'switch',
  'worktree',
]);

const READ_TIMEOUT_MS = 45_000;
/** Discards and resets leave work inside submodules alone. */
const KEEP_SUBMODULES = ['submodule.recurse=false'];
const NO_GIT = 'Git was not found on the PATH.';

/** Fixed `a/` and `b/` prefixes, because hunks are applied again and users can configure others. */
const PATCH_FORMAT = ['--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/'];

const STALE_SELECTION = 'This file changed after its diff was loaded. Review the new diff and select again.';

/** Commands worth showing in the Git console: mutations and user-visible operations. */
function shouldLogCommand(args: string[]): boolean {
  const command = args[0];
  if (!command) return false;
  if (command === 'stash' && (args[1] === 'list' || args[1] === undefined)) return false;
  if (command === 'worktree' && args[1] === 'list') return false;
  return LOGGED_COMMANDS.has(command);
}

function quoteArg(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Splits a typed `git …` line into argv without a shell. */
export function tokenizeGitCommand(input: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let started = false;
  for (let index = 0; index < input.length; index++) {
    const char = input[index]!;
    if (quote) {
      if (char === quote) {
        quote = null;
      } else if (char === '\\' && quote === '"' && index + 1 < input.length) {
        current += input[++index]!;
      } else {
        current += char;
      }
      started = true;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      started = true;
      continue;
    }
    if (char === '\\' && index + 1 < input.length) {
      current += input[++index]!;
      started = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (started) {
        tokens.push(current);
        current = '';
        started = false;
      }
      continue;
    }
    current += char;
    started = true;
  }
  if (started) tokens.push(current);
  return tokens;
}

export interface GitCommandResult {
  stdout: string;
  stderr: string;
  code: number;
}

export class GitError extends Error {
  constructor(
    message: string,
    readonly stderr: string,
    readonly command: string,
  ) {
    super(message);
    this.name = 'GitError';
  }
}

const SHA_PATTERN = /^[0-9a-f]{4,40}$/i;

const REBASE_ACTIONS = new Set<string>(['pick', 'reword', 'squash', 'fixup', 'drop']);

const GIT_PREFIX = ['-c', 'core.quotePath=false', '-c', 'color.ui=false'];
const BASE_ENV = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  // `git status` would otherwise lock and rewrite the index, which the watcher reports as a change.
  GIT_OPTIONAL_LOCKS: '0',
};

export class GitService {
  readonly consoleEntries: GitConsoleEntry[] = [];
  private consoleSequence = 0;
  private rebaseHelper: { dir: string; env: Record<string, string>; config: string[] } | null = null;

  constructor(readonly root: string) {}

  async clearConsole(): Promise<void> {
    this.consoleEntries.length = 0;
  }

  async getConsoleLog(): Promise<GitConsoleEntry[]> {
    return [...this.consoleEntries];
  }

  async runConsole(commandLine: string): Promise<GitConsoleEntry> {
    const tokens = tokenizeGitCommand(commandLine.trim());
    if (tokens[0] === 'git') tokens.shift();
    if (tokens.length === 0) throw new GitError('Enter a git command.', '', 'git');
    const result = await this.run(tokens, {
      ...(UNLIMITED_COMMANDS.has(tokens[0]!) ? {} : { timeout: 120_000 }),
      forceLog: true,
    });
    const entry = this.consoleEntries.at(-1);
    if (entry) return entry;
    return this.recordConsole(tokens, result, 0);
  }

  static async discover(start: string): Promise<GitService | null> {
    const result = await execGit(start, ['rev-parse', '--show-toplevel']);
    if (result.code !== 0) return null;
    const root = result.stdout.trim();
    if (!root) return null;
    return new GitService(root);
  }

  async run(args: string[], options: GitRunOptions = {}): Promise<GitCommandResult> {
    const started = Date.now();
    const config = (options.config ?? []).flatMap((entry) => ['-c', entry]);
    const timeout = options.timeout ?? (UNLIMITED_COMMANDS.has(args[0] ?? '') ? 0 : READ_TIMEOUT_MS);
    const result = await execGit(this.root, [...GIT_PREFIX, ...config, ...args], { ...options, timeout });
    if (!options.quiet && (options.forceLog || shouldLogCommand(args))) {
      this.recordConsole(args, result, Date.now() - started);
    }
    return result;
  }

  /** Writes the output of a command to a file, for content of any size. */
  async runToFile(args: string[], target: string): Promise<GitCommandResult> {
    const command = await gitCommand();
    if (!command) return { stdout: '', stderr: NO_GIT, code: -1 };
    const file = await fs.open(target, 'wx');
    try {
      return await new Promise((resolve) => {
        const child = spawn(command, [...GIT_PREFIX, ...args], {
          cwd: this.root,
          env: BASE_ENV,
          stdio: ['ignore', file.fd, 'pipe'],
          windowsHide: true,
        });
        let stderr = '';
        child.stderr!.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
        child.once('error', (error) => resolve({ stdout: '', stderr: error.message, code: -1 }));
        child.once('close', (code) => resolve({ stdout: '', stderr, code: code ?? -1 }));
      });
    } finally {
      await file.close();
    }
  }

  private recordConsole(args: string[], result: GitCommandResult, durationMs: number): GitConsoleEntry {
    const output = [result.stdout, result.stderr]
      .map((part) => part.trim())
      .filter(Boolean)
      .join('\n')
      .slice(0, 20_000);
    const entry: GitConsoleEntry = {
      id: ++this.consoleSequence,
      command: `git ${args.map(quoteArg).join(' ')}`,
      output,
      code: result.code,
      time: Math.floor(Date.now() / 1000),
      durationMs,
    };
    this.consoleEntries.push(entry);
    if (this.consoleEntries.length > 200) this.consoleEntries.splice(0, this.consoleEntries.length - 200);
    return entry;
  }

  /** Local and remote branches whose history contains `sha`, newest refs first. */
  async branchesContaining(sha: string): Promise<GitContainingBranch[]> {
    const result = await this.run([
      'for-each-ref',
      '--contains',
      assertRef(sha),
      '--format=%(refname:short)%00%(refname)%00%(HEAD)',
      'refs/heads',
      'refs/remotes',
    ]);
    if (result.code !== 0) return [];
    return result.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [name = '', full = '', head = ''] = line.split('\u0000');
        // `origin/HEAD` is a symbolic pointer, not a place the commit lives.
        if (name.endsWith('/HEAD')) return null;
        return {
          name,
          kind: (full.startsWith('refs/remotes/') ? 'remote' : 'local') as 'remote' | 'local',
          ...(head === '*' ? { isCurrent: true } : {}),
        };
      })
      .filter((branch): branch is GitContainingBranch => branch !== null)
      .sort((a, b) => Number(!!b.isCurrent) - Number(!!a.isCurrent) || a.name.localeCompare(b.name));
  }

  /** Who committed when, and which files change most, on the current branch. */
  async insights(): Promise<GitInsights> {
    const limit = 20_000;
    const [log, names] = await Promise.all([
      this.run(['log', '--since=53.weeks', '-n', String(limit), '--format=%at%x00%aN%x00%aE', 'HEAD', '--']),
      this.run([
        'log',
        '--no-merges',
        '--since=90.days',
        '-n',
        '2000',
        '--format=',
        '--name-only',
        '-z',
        'HEAD',
        '--',
      ]),
    ]);
    const authors: GitInsights['authors'] = [];
    const positions = new Map<string, number>();
    const commits = log.stdout
      .split('\n')
      .filter(Boolean)
      .map((line): [number, number] => {
        const [time, name = '', email = ''] = line.split('\0');
        const key = email.toLowerCase();
        if (!positions.has(key)) positions.set(key, authors.push({ name, email }) - 1);
        return [Number(time), positions.get(key)!];
      });
    const counts = new Map<string, number>();
    for (const name of names.stdout.split('\0')) if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
    const files = [...counts]
      .sort(([, a], [, b]) => b - a)
      .slice(0, 12)
      .map(([file, count]) => ({ path: file, commits: count }));
    return { authors, commits, files, truncated: commits.length >= limit };
  }

  /** The `%G?` signature letter. Git starts gpg or ssh for it, so the log does not include it. */
  async commitSignature(sha: string): Promise<string> {
    const result = await this.run(['log', '-n', '1', '--format=%G?', assertSha(sha), '--']);
    return result.stdout.trim() || 'N';
  }

  /** A file as it looked at `sha`; null when the path did not exist there. */
  async fileAtRevision(sha: string, path: string): Promise<string | null> {
    const result = await this.run(['show', `${assertRef(sha)}:${path}`]);
    return result.code === 0 ? result.stdout : null;
  }

  async getState(): Promise<GitRepoState> {
    const [status, refsRaw, remotesRaw, userName, userEmail, head, gitDir, template] = await Promise.all([
      this.run(['status', '--porcelain=v2', '--branch', '--show-stash', '-z']),
      this.run(['for-each-ref', `--format=${REF_FORMAT}`]),
      this.run(['remote', '-v'], { quiet: true }),
      this.run(['config', '--get', 'user.name']),
      this.run(['config', '--get', 'user.email']),
      this.run(['rev-parse', '--verify', 'HEAD']),
      this.run(['rev-parse', '--absolute-git-dir']),
      this.readCommitTemplate(),
    ]);

    if (status.code !== 0) {
      throw new GitError('Could not read the repository status.', status.stderr, 'git status');
    }
    const parsed = parseStatusV2(status.stdout);
    const refs = parseRefs(refsRaw.stdout);
    const remotes = parseRemotes(remotesRaw.stdout);
    const headSha = head.code === 0 ? head.stdout.trim() : null;
    const operation = await detectOperation(gitDir.stdout.trim());
    const entries = parsed.entries;

    return {
      isRepo: true,
      root: this.root,
      name: path.basename(this.root),
      head: headSha,
      branch: parsed.branch,
      detached: parsed.detached,
      upstream: parsed.upstream,
      ahead: parsed.ahead,
      behind: parsed.behind,
      entries,
      refs,
      stashCount: parsed.stash,
      operation,
      conflicted: entries.some((e) => e.conflicted),
      remotes,
      user:
        userName.code === 0 || userEmail.code === 0
          ? { name: userName.stdout.trim(), email: userEmail.stdout.trim() }
          : null,
      hasCommits: headSha !== null,
      commitTemplate: template,
    };
  }

  private async readCommitTemplate(): Promise<string | null> {
    const configured = await this.run(['config', '--get', 'commit.template']);
    const configuredPath = configured.stdout.trim();
    if (configured.code !== 0 || !configuredPath) return null;
    const target = path.isAbsolute(configuredPath) ? configuredPath : path.resolve(this.root, configuredPath);
    try {
      return await fs.readFile(target, 'utf8');
    } catch {
      return null;
    }
  }

  async resolveRevision(ref: string): Promise<string | null> {
    const value = assertRef(ref.trim());
    const result = await this.run(['rev-parse', '--verify', '--quiet', `${value}^{commit}`]);
    if (result.code !== 0) return null;
    const sha = result.stdout.trim();
    return SHA_PATTERN.test(sha) ? sha : null;
  }

  async getLog(params: GitLogParams): Promise<GitLogResult> {
    const limit = Math.max(1, Math.min(params.limit, 20_000));
    const args = [
      'log',
      params.sort === 'date' ? '--date-order' : '--topo-order',
      '--parents',
      '-n',
      String(limit + 1),
    ];
    if (params.firstParent) args.push('--first-parent');
    if (params.noMerges) args.push('--no-merges');
    if (params.author) args.push(`--author=${params.author}`);
    if (params.since) args.push(`--since=${params.since}`);
    if (params.until) args.push(`--until=${params.until}`);
    if (params.all) {
      // --exclude only applies to refs listed after it.
      args.push('--exclude=refs/stash', '--exclude=refs/notes/*', '--all');
    } else if (params.unpushed) {
      // Local commits the upstream does not have. A branch without an upstream
      // treats its whole history as unpushed, which matches what a push would do.
      const upstream = await this.run(['rev-parse', '--verify', '--quiet', '@{upstream}']);
      args.push(upstream.code === 0 ? '@{upstream}..HEAD' : assertRef(params.branch ?? 'HEAD'));
    } else {
      args.push(assertRef(params.branch ?? 'HEAD'));
    }
    args.push('--format=%H%x00%P%x00%an%x00%ae%x00%at%x00%ct%x00%s%x00%b%x1e');
    // Without `--`, a branch named like a folder is ambiguous.
    args.push('--');
    if (params.path) args.push(params.path);

    const [log, refsRaw, head] = await Promise.all([
      this.run(args),
      this.run(['for-each-ref', `--format=${REF_FORMAT}`]),
      this.run(['rev-parse', '--verify', 'HEAD']),
    ]);
    if (log.code !== 0)
      throw new GitError('Could not read the Git log.', log.stderr, `git ${args.join(' ')}`);

    const refs = parseRefs(refsRaw.stdout);
    const headSha = head.code === 0 ? head.stdout.trim() : null;
    const all = parseLog(log.stdout, refs, headSha);
    const commits = all.slice(0, limit);
    return { commits, refs, hasMore: all.length > limit };
  }

  /**
   * Recent reflog entries, newest first. `--date=unix` turns the selector into
   * `HEAD@{<epoch>}`, which gives the entry time instead of the commit time.
   */
  async getReflog(limit = 200): Promise<GitReflogEntry[]> {
    const count = Math.max(1, Math.min(limit, 2000));
    const result = await this.run([
      'reflog',
      'show',
      '--date=unix',
      '-n',
      String(count),
      '--format=%H%x00%gd%x00%gs',
    ]);
    if (result.code !== 0) return [];
    return result.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line, index) => {
        const [sha = '', selector = '', subject = ''] = line.split('\0');
        const stamped = Number(selector.replace(/^.*@\{(-?\d+)\}$/, '$1'));
        const action = subject.includes(':') ? subject.slice(0, subject.indexOf(':')).trim() : 'update';
        return {
          sha,
          selector: `HEAD@{${index}}`,
          action,
          subject,
          time: Number.isFinite(stamped) ? stamped * 1000 : 0,
        } satisfies GitReflogEntry;
      })
      .filter((entry) => entry.sha.length > 0);
  }

  /**
   * Commit and the revision to diff it against: the named parent, or the first
   * parent for merge commits; null for a root commit.
   */
  private async commitDiffBase(
    sha: string,
    parent?: string,
  ): Promise<{ revision: string; base: string | null }> {
    const revision = assertSha(sha);
    if (parent) return { revision, base: assertSha(parent) };
    const parents = await this.run(['rev-list', '--parents', '-n', '1', revision]);
    const hasParent = parents.stdout.trim().split(/\s+/).length > 1;
    return { revision, base: hasParent ? `${revision}^` : null };
  }

  async getCommitFiles(params: GitCommitFilesParams): Promise<GitCommitFile[]> {
    // diff-tree stays silent for merge commits; diff against the first parent
    // matches what getCommitDiff shows for the same commit.
    const { revision, base } = await this.commitDiffBase(params.sha, params.parent);
    const [nameStatus, numstat] = base
      ? await Promise.all([
          this.run(['diff', '--name-status', '-z', '-M', base, revision]),
          this.run(['diff', '--numstat', '-z', '-M', base, revision]),
        ])
      : await Promise.all([
          this.run(['diff-tree', '--no-commit-id', '--root', '-r', '-M', '--name-status', '-z', revision]),
          this.run(['diff-tree', '--no-commit-id', '--root', '-r', '-M', '--numstat', '-z', revision]),
        ]);
    const stats = parseNumstat(numstat.stdout);
    const files = parseNameStatusZ(nameStatus.stdout);
    return files.map((file) => {
      const stat = stats.get(file.path) ?? (file.origPath ? stats.get(file.origPath) : undefined);
      return {
        ...file,
        additions: stat?.additions ?? null,
        deletions: stat?.deletions ?? null,
        binary: stat?.binary ?? false,
      };
    });
  }

  async getCommitDiff(sha: string, parent?: string): Promise<FileDiff[]> {
    const { revision, base } = await this.commitDiffBase(sha, parent);
    const args = base
      ? ['diff', ...PATCH_FORMAT, '--unified=3', base, revision]
      : ['show', '--format=', ...PATCH_FORMAT, '--unified=3', revision];
    const result = await this.run(args);
    if (result.code !== 0)
      throw new GitError('Could not read the commit diff.', result.stderr, `git ${args.join(' ')}`);
    return parseUnifiedDiff(result.stdout);
  }

  async getFileDiff(params: GitFileDiffParams): Promise<FileDiff | null> {
    const { path, scope } = params;
    // Git shows a conflict with one column per side; against HEAD it reads like any other change.
    const conflict = scope === 'worktree' && (await this.run(['ls-files', '-u', '--', literalPath(path)]));
    const shown: GitFileDiffParams =
      conflict && conflict.stdout ? { path, scope: 'compare', base: 'HEAD', workingTree: true } : params;
    return (await this.readFileDiff(shown))?.diff ?? null;
  }

  /**
   * The diff as shown, and the same diff with one character per byte. Patches are built from the
   * second one, because decoding a file that is not UTF-8 replaces the bytes it cannot read.
   */
  private async readFileDiff(params: GitFileDiffParams): Promise<{ diff: FileDiff; bytes: FileDiff } | null> {
    const paths = diffPathArgs(params.path, params.origPath).map(literalPath);
    let args: string[];

    if (params.scope === 'worktree') {
      const tracked = await this.run(['ls-files', '--error-unmatch', '--', literalPath(params.path)]);
      if (tracked.code !== 0) {
        const ignored = await this.run(['check-ignore', '-q', '--', params.path]);
        const diff = ignored.code === 1 ? await synthesizeUntrackedDiff(this.root, params.path) : null;
        return diff && { diff, bytes: diff };
      }
      args = ['diff', ...PATCH_FORMAT, '--unified=3', '--', ...paths];
    } else if (params.scope === 'staged') {
      args = ['diff', '--cached', ...PATCH_FORMAT, '--unified=3', '--', ...paths];
    } else if (params.scope === 'compare') {
      args = ['diff', ...PATCH_FORMAT, '--unified=3', '-M', ...compareRange(params), '--', ...paths];
    } else {
      if (!params.sha) throw new GitError('A commit SHA is required.', '', 'git diff');
      const { revision, base } = await this.commitDiffBase(params.sha, params.parent);
      args = base
        ? ['diff', ...PATCH_FORMAT, '--unified=3', base, revision, '--', ...paths]
        : ['show', '--format=', ...PATCH_FORMAT, '--unified=3', revision, '--', ...paths];
    }

    const result = await this.run(args, { encoding: 'latin1' });
    if (result.code !== 0 && result.code !== 1) {
      throw new GitError('Could not read the file diff.', result.stderr, `git ${args.join(' ')}`);
    }
    const files = parseUnifiedDiff(Buffer.from(result.stdout, 'latin1').toString('utf8'));
    const match = files.findIndex(
      (f) =>
        f.path === params.path ||
        f.oldPath === params.origPath ||
        f.oldPath === params.path ||
        f.newPath === params.path,
    );
    const index = Math.max(0, match);
    const diff = files[index];
    const bytes = parseUnifiedDiff(result.stdout)[index];
    if (!diff || !bytes) return null;
    // Both hold the same hunks in the same order; the ids come from the version the user sees.
    const hunks = bytes.hunks.map((hunk, at) => ({ ...hunk, id: diff.hunks[at]?.id ?? hunk.id }));
    return { diff, bytes: { ...bytes, hunks } };
  }

  async stage(entries: GitPathParam[]): Promise<GitActionResult> {
    if (entries.length === 0) return { ok: true };
    // A staged rename no longer has its old name anywhere; only an unstaged one does.
    const origins = (await this.renameOrigins(entries)).filter((item) => item.indexed && !item.exists);
    return this.runOnPaths(['add', '-A'], [...entries, ...origins]);
  }

  async unstage(entries: GitPathParam[]): Promise<GitActionResult> {
    if (entries.length === 0) return { ok: true };
    const head = await this.run(['rev-parse', '--verify', '--quiet', 'HEAD']);
    // Before the first commit there is nothing to restore from. -f only drops the index entry here.
    if (head.code === 1) return this.runOnPaths(['rm', '-r', '-f', '--cached', '--quiet'], entries);
    const origins = (await this.renameOrigins(entries)).filter((item) => !item.indexed);
    return this.runOnPaths(['restore', '--staged'], [...entries, ...origins]);
  }

  /** Runs `git <args> -- <paths>`, split up where one command line could not hold every path. */
  private async runOnPaths(args: string[], entries: Array<{ path: string }>): Promise<GitActionResult> {
    for (const batch of batchPaths(entries.map((entry) => entry.path))) {
      const result = await this.run([...args, '--', ...batch], { config: KEEP_SUBMODULES });
      if (result.code !== 0) return failure(result, `git ${args.join(' ')}`);
    }
    return { ok: true };
  }

  /** The old names of renamed entries, and whether the index and the working tree still have them. */
  private async renameOrigins(
    entries: GitPathParam[],
  ): Promise<Array<{ path: string; indexed: boolean; exists: boolean }>> {
    const paths = [...new Set(entries.flatMap((entry) => (entry.origPath ? [entry.origPath] : [])))];
    if (paths.length === 0) return [];
    const indexed = await this.trackedFiles(paths);
    return Promise.all(
      paths.map(async (item) => ({
        path: item,
        indexed: indexed.has(item),
        exists: await exists(path.join(this.root, item)),
      })),
    );
  }

  /** The files in the index that match `paths`. */
  private async trackedFiles(paths: string[]): Promise<Set<string>> {
    const files = new Set<string>();
    for (const batch of batchPaths(paths)) {
      const result = await this.run(['ls-files', '-z', '--', ...batch]);
      if (result.code !== 0) throw new GitError('Could not read the index.', result.stderr, 'git ls-files');
      for (const file of result.stdout.split('\0')) if (file) files.add(file);
    }
    return files;
  }

  async discard(params: GitDiscardParams): Promise<GitActionResult> {
    const target = safeJoin(this.root, params.path);
    if (!target) return { ok: false, message: 'Path is outside the repository.' };
    const file = literalPath(params.path);
    const tracked = await this.run(['ls-files', '--error-unmatch', '--', file]);
    if (tracked.code === 1) return this.discardUntracked(params.path, target);
    if (tracked.code !== 0) return failure(tracked, `git ls-files -- ${params.path}`);

    const origins = await this.renameOrigins([params]);
    if (params.scope === 'worktree') {
      const moved = origins.filter((item) => item.indexed && !item.exists);
      return this.runOnPaths(['restore', '--worktree'], [params, ...moved]);
    }

    const head = await this.run(['rev-parse', '--verify', '--quiet', 'HEAD']);
    if (head.code === 1) return this.runOnPaths(['rm', '-r', '-f', '--quiet'], [params]);

    const renamed = origins.filter((item) => !item.indexed);
    const occupied = renamed.find((item) => item.exists);
    if (occupied) {
      const oldTarget = path.join(this.root, occupied.path);
      if (!(await isSameFile(oldTarget, target))) {
        return {
          ok: false,
          message: `“${occupied.path}” exists again as a new file. Move it away first, so it is not overwritten.`,
        };
      }
      // The rename only changed case, and this file system ignores case. One restore would write the
      // old name and then delete the new one, which is the same file.
      await fs.rename(target, oldTarget);
      const staged = await this.runOnPaths(['restore', '--source=HEAD', '--staged'], [params, ...renamed]);
      return staged.ok ? this.runOnPaths(['restore', '--worktree'], renamed) : staged;
    }
    return this.runOnPaths(['restore', '--source=HEAD', '--staged', '--worktree'], [params, ...renamed]);
  }

  /** `git clean` leaves ignored files and nested repositories alone; report what it left. */
  private async discardUntracked(name: string, target: string): Promise<GitActionResult> {
    const result = await this.runOnPaths(['clean', '-f', '-d', '--quiet'], [{ path: name }]);
    if (!result.ok || !(await exists(target))) return result;
    if (await exists(path.join(target, '.git'))) {
      return {
        ok: false,
        message: `Kept “${name}” because it is a separate Git repository. Delete the folder yourself if you no longer need it.`,
      };
    }
    return { ok: true, message: `Kept the ignored files and nested repositories in “${name}”.` };
  }

  async stageHunks(selection: GitHunkSelection): Promise<GitActionResult> {
    return this.applyHunks(await this.patchDiff(selection, 'worktree'), selection.hunkIds, 'stage');
  }

  async unstageHunks(selection: GitHunkSelection): Promise<GitActionResult> {
    return this.applyHunks(await this.patchDiff(selection, 'staged'), selection.hunkIds, 'unstage');
  }

  async stageLines(selection: GitLineSelection): Promise<GitActionResult> {
    return this.applyLines(await this.patchDiff(selection, 'worktree'), selection.hunks, 'stage');
  }

  async unstageLines(selection: GitLineSelection): Promise<GitActionResult> {
    return this.applyLines(await this.patchDiff(selection, 'staged'), selection.hunks, 'unstage');
  }

  private async patchDiff(file: GitPathParam, scope: 'worktree' | 'staged'): Promise<FileDiff | null> {
    const result = await this.readFileDiff({ path: file.path, origPath: file.origPath, scope });
    return result?.bytes ?? null;
  }

  private async applyLines(
    diff: FileDiff | null,
    hunks: Array<{ hunkId: string; lines: number[] }>,
    mode: 'stage' | 'unstage',
  ): Promise<GitActionResult> {
    if (!diff) return { ok: false, message: 'No diff found for this file. Refresh and try again.' };
    if (diff.binary) return { ok: false, message: 'Binary files can only be staged as a whole.' };
    if (diff.isNew || diff.isDeleted || diff.isRename) {
      return { ok: false, message: 'This file can only be staged as a whole.' };
    }
    if (hunks.every((hunk) => hunk.lines.length === 0)) {
      return { ok: false, message: 'Select at least one line.' };
    }
    const hunkIds = hunks.map((hunk) => hunk.hunkId);
    if (!hasHunks(diff, hunkIds)) return { ok: false, message: STALE_SELECTION };
    const patch = buildLinePatch(withoutMode(diff), hunks, mode);
    if (!patch.trim()) return { ok: false, message: 'The selected lines produced an empty patch.' };
    const args =
      mode === 'stage'
        ? ['apply', '--cached', '--recount', '--whitespace=nowarn', '-']
        : ['apply', '--cached', '--reverse', '--recount', '--whitespace=nowarn', '-'];
    const result = await this.run(args, { input: Buffer.from(patch, 'latin1') });
    if (result.code === 0) return { ok: true };
    return failure(result, `git ${args.join(' ')}`);
  }

  async discardHunks(selection: GitHunkSelection): Promise<GitActionResult> {
    return this.applyHunks(await this.patchDiff(selection, 'worktree'), selection.hunkIds, 'discard');
  }

  private async applyHunks(
    diff: FileDiff | null,
    hunkIds: string[],
    mode: 'stage' | 'unstage' | 'discard',
  ): Promise<GitActionResult> {
    if (!diff) return { ok: false, message: 'No diff found for this file. Refresh and try again.' };
    if (diff.binary) return { ok: false, message: 'Binary files can only be staged as a whole.' };
    if (diff.isNew || diff.isDeleted || diff.isRename) {
      return { ok: false, message: 'This file can only be staged as a whole.' };
    }
    if (hunkIds.length === 0) return { ok: false, message: 'Select at least one hunk.' };
    if (!hasHunks(diff, hunkIds)) return { ok: false, message: STALE_SELECTION };
    const patch = buildPatch(withoutMode(diff), hunkIds);
    if (!patch.trim()) return { ok: false, message: 'The selected hunks produced an empty patch.' };

    const args =
      mode === 'stage'
        ? ['apply', '--cached', '--whitespace=nowarn', '-']
        : mode === 'unstage'
          ? ['apply', '--cached', '--reverse', '--whitespace=nowarn', '-']
          : ['apply', '--reverse', '--whitespace=nowarn', '-'];
    const result = await this.run(args, { input: Buffer.from(patch, 'latin1') });
    if (result.code !== 0) {
      return {
        ok: false,
        message: 'Could not apply the selected hunks.',
        stderr: result.stderr.trim(),
      };
    }
    return { ok: true };
  }

  async commit(params: GitCommitParams): Promise<GitActionResult> {
    const message = params.message.trim();
    if (!message && !params.amend) return { ok: false, message: 'Enter a commit message.' };

    const args = ['commit'];
    if (params.amend) args.push('--amend');
    if (params.signoff) args.push('--signoff');
    if (params.noVerify) args.push('--no-verify');
    const author = params.author?.trim();
    if (author) {
      if (/[\r\n]/.test(author)) return { ok: false, message: 'The author must be a single line.' };
      args.push(`--author=${author}`);
    }
    const entries = params.paths ?? [];
    // The old name of a rename is part of the commit; the source of a copy is not.
    const origins = (await this.renameOrigins(entries)).filter((item) => !(item.indexed && item.exists));
    const paths = [...new Set([...entries, ...origins].map((entry) => entry.path).filter(Boolean))];
    // Untracked selections need an intent-to-add index entry so `commit --only`
    // accepts their pathspec; undo it when the commit itself fails.
    const intentToAdd: Array<{ path: string }> = [];
    if (entries.length > 0) {
      const tracked = await this.trackedFiles(paths);
      for (const file of paths) {
        const folder = file.endsWith('/') ? file : `${file}/`;
        if (tracked.has(file) || [...tracked].some((item) => item.startsWith(folder))) continue;
        const target = safeJoin(this.root, file);
        if (target && (await exists(target))) intentToAdd.push({ path: file });
      }
    }
    if (intentToAdd.length > 0) {
      const intent = await this.runOnPaths(['add', '-N'], intentToAdd);
      if (!intent.ok) return intent;
    }
    if (paths.length > 0) args.push('--only');
    if (message) args.push('-m', message);
    else if (params.amend) args.push('--no-edit');
    const pathspecs = paths.map(literalPath);
    // One commit cannot be split up, so a long list goes through standard input (Git 2.25).
    const fromInput = batchPaths(paths).length > 1;
    if (fromInput) args.push('--pathspec-from-file=-', '--pathspec-file-nul');
    else if (paths.length > 0) args.push('--', ...pathspecs);

    const result = await this.run(args, fromInput ? { input: pathspecs.join('\0') } : {});
    if (result.code !== 0) {
      if (intentToAdd.length > 0) await this.runOnPaths(['reset', '-q'], intentToAdd);
      return failure(result, `git ${args.join(' ')}`);
    }

    if (params.push) {
      const pushed = await this.push({});
      if (!pushed.ok) {
        return {
          ok: false,
          committed: true,
          message: 'The commit was created, but pushing failed.',
          stderr: pushed.stderr,
        };
      }
    }
    return { ok: true, committed: true, message: result.stdout.trim().split('\n')[0] };
  }

  /** Remote names configured in this repository, in config order. */
  async remoteNames(): Promise<string[]> {
    const result = await this.run(['remote'], { quiet: true });
    if (result.code !== 0) return [];
    return result.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  }

  /**
   * Remote a default fetch should use: the current branch's configured remote,
   * then origin, then the first configured remote.
   */
  async defaultRemote(): Promise<string | null> {
    const remotes = await this.remoteNames();
    if (remotes.length === 0) return null;
    const branch = await this.run(['symbolic-ref', '--quiet', '--short', 'HEAD'], { quiet: true });
    const name = branch.code === 0 ? branch.stdout.trim() : '';
    if (name) {
      const configured = await this.run(['config', '--get', `branch.${name}.remote`], { quiet: true });
      const remote = configured.code === 0 ? configured.stdout.trim() : '';
      if (remote && remotes.includes(remote)) return remote;
    }
    return remotes.includes('origin') ? 'origin' : remotes[0]!;
  }

  async fetch(options: GitFetchOptions = {}): Promise<GitActionResult> {
    const args = ['fetch'];
    if (options.tags === 'all') args.push('--tags');
    else if (options.tags === 'none') args.push('--no-tags');
    if (options.prune ?? true) args.push('--prune');
    if (options.remote) args.push(assertRef(options.remote));
    else if (options.all ?? true) args.push('--all');
    // A pull that starts in the meantime reads FETCH_HEAD, so leave it alone (Git 2.29).
    const background = options.background ? ['--no-write-fetch-head'] : [];
    const run = (extra: string[]) => this.run([...args, ...extra], { timeout: options.timeoutMs ?? 180_000 });
    let result = await run(background);
    if (options.background && result.code === 129) result = await run([]);
    if (result.code !== 0) return failure(result, `git ${args.join(' ')}`);
    return { ok: true, message: result.stderr.trim() };
  }

  /** Fetches the given refspecs from one remote, without tags; FETCH_HEAD then names the last one. */
  async fetchRefs(remote: string, refspecs: string[]): Promise<GitActionResult> {
    const args = ['fetch', '--no-tags', assertRef(remote), ...refspecs.map(assertRef)];
    const result = await this.run(args, { timeout: 180_000 });
    if (result.code !== 0) return failure(result, `git ${args.join(' ')}`);
    return { ok: true };
  }

  /** Whether Git ignores every one of these paths; a failure counts as no. */
  async allIgnored(paths: string[]): Promise<boolean> {
    const result = await this.run(['check-ignore', '--stdin', '-z'], {
      input: `${paths.join('\0')}\0`,
      quiet: true,
    });
    // Exit code 1 means none of them is ignored.
    if (result.code !== 0) return false;
    return new Set(result.stdout.split('\0').filter(Boolean)).size === new Set(paths).size;
  }

  /** Subjects of the commits that this repository has, keyed by SHA. */
  async subjects(shas: string[]): Promise<Map<string, string>> {
    const known = [...new Set(shas)].filter((sha) => SHA_PATTERN.test(sha));
    if (known.length === 0) return new Map();
    const result = await this.run(
      ['log', '--no-walk=unsorted', '--ignore-missing', '--stdin', '--format=%H%x00%s'],
      { input: `${known.join('\n')}\n`, quiet: true },
    );
    if (result.code !== 0) return new Map();
    return new Map(
      result.stdout
        .split('\n')
        .filter(Boolean)
        .map((line) => line.split('\0') as [string, string]),
    );
  }

  async pull(params: GitPullParams): Promise<GitActionResult> {
    const args = [
      'pull',
      params.mode === 'rebase' || params.rebase
        ? '--rebase'
        : params.mode === 'ff-only'
          ? '--ff-only'
          : '--no-rebase',
    ];
    // A divergent merge must not wait on an editor window; accept the default message.
    const result = await this.run(args, { env: { GIT_EDITOR: 'true' } });
    if (result.code !== 0) return failure(result, `git ${args.join(' ')}`);
    return { ok: true, message: result.stderr.trim() };
  }

  async push(params: GitPushParams): Promise<GitActionResult> {
    const state = await this.getState();
    if (!state.branch && !params.allTags) return { ok: false, message: 'Cannot push from a detached HEAD.' };
    const branchRef = params.branch
      ? state.refs.find((ref) => ref.kind === 'local' && ref.name === params.branch)
      : undefined;
    const upstreamRemote = (params.branch ? branchRef?.upstream : state.upstream)?.split('/')[0];
    const remote = params.remote ? assertRef(params.remote) : (upstreamRemote ?? state.remotes[0]?.name);
    if (!remote) return { ok: false, message: 'No remote is configured for this repository.' };

    const args = ['push'];
    if (params.forceWithLease) {
      const branch = params.branch ?? state.branch;
      const tracking = `${remote}/${branch}`;
      const seen = state.refs.find((ref) => ref.kind === 'remote' && ref.name === tracking)?.sha;
      if (branch && seen && !(await this.hasSeenCommit(branch, seen))) {
        return {
          ok: false,
          message: `“${tracking}” has commits that were never part of this branch. Pull or review them before you overwrite them.`,
        };
      }
      args.push(branch && seen ? `--force-with-lease=refs/heads/${branch}:${seen}` : '--force-with-lease');
    }
    if (params.tags) args.push('--follow-tags');
    if (params.allTags) args.push('--tags');
    if (params.allTags) {
      args.push(remote);
    } else if (params.branch) {
      if (params.setUpstream) args.push('-u', remote, assertRef(params.branch));
      else args.push(remote, assertRef(params.branch));
    } else if (!state.upstream || params.setUpstream) {
      args.push('-u', remote, assertRef(state.branch ?? ''));
    } else {
      // Also covers --follow-tags: the current branch is pushed explicitly so
      // reachable annotated tags travel with it.
      args.push(remote, assertRef(state.branch ?? ''));
    }
    const result = await this.run(args, { timeout: 180_000 });
    if (result.code !== 0) return failure(result, `git ${args.join(' ')}`);
    return { ok: true, message: result.stderr.trim() };
  }

  /**
   * Whether the branch or its reflog contains `sha`. A fetch, also the automatic one, updates the
   * remote-tracking branch that a plain `--force-with-lease` compares with, so the lease alone
   * does not protect commits nobody here has looked at.
   */
  private async hasSeenCommit(branch: string, sha: string): Promise<boolean> {
    const ref = `refs/heads/${branch}`;
    const reflog = await this.run(['reflog', 'show', '--format=%H', ref, '--']);
    const tips = new Set([ref, ...reflog.stdout.split('\n').filter(Boolean)]);
    const missing = await this.run(['rev-list', '-n', '1', '--ignore-missing', '--stdin'], {
      input: [sha, ...[...tips].map((tip) => `^${tip}`)].join('\n') + '\n',
    });
    return missing.code === 0 && missing.stdout.trim() === '';
  }

  async checkout(params: GitCheckoutParams): Promise<GitActionResult> {
    if (params.newBranch) {
      const result = await this.run(['switch', '-c', assertRef(params.newBranch), assertRef(params.ref)]);
      return result.code === 0 ? { ok: true } : failure(result, 'git switch -c');
    }
    const state = await this.getState();
    const ref = state.refs.find((r) => r.name === params.ref || r.fullName === params.ref);
    let args: string[];
    if (ref?.kind === 'remote') {
      const local = ref.name.slice(ref.name.indexOf('/') + 1);
      const localRef = state.refs.find((r) => r.kind === 'local' && r.name === local);
      args = localRef ? ['switch', local] : ['switch', '-c', local, '--track', ref.name];
    } else if (ref?.kind === 'tag') {
      args = ['switch', '--detach', ref.name];
    } else if (!ref && SHA_PATTERN.test(params.ref)) {
      args = ['switch', '--detach', params.ref];
    } else {
      args = ['switch', assertRef(params.ref)];
    }
    const result = await this.run(args);
    if (result.code !== 0) {
      if (ref?.kind === 'tag') {
        const detached = await this.run(['checkout', '--detach', ref.name]);
        return detached.code === 0 ? { ok: true } : failure(detached, 'git checkout --detach');
      }
      return failure(result, `git ${args.join(' ')}`);
    }
    return { ok: true };
  }

  async createBranch(params: GitBranchParams): Promise<GitActionResult> {
    const name = assertRef(params.name);
    const start = assertRef(params.startPoint ?? 'HEAD');
    const result = await this.run(['branch', name, start]);
    if (result.code !== 0) return failure(result, `git branch ${name} ${start}`);
    if (params.checkout) {
      const switched = await this.run(['switch', name]);
      if (switched.code !== 0) return failure(switched, `git switch ${name}`);
    }
    return { ok: true };
  }

  async deleteBranch(params: GitDeleteBranchParams): Promise<GitActionResult> {
    if (params.remote) {
      const args = [
        'push',
        assertRef(params.remote),
        '--delete',
        assertRef(params.remoteBranch ?? params.name),
      ];
      const result = await this.run(args, { timeout: 120_000 });
      return result.code === 0 ? { ok: true } : failure(result, `git ${args.join(' ')}`);
    }
    const name = assertRef(params.name);
    const result = await this.run(['branch', params.force ? '-D' : '-d', name]);
    return result.code === 0 ? { ok: true } : failure(result, `git branch -d ${name}`);
  }

  async renameBranch(params: GitRenameBranchParams): Promise<GitActionResult> {
    const result = await this.run(['branch', '-m', assertRef(params.from), assertRef(params.to)]);
    return result.code === 0 ? { ok: true } : failure(result, 'git branch -m');
  }

  async merge(params: GitMergeParams): Promise<GitActionResult> {
    const ref = assertRef(params.ref);
    const args = ['merge', '--no-edit'];
    if (params.noFf) args.push('--no-ff');
    args.push(ref);
    const result = await this.run(args, { env: { GIT_EDITOR: 'true' } });
    return result.code === 0
      ? { ok: true, message: result.stdout.trim() }
      : failure(result, `git ${args.join(' ')}`);
  }

  async rebase(params: GitRebaseParams): Promise<GitActionResult> {
    const ref = assertRef(params.ref);
    const result = await this.run(['rebase', ref], { env: { GIT_EDITOR: 'true' } });
    return result.code === 0
      ? { ok: true, message: result.stdout.trim() }
      : failure(result, `git rebase ${ref}`);
  }

  async abortOperation(): Promise<GitActionResult> {
    const state = await this.getState();
    const commands: Record<Exclude<GitOperation, null>, string[]> = {
      merge: ['merge', '--abort'],
      rebase: ['rebase', '--abort'],
      'cherry-pick': ['cherry-pick', '--abort'],
      revert: ['revert', '--abort'],
    };
    if (!state.operation) return { ok: false, message: 'No operation is in progress.' };
    const args = commands[state.operation];
    const result = await this.run(args, state.operation === 'rebase' ? this.rebaseOptions() : {});
    await this.cleanupRebaseHelper();
    return result.code === 0 ? { ok: true } : failure(result, `git ${args.join(' ')}`);
  }

  async continueOperation(): Promise<GitActionResult> {
    const state = await this.getState();
    if (!state.operation) return { ok: false, message: 'No operation is in progress.' };
    const commands: Record<Exclude<GitOperation, null>, string[]> = {
      merge: ['merge', '--continue'],
      rebase: ['rebase', '--continue'],
      'cherry-pick': ['cherry-pick', '--continue'],
      revert: ['revert', '--continue'],
    };
    const operation = state.operation;
    const args = commands[operation];
    const options = operation === 'rebase' ? this.rebaseOptions() : { env: { GIT_EDITOR: 'true' } };
    const result = await this.run(args, options);
    if (result.code === 0) await this.cleanupRebaseHelper();
    return result.code === 0
      ? { ok: true, message: result.stdout.trim() || result.stderr.trim() }
      : failure(result, `git ${args.join(' ')}`);
  }

  async skipOperation(): Promise<GitActionResult> {
    const state = await this.getState();
    if (!state.operation) return { ok: false, message: 'No operation is in progress.' };
    if (state.operation === 'merge')
      return { ok: false, message: 'A merge cannot be skipped; abort it instead.' };
    const args = [state.operation, '--skip'];
    const options = state.operation === 'rebase' ? this.rebaseOptions() : { env: { GIT_EDITOR: 'true' } };
    const result = await this.run(args, options);
    if (result.code === 0) await this.cleanupRebaseHelper();
    return result.code === 0 ? { ok: true } : failure(result, `git ${args.join(' ')}`);
  }

  async cherryPick(sha: string): Promise<GitActionResult> {
    const result = await this.run(['cherry-pick', assertSha(sha)]);
    return result.code === 0 ? { ok: true } : failure(result, `git cherry-pick ${sha}`);
  }

  async cherryPickMany(shas: string[]): Promise<GitActionResult> {
    const revisions = shas.map((sha) => assertSha(sha));
    if (revisions.length === 0) return { ok: false, message: 'Select at least one commit.' };
    const result = await this.run(['cherry-pick', ...revisions]);
    return result.code === 0 ? { ok: true } : failure(result, `git cherry-pick ${revisions.join(' ')}`);
  }

  async revertCommit(sha: string): Promise<GitActionResult> {
    const result = await this.run(['revert', '--no-edit', assertSha(sha)]);
    return result.code === 0 ? { ok: true } : failure(result, `git revert ${sha}`);
  }

  async revertMany(shas: string[]): Promise<GitActionResult> {
    const revisions = shas.map((sha) => assertSha(sha));
    if (revisions.length === 0) return { ok: false, message: 'Select at least one commit.' };
    const result = await this.run(['revert', '--no-edit', ...revisions]);
    return result.code === 0 ? { ok: true } : failure(result, `git revert ${revisions.join(' ')}`);
  }

  async rewordCommit(sha: string, message: string): Promise<GitActionResult> {
    const revision = assertSha(sha);
    const text = message.trim();
    if (!text) return { ok: false, message: 'Enter a commit message.' };
    const head = await this.run(['rev-parse', 'HEAD']);
    if (head.code === 0 && head.stdout.trim() === revision) {
      // `--only` rewrites the message without folding anything already staged.
      const result = await this.run(['commit', '--amend', '--only', '-m', text]);
      return result.code === 0 ? { ok: true } : failure(result, 'git commit --amend');
    }
    const plan = await this.planFromCommit(revision);
    const steps = plan.plan.commits.map<GitRebaseStep>((commit) =>
      commit.sha === revision
        ? { sha: commit.sha, action: 'reword', message: text }
        : { sha: commit.sha, action: 'pick' },
    );
    return this.startRebase(plan.plan, steps);
  }

  async fixupCommit(params: GitFixupParams): Promise<GitActionResult> {
    const sha = assertSha(params.sha);
    const target = assertSha(params.target);
    if (sha === target) return { ok: false, message: 'Pick a different target commit.' };
    const ancestor = await this.run(['merge-base', '--is-ancestor', target, sha]);
    if (ancestor.code !== 0) {
      return { ok: false, message: 'The target commit must be an older commit on this branch.' };
    }
    const plan = await this.planFromCommit(target);
    const index = plan.plan.commits.findIndex((commit) => commit.sha === sha);
    const targetIndex = plan.plan.commits.findIndex((commit) => commit.sha === target);
    if (index === -1 || targetIndex === -1) {
      return { ok: false, message: 'Both commits must be on the current branch.' };
    }
    const steps: GitRebaseStep[] = [];
    for (const commit of plan.plan.commits) {
      if (commit.sha === sha) continue;
      steps.push({ sha: commit.sha, action: 'pick' });
      if (commit.sha === target) steps.push({ sha, action: 'fixup' });
    }
    return this.startRebase(plan.plan, steps);
  }

  async dropCommits(params: GitDropParams): Promise<GitActionResult> {
    const targets = new Set(params.shas.map((sha) => assertSha(sha)));
    if (targets.size === 0) return { ok: false, message: 'Select at least one commit.' };
    const order = await this.firstParentOrder();
    const selected = [...targets].map((sha) => ({ sha, index: order.indexOf(sha) }));
    if (selected.some((item) => item.index === -1)) {
      return { ok: false, message: 'Only commits on the current branch can be dropped.' };
    }
    const oldest = selected.reduce((best, item) => (item.index > best.index ? item : best));
    const plan = await this.planFromCommit(oldest.sha);
    const planShas = new Set(plan.plan.commits.map((commit) => commit.sha));
    if ([...targets].some((sha) => !planShas.has(sha))) {
      return { ok: false, message: 'The selected commits are not part of one linear branch.' };
    }
    const steps = plan.plan.commits.map<GitRebaseStep>((commit) => ({
      sha: commit.sha,
      action: targets.has(commit.sha) ? 'drop' : 'pick',
    }));
    return this.startRebase(plan.plan, steps);
  }

  async squashCommits(params: GitSquashParams): Promise<GitActionResult> {
    const message = params.message.trim();
    if (!message) return { ok: false, message: 'Enter a commit message for the squashed commit.' };
    const targets = new Set(params.shas.map((sha) => assertSha(sha)));
    if (targets.size < 2) return { ok: false, message: 'Select at least two commits to squash.' };
    const order = await this.firstParentOrder();
    const selected = [...targets].map((sha) => ({ sha, index: order.indexOf(sha) }));
    if (selected.some((item) => item.index === -1)) {
      return { ok: false, message: 'Only commits on the current branch can be squashed.' };
    }
    const indexes = selected.map((item) => item.index).sort((a, b) => a - b);
    for (let k = 1; k < indexes.length; k++) {
      if (indexes[k] !== indexes[k - 1]! + 1) {
        return { ok: false, message: 'Select consecutive commits on the current branch to squash.' };
      }
    }
    const oldest = selected.reduce((best, item) => (item.index > best.index ? item : best));
    const plan = await this.planFromCommit(oldest.sha);
    const planShas = new Set(plan.plan.commits.map((commit) => commit.sha));
    if ([...targets].some((sha) => !planShas.has(sha))) {
      return { ok: false, message: 'The selected commits are not part of one linear branch.' };
    }
    const steps = plan.plan.commits.map<GitRebaseStep>((commit) => {
      if (!targets.has(commit.sha)) return { sha: commit.sha, action: 'pick' };
      if (commit.sha === oldest.sha) return { sha: commit.sha, action: 'pick' };
      return { sha: commit.sha, action: 'squash', message };
    });
    return this.startRebase(plan.plan, steps);
  }

  async rebasePlan(params: GitRebasePlanParams): Promise<GitRebasePlan> {
    const root = Boolean(params.root);
    const base = params.base ? assertSha(params.base) : undefined;
    if (!root && !base) throw new GitError('A base commit is required.', '', 'git rebase -i');
    if (base) {
      const ancestor = await this.run(['merge-base', '--is-ancestor', base, 'HEAD']);
      if (ancestor.code !== 0)
        throw new GitError('The base commit is not on the current branch.', '', 'git rebase -i');
    }
    const range = root ? ['HEAD'] : [`${base}..HEAD`];
    const result = await this.run([
      'log',
      '--reverse',
      '--topo-order',
      '--format=%H%x00%s%x00%an%x00%ct%x1e',
      ...range,
    ]);
    if (result.code !== 0) throw new GitError('Could not build the rebase plan.', result.stderr, 'git log');
    const commits: GitRebaseCommit[] = result.stdout
      .split('\x1e')
      .map((record) => record.replace(/^\n/, '').trim())
      .filter(Boolean)
      .map((record) => {
        const [sha = '', subject = '', author = '', time = '0'] = record.split('\0');
        return { sha, subject, author, time: Number(time) || 0 };
      })
      .filter((commit) => commit.sha.length > 0);
    return { base, root, commits };
  }

  async interactiveRebase(params: GitInteractiveRebaseParams): Promise<GitActionResult> {
    const plan = await this.rebasePlan({ base: params.base, root: params.root });
    const steps = params.steps.map<GitRebaseStep>((step) => {
      if (!REBASE_ACTIONS.has(step.action)) {
        throw new GitError(`Unsupported rebase action: ${String(step.action)}`, '', 'git rebase -i');
      }
      // An empty message means "keep what git prepares"; never commit an empty message.
      const message = step.message?.trim() ? step.message : undefined;
      return {
        sha: assertSha(step.sha),
        action: step.action,
        ...(message !== undefined ? { message } : {}),
      };
    });
    const planShas = new Set(plan.commits.map((commit) => commit.sha));
    const stepShas = new Set(steps.map((step) => step.sha));
    if (
      steps.length !== plan.commits.length ||
      planShas.size !== stepShas.size ||
      [...planShas].some((sha) => !stepShas.has(sha))
    ) {
      return { ok: false, message: 'The rebase plan must include each commit exactly once.' };
    }
    const firstKept = steps.findIndex((step) => step.action !== 'drop');
    if (
      steps.some((step, index) => (step.action === 'squash' || step.action === 'fixup') && index <= firstKept)
    ) {
      return { ok: false, message: 'The first kept commit cannot be squashed or fixed up.' };
    }
    return this.startRebase(plan, steps);
  }

  private async planFromCommit(sha: string): Promise<{ plan: GitRebasePlan }> {
    const parent = await this.run(['rev-parse', '--verify', '--quiet', `${sha}^`]);
    if (parent.code === 0) {
      const base = parent.stdout.trim();
      return { plan: await this.rebasePlan({ base }) };
    }
    return { plan: await this.rebasePlan({ root: true }) };
  }

  private async firstParentOrder(): Promise<string[]> {
    const result = await this.run(['rev-list', '--first-parent', 'HEAD']);
    if (result.code !== 0) return [];
    return result.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  }

  private rebaseOptions(): Pick<GitRunOptions, 'env' | 'config'> {
    const { env, config } = this.rebaseHelper ?? {
      env: { GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true' },
      config: [],
    };
    return { env, config };
  }

  private async commentChar(): Promise<string> {
    const result = await this.run(['config', '--get', 'core.commentChar']);
    const value = result.stdout.trim();
    return !value || value === 'auto' ? '#' : value;
  }

  private async cleanupRebaseHelper(): Promise<void> {
    const helper = this.rebaseHelper;
    this.rebaseHelper = null;
    if (helper) await fs.rm(helper.dir, { recursive: true, force: true }).catch(() => undefined);
  }

  private async startRebase(plan: GitRebasePlan, steps: GitRebaseStep[]): Promise<GitActionResult> {
    const state = await this.getState();
    if (state.operation) {
      return { ok: false, message: `Finish or abort the ${state.operation} in progress first.` };
    }
    const range = plan.root ? ['HEAD'] : [`${plan.base}..HEAD`];
    const merges = await this.run(['rev-list', '--merges', ...range]);
    if (merges.stdout.trim()) {
      return { ok: false, message: 'Rewriting history with merge commits is not supported here.' };
    }
    const [allRange, localRange] = await Promise.all([
      this.run(['rev-list', ...range]),
      this.run(['rev-list', ...range, '--not', '--remotes']),
    ]);
    const count = (value: string) => value.split('\n').filter((line) => line.trim()).length;
    if (count(allRange.stdout) !== count(localRange.stdout)) {
      return { ok: false, message: 'Some commits in this range are already on a remote branch.' };
    }
    await this.cleanupRebaseHelper();
    const dir = await fs.mkdtemp(path.join(tmpdir(), 'lattice-rebase-'));
    const statePath = path.join(dir, 'state.json');
    const sequencePath = path.join(dir, 'sequence.cjs');
    const editPath = path.join(dir, 'edit.cjs');
    const messages = rebaseMessages(steps);
    const commentChar = await this.commentChar();
    await fs.writeFile(
      statePath,
      JSON.stringify({
        steps: steps.map((step) => ({ action: step.action, sha: step.sha })),
        messages,
        commentChar,
      }),
    );
    await fs.writeFile(
      sequencePath,
      [
        "const fs = require('node:fs');",
        'const statePath = process.argv[2];',
        'const todoPath = process.argv[3];',
        "const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));",
        'const lines = state.steps.map((step) => `${step.action} ${step.sha}`);',
        "fs.writeFileSync(todoPath, lines.join('\\n') + '\\n');",
      ].join('\n'),
    );
    await fs.writeFile(
      editPath,
      [
        "const fs = require('node:fs');",
        "const path = require('node:path');",
        'const statePath = process.argv[2];',
        'const messagePath = process.argv[3];',
        "const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));",
        // Git opens the editor once per squash chain and again after a conflict, so the current
        // step comes from Git's own list instead of a count.
        "const donePath = path.join(path.dirname(messagePath), 'rebase-merge', 'done');",
        "const done = fs.existsSync(donePath) ? fs.readFileSync(donePath, 'utf8').trim().split('\\n').at(-1) : '';",
        "const sha = done.split(' ')[1] ?? '';",
        'const entry = sha && state.messages.find(([key]) => key.startsWith(sha) || sha.startsWith(key));',
        "const text = entry ? entry[1] : fs.readFileSync(messagePath, 'utf8').split('\\n').filter((line) => !line.startsWith(state.commentChar)).join('\\n');",
        "fs.writeFileSync(messagePath, text.endsWith('\\n') ? text : text + '\\n');",
      ].join('\n'),
    );
    const env = {
      GIT_SEQUENCE_EDITOR: `"${process.execPath}" "${sequencePath}" "${statePath}"`,
      GIT_EDITOR: `"${process.execPath}" "${editPath}" "${statePath}"`,
      GIT_TERMINAL_PROMPT: '0',
    };
    // Git removes comment lines from edited messages. Keep them when a typed message has some; the
    // editor script then removes Git's own comments.
    const hasComment = messages.some(([, text]) =>
      text.split('\n').some((line) => line.startsWith(commentChar)),
    );
    const config = hasComment ? ['commit.cleanup=whitespace'] : [];
    this.rebaseHelper = { dir, env, config };
    // --autostash keeps uncommitted work safe while local commits are replayed.
    const args = ['rebase', '-i', '--autostash', ...(plan.root ? ['--root'] : [plan.base!])];
    const stash = () => this.run(['rev-parse', '--verify', '--quiet', 'refs/stash']);
    const before = await stash();
    const result = await this.run(args, { env, config });
    if (result.code === 0) {
      await this.cleanupRebaseHelper();
      // Git reports success, but leaves the changes in the stash when they no longer apply.
      if ((await stash()).stdout !== before.stdout) {
        return {
          ok: false,
          message: 'The commits were changed, but your uncommitted changes conflict. The stash has a copy.',
          stderr: result.stderr.trim(),
        };
      }
      return { ok: true, message: result.stdout.trim() || result.stderr.trim() };
    }
    const after = await this.getState();
    if (after.operation !== 'rebase') await this.cleanupRebaseHelper();
    return failure(result, `git ${args.join(' ')}`);
  }

  async reset(params: GitResetParams): Promise<GitActionResult> {
    const flag =
      params.mode === 'hard'
        ? '--hard'
        : params.mode === 'soft'
          ? '--soft'
          : params.mode === 'keep'
            ? '--keep'
            : '--mixed';
    const result = await this.run(['reset', flag, assertSha(params.sha)], { config: KEEP_SUBMODULES });
    return result.code === 0 ? { ok: true } : failure(result, `git reset ${flag} ${params.sha}`);
  }

  async createTag(params: GitTagParams): Promise<GitActionResult> {
    const name = assertRef(params.name.trim());
    const check = await this.run(['check-ref-format', `refs/tags/${name}`]);
    if (check.code !== 0) return { ok: false, message: 'Invalid tag name.' };
    const args = params.message ? ['tag', '-a', name, '-m', params.message] : ['tag', name];
    if (params.sha) args.push(assertSha(params.sha));
    const result = await this.run(args);
    return result.code === 0 ? { ok: true } : failure(result, `git ${args.join(' ')}`);
  }

  async deleteTag(name: string): Promise<GitActionResult> {
    const tag = assertRef(name);
    const result = await this.run(['tag', '-d', tag]);
    return result.code === 0 ? { ok: true } : failure(result, `git tag -d ${tag}`);
  }

  async stash(params: GitStashParams): Promise<GitActionResult | GitStashEntry[]> {
    if (params.action === 'list') {
      const result = await this.run(['stash', 'list', '--format=%gd%x00%H%x00%ct%x00%s']);
      if (result.code !== 0) return failure(result, 'git stash list');
      return parseStashList(result.stdout);
    }
    if (params.action === 'push') {
      const args = ['stash', 'push'];
      if (params.includeUntracked) args.push('--include-untracked');
      if (params.message) args.push('-m', params.message);
      const result = await this.run(args);
      return result.code === 0 ? { ok: true } : failure(result, `git ${args.join(' ')}`);
    }
    if (params.action !== 'pop' && params.action !== 'apply' && params.action !== 'drop') {
      return { ok: false, message: 'Unsupported stash action.' };
    }
    // Another window or worktree may have added a stash, which moves the numbers.
    const listed = await this.run(['stash', 'list', '--format=%H']);
    const index = listed.stdout
      .trim()
      .split('\n')
      .indexOf(assertSha(params.sha ?? ''));
    if (index === -1) return { ok: false, message: 'This stash no longer exists.' };
    const result = await this.run(['stash', params.action, `stash@{${index}}`]);
    return result.code === 0 ? { ok: true } : failure(result, `git stash ${params.action}`);
  }

  async blame(relativePath: string): Promise<GitBlameResult> {
    const result = await this.run(['blame', '--line-porcelain', '-w', '-M', '-C', '--', relativePath]);
    if (result.code !== 0) {
      throw new GitError('Could not read blame for this file.', result.stderr, `git blame ${relativePath}`);
    }
    return { path: relativePath, lines: parseBlame(result.stdout) };
  }

  async fileHistory(relativePath: string, limit = 100): Promise<GitFileHistoryResult> {
    const count = Math.max(1, Math.min(Number.isFinite(limit) ? Math.trunc(limit) : 100, 1000));
    const result = await this.run([
      'log',
      '--follow',
      '-n',
      String(count),
      '--format=%H%x00%an%x00%at%x00%s%x1e',
      '--',
      literalPath(relativePath),
    ]);
    if (result.code !== 0) {
      throw new GitError('Could not read file history.', result.stderr, `git log --follow ${relativePath}`);
    }
    const entries = result.stdout
      .split('\x1e')
      .map((record) => record.replace(/^\n/, '').trim())
      .filter(Boolean)
      .map((record) => {
        const [sha, author, time, subject] = record.split('\x00');
        return {
          sha: sha ?? '',
          author: author ?? '',
          time: Number(time ?? 0),
          subject: subject ?? '',
          status: '',
        };
      })
      .filter((entry) => entry.sha);
    return { path: relativePath, entries };
  }

  async discardMany(
    params: GitDiscardManyParams,
    scope: 'all' | 'worktree' = 'all',
  ): Promise<GitActionResult> {
    if (params.entries.length === 0) return { ok: true };
    const errors: string[] = [];
    const notes: string[] = [];
    const left = await this.discardTogether(
      params.entries.map((entry) => ({ ...entry, scope: entry.scope ?? params.scope ?? scope })),
    );
    for (const entry of left) {
      const result = await this.discard({
        path: entry.path,
        origPath: entry.origPath,
        scope: entry.scope,
      });
      if (!result.ok) errors.push(result.stderr || result.message || entry.path);
      else if (result.message) notes.push(result.message);
    }
    if (errors.length === 0) return { ok: true, ...(notes.length > 0 ? { message: notes.join('\n') } : {}) };
    return {
      ok: false,
      message: `${errors.length} of ${params.entries.length} files could not be discarded.`,
      stderr: [...errors, ...notes].join('\n'),
    };
  }

  /** Restores plain files with few commands, and returns the entries that need a closer look. */
  private async discardTogether(entries: GitDiscardParams[]): Promise<GitDiscardParams[]> {
    const head = await this.run(['rev-parse', '--verify', '--quiet', 'HEAD']);
    if (head.code !== 0 || entries.length < 2) return entries;
    const tracked = await this.trackedFiles(entries.map((entry) => entry.path));
    const left = entries.filter(({ path: name, origPath }) => origPath || !tracked.has(name));
    for (const scope of ['worktree', 'all'] as const) {
      const files = entries.filter((entry) => !left.includes(entry) && entry.scope === scope);
      const args =
        scope === 'worktree'
          ? ['restore', '--worktree']
          : ['restore', '--source=HEAD', '--staged', '--worktree'];
      // One file that Git refuses stops its whole group, so that group is tried file by file.
      if (files.length > 0 && !(await this.runOnPaths(args, files)).ok) left.push(...files);
    }
    return left;
  }

  async resolveConflict(params: GitResolveConflictParams): Promise<GitActionResult> {
    const flag = params.side === 'ours' ? '--ours' : '--theirs';
    const file = literalPath(params.path);
    const unmerged = await this.run(['ls-files', '-u', '-z', '--', file]);
    if (unmerged.code !== 0) return failure(unmerged, `git ls-files -u -- ${params.path}`);
    // Each record is `<mode> <sha> <stage>\t<path>`; stage 2 is ours and stage 3 is theirs.
    const stages = unmerged.stdout.split('\0').map((record) => record.split('\t')[0]?.split(' ')[2]);
    if (!stages.some(Boolean)) return { ok: false, message: 'This file has no conflict any more.' };
    if (!stages.includes(params.side === 'ours' ? '2' : '3')) {
      // That side deleted the file, so taking it means removing the path.
      return this.runOnPaths(['rm', '-f', '--quiet'], [params]);
    }
    const take = await this.run(['checkout', flag, '--', file]);
    if (take.code !== 0) return failure(take, `git checkout ${flag} -- ${params.path}`);
    return this.runOnPaths(['add'], [params]);
  }

  async discardLines(selection: GitLineSelection): Promise<GitActionResult> {
    const diff = await this.patchDiff(selection, 'worktree');
    if (!diff) return { ok: false, message: 'No diff found for this file. Refresh and try again.' };
    if (diff.binary) return { ok: false, message: 'Binary files can only be discarded as a whole.' };
    if (diff.isNew || diff.isDeleted || diff.isRename) {
      return { ok: false, message: 'This file can only be discarded as a whole.' };
    }
    if (selection.hunks.every((hunk) => hunk.lines.length === 0)) {
      return { ok: false, message: 'Select at least one line.' };
    }
    const hunkIds = selection.hunks.map((hunk) => hunk.hunkId);
    if (!hasHunks(diff, hunkIds)) return { ok: false, message: STALE_SELECTION };
    const patch = buildLinePatch(withoutMode(diff), selection.hunks, 'unstage');
    if (!patch.trim()) return { ok: false, message: 'The selected lines produced an empty patch.' };
    const args = ['apply', '--reverse', '--recount', '--whitespace=nowarn', '-'];
    const result = await this.run(args, { input: Buffer.from(patch, 'latin1') });
    if (result.code !== 0) return failure(result, `git ${args.join(' ')}`);
    return { ok: true };
  }

  async createPatch(params: GitPatchParams): Promise<string> {
    return (await this.createPatchData(params)).toString('utf8');
  }

  /** The patch as bytes, for saving: text that is not UTF-8 does not survive a string. */
  async createPatchData(params: GitPatchParams): Promise<Buffer> {
    const paths = params.paths && params.paths.length > 0 ? uniquePaths(params.paths) : [];
    const format = [...PATCH_FORMAT, '--binary'];
    if (params.scope === 'commit') {
      const sha = assertSha(params.sha ?? '');
      const args = ['show', '--format=fuller', '--patch', ...format, sha, '--', ...paths.map(literalPath)];
      return Buffer.from(await this.readPatch(args), 'latin1');
    }

    let args = ['diff', ...format, '--full-index', '--cached'];
    if (params.scope !== 'staged') {
      const head = await this.run(['rev-parse', '--verify', '--quiet', 'HEAD']);
      args = ['diff', ...format, '--full-index', head.code === 0 ? 'HEAD' : '--cached'];
    }
    const batches = paths.length > 0 ? batchPaths(paths) : [[]];
    const chunks: string[] = [];
    for (const batch of batches) chunks.push(await this.readPatch([...args, '--', ...batch]));

    if (params.scope === 'local') {
      // `git diff` omits untracked files; add them so a local patch can be applied elsewhere.
      for (const batch of batches) {
        const others = await this.run(['ls-files', '--others', '--exclude-standard', '-z', '--', ...batch]);
        for (const file of others.stdout.split('\0')) {
          const target = file ? safeJoin(this.root, file) : null;
          const stat = target ? await fs.stat(target).catch(() => null) : null;
          if (!stat?.isFile()) continue;
          const added = ['diff', ...format, '--full-index', '--no-index', '--', '/dev/null', file];
          chunks.push(await this.readPatch(added));
        }
      }
    }
    return Buffer.from(chunks.join(''), 'latin1');
  }

  private async readPatch(args: string[]): Promise<string> {
    const result = await this.run(args, { encoding: 'latin1' });
    // `--no-index` exits with 1 when the files differ.
    if (result.code !== 0 && result.code !== 1) {
      throw new GitError('Could not create the patch.', result.stderr, `git ${args.join(' ')}`);
    }
    return result.stdout;
  }

  async applyPatch(patch: string | Buffer): Promise<GitApplyPatchResult> {
    if (!patch.toString('latin1').trim()) return { ok: false, message: 'The patch is empty.' };
    const args = ['apply', '--whitespace=nowarn', '--binary', '-'];
    const result = await this.run(args, { input: patch });
    if (result.code !== 0) return failure(result, 'git apply');
    return { ok: true };
  }

  async compare(params: GitCompareParams): Promise<GitCompareResult> {
    const base = assertRef(params.base);
    const workingTree = Boolean(params.workingTree);
    const head = workingTree ? undefined : assertRef(params.head ?? '');
    const range = compareRange(params);
    const [nameStatus, numstat] = await Promise.all([
      this.run(['diff', '--name-status', '-z', '-M', ...range, '--']),
      this.run(['diff', '--numstat', '-z', '-M', ...range, '--']),
    ]);
    const stats = parseNumstat(numstat.stdout);
    const files = parseNameStatusZ(nameStatus.stdout).map((file) => {
      const stat = stats.get(file.path) ?? (file.origPath ? stats.get(file.origPath) : undefined);
      return {
        ...file,
        additions: stat?.additions ?? null,
        deletions: stat?.deletions ?? null,
        binary: stat?.binary ?? false,
      };
    });
    return { base, ...(head ? { head } : {}), workingTree, files };
  }

  async worktrees(): Promise<GitWorktree[]> {
    const result = await this.run(['worktree', 'list', '--porcelain']);
    if (result.code !== 0) return [];
    const entries: GitWorktree[] = [];
    let current: Partial<GitWorktree> = {};
    const push = () => {
      if (!current.path) {
        current = {};
        return;
      }
      entries.push({
        path: current.path,
        head: current.head ?? null,
        branch: current.branch ?? null,
        detached: Boolean(current.detached),
        isMain: entries.length === 0,
        ...(current.locked ? { locked: true } : {}),
        ...(current.prunable ? { prunable: true } : {}),
      });
      current = {};
    };
    for (const line of result.stdout.split('\n')) {
      if (!line.trim()) {
        push();
        continue;
      }
      const space = line.indexOf(' ');
      const key = space === -1 ? line : line.slice(0, space);
      const value = space === -1 ? '' : line.slice(space + 1);
      if (key === 'worktree') current.path = value;
      else if (key === 'HEAD') current.head = value;
      else if (key === 'branch') current.branch = value.replace(/^refs\/heads\//, '');
      else if (key === 'detached') current.detached = true;
      else if (key === 'locked') current.locked = true;
      else if (key === 'prunable') current.prunable = true;
    }
    push();
    return entries;
  }

  async addWorktree(params: GitWorktreeAddParams): Promise<GitActionResult> {
    const target = params.path.trim();
    const branch = assertRef(params.branch.trim());
    if (!target || /[\r\n]/.test(target))
      return { ok: false, message: 'Choose a valid folder for the worktree.' };
    const args = params.create
      ? ['worktree', 'add', '-b', branch, target, 'HEAD']
      : ['worktree', 'add', target, branch];
    const result = await this.run(args);
    return result.code === 0
      ? { ok: true, message: result.stderr.trim() || result.stdout.trim() }
      : failure(result, `git ${args.join(' ')}`);
  }

  async removeWorktree(params: GitWorktreeRemoveParams): Promise<GitActionResult> {
    const args = ['worktree', 'remove'];
    if (params.force) args.push('--force');
    args.push(params.path);
    const result = await this.run(args);
    return result.code === 0 ? { ok: true } : failure(result, `git ${args.join(' ')}`);
  }

  async cherryPickFile(params: GitFileChangesParams): Promise<GitActionResult> {
    return this.applyCommitFileChanges(params, false);
  }

  async revertFile(params: GitFileChangesParams): Promise<GitActionResult> {
    return this.applyCommitFileChanges(params, true);
  }

  private async applyCommitFileChanges(
    params: GitFileChangesParams,
    reverse: boolean,
  ): Promise<GitActionResult> {
    const { revision, base } = await this.commitDiffBase(params.sha);
    const paths = diffPathArgs(params.path, params.origPath).map(literalPath);
    const args = base
      ? ['diff', ...PATCH_FORMAT, '--binary', base, revision, '--', ...paths]
      : ['show', '--format=', ...PATCH_FORMAT, '--binary', revision, '--', ...paths];
    const patch = await this.run(args, { encoding: 'latin1' });
    if (patch.code !== 0) return failure(patch, `git ${args.join(' ')}`);
    if (!patch.stdout.trim()) return { ok: false, message: 'This commit has no changes for this file.' };
    const applyArgs = ['apply', ...(reverse ? ['--reverse'] : []), '--whitespace=nowarn', '--3way', '-'];
    const input = Buffer.from(patch.stdout, 'latin1');
    let result = await this.run(applyArgs, { input });
    if (result.code !== 0 && /3-way|--3way/i.test(result.stderr)) {
      result = await this.run(['apply', ...(reverse ? ['--reverse'] : []), '--whitespace=nowarn', '-'], {
        input,
      });
    }
    return result.code === 0 ? { ok: true } : failure(result, 'git apply');
  }

  async deleteBranches(params: GitDeleteBranchesParams): Promise<GitActionResult> {
    const names = params.names.map((name) => assertRef(name));
    if (names.length === 0) return { ok: true };
    const errors: string[] = [];
    for (const name of names) {
      const result = await this.run(['branch', params.force ? '-D' : '-d', name]);
      if (result.code !== 0) errors.push(result.stderr.trim() || `Could not delete ${name}.`);
    }
    if (errors.length === 0) return { ok: true };
    return {
      ok: false,
      message: `${errors.length} of ${names.length} branches could not be deleted.`,
      stderr: errors.join('\n'),
    };
  }

  async addRemote(params: GitAddRemoteParams): Promise<GitActionResult> {
    const name = assertRef(params.name.trim());
    const url = params.url.trim();
    if (!url || /[\r\n]/.test(url)) return { ok: false, message: 'Enter a valid remote URL.' };
    const result = await this.run(['remote', 'add', name, url]);
    return result.code === 0 ? { ok: true } : failure(result, `git remote add ${name} ${url}`);
  }
}

export function assertSha(value: string): string {
  if (!SHA_PATTERN.test(value)) throw new GitError('Invalid revision.', '', 'git');
  return value;
}

/**
 * The `git diff` revisions of a comparison. `-R` puts the working tree on the left; a merge
 * base shows only what the right side changed since the two split, as a merge request does.
 */
function compareRange(params: Partial<GitCompareParams>): string[] {
  const base = assertRef(params.base ?? '');
  if (params.workingTree) return params.reverse ? ['-R', base] : [base];
  const head = assertRef(params.head ?? '');
  return params.mergeBase ? [`${base}...${head}`] : [base, head];
}

function assertRef(value: string): string {
  if (!value || value.startsWith('-') || /[\0\n\r]/.test(value)) {
    throw new GitError('Invalid reference name.', '', 'git');
  }
  return value;
}

/** `git` found through PATH; Windows also searches the working folder, which is the repository. */
let windowsGit: string | undefined;
let configuredGit: string[] = [];

/** Programs to try before the PATH, from the settings of the user. */
export function setGitPath(paths: string[]): void {
  configuredGit = paths.filter((item) => path.isAbsolute(item));
}

async function gitCommand(): Promise<string | null> {
  for (const candidate of configuredGit) {
    if ((await fs.stat(candidate).catch(() => null))?.isFile()) return candidate;
  }
  if (process.platform !== 'win32') return 'git';
  windowsGit ??= await findOnPath('git.exe', process.env.PATH ?? '');
  return windowsGit ?? null;
}

export async function findOnPath(name: string, searchPath: string): Promise<string | undefined> {
  for (const entry of searchPath.split(path.delimiter)) {
    const folder = entry.replace(/^"|"$/g, '');
    const file = path.join(folder, name);
    // A relative entry such as `.` would lead back to the repository.
    if (path.isAbsolute(folder) && (await fs.stat(file).catch(() => null))?.isFile()) return file;
  }
  return undefined;
}

async function execGit(cwd: string, args: string[], options: GitRunOptions = {}): Promise<GitCommandResult> {
  const command = await gitCommand();
  if (!command) return { stdout: '', stderr: NO_GIT, code: -1 };
  return new Promise((resolve) => {
    const child = execFile(
      command,
      args,
      {
        cwd,
        env: { ...BASE_ENV, ...options.env },
        encoding: options.encoding ?? 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        timeout: options.timeout ?? READ_TIMEOUT_MS,
      },
      (error, stdout, stderr) => {
        // Without an exit code Git did not start or was stopped; -1 keeps that apart from its own codes.
        const code = !error ? 0 : typeof error.code === 'number' ? error.code : -1;
        const reason = code === -1 && error ? spawnFailure(error) : '';
        const detail =
          options.encoding === 'latin1' ? Buffer.from(stderr, 'latin1').toString('utf8') : stderr;
        resolve({ stdout, stderr: detail || reason, code });
      },
    );
    // Git may exit before it has read everything.
    child.stdin?.on('error', () => undefined);
    if (options.input !== undefined) child.stdin?.end(options.input);
  });
}

function spawnFailure(error: ExecFileException): string {
  // A missing repository folder gives the same error.
  if (error.code === 'ENOENT') return 'Git could not be started. Check that it is on the PATH.';
  return error.killed ? 'Git took too long and was stopped.' : error.message;
}

export interface ParsedStatus {
  oid: string | null;
  branch: string | null;
  detached: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  stash: number;
  entries: GitStatusEntry[];
}

export function parseStatusV2(raw: string): ParsedStatus {
  const result: ParsedStatus = {
    oid: null,
    branch: null,
    detached: false,
    upstream: null,
    ahead: 0,
    behind: 0,
    stash: 0,
    entries: [],
  };
  const chunks = raw.split('\0');
  let pendingRenameOriginal: number | null = null;

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i]!;
    if (!chunk) continue;

    if (chunk.startsWith('#')) {
      for (const header of chunk.split('\n')) {
        if (header.startsWith('# branch.oid ')) {
          const value = header.slice('# branch.oid '.length);
          result.oid = value === '(initial)' ? null : value;
        } else if (header.startsWith('# branch.head ')) {
          const value = header.slice('# branch.head '.length);
          if (value === '(detached)') result.detached = true;
          else result.branch = value;
        } else if (header.startsWith('# branch.upstream ')) {
          result.upstream = header.slice('# branch.upstream '.length);
        } else if (header.startsWith('# branch.ab ')) {
          const ab = /\+(\d+) -(\d+)/.exec(header);
          if (ab) {
            result.ahead = Number(ab[1]);
            result.behind = Number(ab[2]);
          }
        } else if (header.startsWith('# stash ')) {
          result.stash = Number(header.slice('# stash '.length)) || 0;
        }
      }
      continue;
    }

    if (pendingRenameOriginal !== null) {
      const entry = result.entries[pendingRenameOriginal];
      if (entry) entry.origPath = chunk;
      pendingRenameOriginal = null;
      continue;
    }

    if (chunk.startsWith('1 ')) {
      const match = /^1 ([^ ]{2}) ([^ ]{4}) ([^ ]+) ([^ ]+) ([^ ]+) ([^ ]+) ([^ ]+) (.*)$/.exec(chunk);
      if (!match) continue;
      result.entries.push(makeEntry(match[1]!, match[8]!, false));
    } else if (chunk.startsWith('2 ')) {
      const match = /^2 ([^ ]{2}) ([^ ]{4}) ([^ ]+) ([^ ]+) ([^ ]+) ([^ ]+) ([^ ]+) ([^ ]+) (.*)$/.exec(
        chunk,
      );
      if (!match) continue;
      result.entries.push(makeEntry(match[1]!, match[9]!, false));
      pendingRenameOriginal = result.entries.length - 1;
    } else if (chunk.startsWith('u ')) {
      const match =
        /^u ([^ ]{2}) ([^ ]{4}) ([^ ]+) ([^ ]+) ([^ ]+) ([^ ]+) ([^ ]+) ([^ ]+) ([^ ]+) (.*)$/.exec(chunk);
      if (!match) continue;
      result.entries.push(makeEntry(match[1]!, match[10]!, true));
    } else if (chunk.startsWith('? ')) {
      const entry = makeEntry('??', chunk.slice(2), false);
      entry.status = 'untracked';
      entry.index = '.';
      entry.worktree = '?';
      result.entries.push(entry);
    }
  }

  return result;
}

function makeEntry(xy: string, filePath: string, conflicted: boolean): GitStatusEntry {
  const index = xy[0] ?? '.';
  const worktree = xy[1] ?? '.';
  const unmerged = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);
  const isConflict = conflicted || unmerged.has(xy);
  let status: GitChangeStatus;
  if (isConflict) status = 'unmerged';
  else if (index === 'R' || worktree === 'R') status = 'renamed';
  else if (index === 'C' || worktree === 'C') status = 'copied';
  else if (index === 'A' || worktree === 'A') status = 'added';
  else if (index === 'D' || worktree === 'D') status = 'deleted';
  else if (index === 'T' || worktree === 'T') status = 'type-changed';
  else status = 'modified';
  return { path: filePath, origPath: undefined, index, worktree, status, conflicted: isConflict };
}

export function parseRefs(raw: string): GitRef[] {
  const refs: GitRef[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    const [refName, objectName, peeled, head, upstream, track, subject, authorEmail] = line.split('\0');
    if (!refName) continue;
    if (refName === 'refs/stash' || refName.startsWith('refs/notes/') || refName.startsWith('refs/bisect/')) {
      continue;
    }
    let kind: GitRef['kind'];
    let name: string;
    if (refName.startsWith('refs/heads/')) {
      kind = 'local';
      name = refName.slice('refs/heads/'.length);
    } else if (refName.startsWith('refs/remotes/')) {
      if (refName.endsWith('/HEAD')) continue;
      kind = 'remote';
      name = refName.slice('refs/remotes/'.length);
    } else if (refName.startsWith('refs/tags/')) {
      kind = 'tag';
      name = refName.slice('refs/tags/'.length);
    } else {
      continue;
    }
    const sha = peeled && peeled.length > 0 ? peeled : (objectName ?? '');
    const ahead = Number(/ahead (\d+)/.exec(track ?? '')?.[1] ?? 0);
    const behind = Number(/behind (\d+)/.exec(track ?? '')?.[1] ?? 0);
    refs.push({
      name,
      fullName: refName,
      kind,
      sha,
      isCurrent: head === '*',
      upstream: upstream || undefined,
      ahead,
      behind,
      subject: subject || undefined,
      authorEmail: authorEmail ? authorEmail.replace(/^<|>$/g, '') : undefined,
    });
  }
  return refs;
}

export function parseLog(
  raw: string,
  refs: GitRef[],
  head: string | null,
): import('@lattice/protocol').GitCommit[] {
  const bySha = new Map<string, GitRef[]>();
  for (const ref of refs) {
    const list = bySha.get(ref.sha);
    if (list) list.push(ref);
    else bySha.set(ref.sha, [ref]);
  }

  const commits: import('@lattice/protocol').GitCommit[] = [];
  for (const record of raw.split('\x1e')) {
    const normalized = record.replace(/^\n/, '');
    if (!normalized.trim()) continue;
    const [sha, parents, author, email, authorTime, commitTime, subject, body] = normalized.split('\0');
    if (!sha) continue;
    const labels = (bySha.get(sha) ?? [])
      .map((ref) => ({ name: ref.name, kind: ref.kind }))
      .sort((a, b) => kindRank(a.kind) - kindRank(b.kind));
    if (sha === head) labels.unshift({ name: 'HEAD', kind: 'head' });
    commits.push({
      sha,
      parents: parents ? parents.split(' ').filter(Boolean) : [],
      author: author ?? '',
      email: email ?? '',
      authorTime: Number(authorTime ?? 0),
      commitTime: Number(commitTime ?? 0),
      subject: subject ?? '',
      body: (body ?? '').replace(/\n+$/, ''),
      refs: dedupeLabels(labels),
    });
  }
  return commits;
}

function kindRank(kind: GitRef['kind']): number {
  return kind === 'head' ? 0 : kind === 'local' ? 1 : kind === 'remote' ? 2 : 3;
}

function dedupeLabels(
  labels: { name: string; kind: GitRef['kind'] }[],
): { name: string; kind: GitRef['kind'] }[] {
  const seen = new Set<string>();
  return labels.filter((label) => {
    const key = `${label.kind}:${label.name}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function parseStashList(raw: string): GitStashEntry[] {
  const entries: GitStashEntry[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    const [ref, sha, time, message] = line.split('\0');
    if (!ref) continue;
    const index = Number(/stash@\{(\d+)\}/.exec(ref)?.[1] ?? 0);
    entries.push({ index, ref, sha: sha ?? '', time: Number(time ?? 0), message: message ?? '' });
  }
  return entries;
}

export function parseBlame(raw: string): GitBlameLine[] {
  const lines: GitBlameLine[] = [];
  let current: GitBlameLine | null = null;
  for (const line of raw.split('\n')) {
    const header = /^([0-9a-f]{40}) (\d+) (\d+)(?: (\d+))?$/.exec(line);
    if (header) {
      current = {
        sha: header[1]!,
        line: Number(header[3]),
        originalLine: Number(header[2]),
        author: '',
        email: '',
        time: 0,
        summary: '',
        content: '',
        uncommitted: header[1] === '0000000000000000000000000000000000000000',
      };
      continue;
    }
    if (!current) continue;
    if (line.startsWith('author ')) current.author = line.slice('author '.length);
    else if (line.startsWith('author-mail '))
      current.email = line.slice('author-mail '.length).replace(/[<>]/g, '');
    else if (line.startsWith('author-time ')) current.time = Number(line.slice('author-time '.length));
    else if (line.startsWith('summary ')) current.summary = line.slice('summary '.length);
    else if (line.startsWith('\t')) {
      current.content = line.slice(1);
      lines.push(current);
      current = null;
    }
  }
  return lines;
}

export function parseNameStatusZ(raw: string): GitCommitFile[] {
  const parts = raw.split('\0');
  const files: GitCommitFile[] = [];
  let i = 0;
  while (i < parts.length) {
    const statusToken = parts[i++];
    if (!statusToken) continue;
    const letter = statusToken[0] ?? 'M';
    if (letter === 'R' || letter === 'C') {
      const origPath = parts[i++];
      const newPath = parts[i++];
      if (!origPath || !newPath) continue;
      files.push({
        path: newPath,
        origPath,
        status: letter === 'R' ? 'renamed' : 'copied',
        additions: null,
        deletions: null,
        binary: false,
      });
    } else {
      const filePath = parts[i++];
      if (!filePath) continue;
      files.push({
        path: filePath,
        status: statusFromLetter(letter),
        additions: null,
        deletions: null,
        binary: false,
      });
    }
  }
  return files;
}

function statusFromLetter(letter: string): GitChangeStatus {
  switch (letter) {
    case 'A':
      return 'added';
    case 'D':
      return 'deleted';
    case 'R':
      return 'renamed';
    case 'C':
      return 'copied';
    case 'T':
      return 'type-changed';
    case 'U':
      return 'unmerged';
    default:
      return 'modified';
  }
}

interface Numstat {
  additions: number | null;
  deletions: number | null;
  binary: boolean;
}

export function parseNumstat(raw: string): Map<string, Numstat> {
  const stats = new Map<string, Numstat>();
  const parts = raw.split('\0');
  for (let index = 0; index < parts.length; index++) {
    const record = parts[index];
    if (!record) continue;
    const [add, del, ...rest] = record.split('\t');
    let filePath = rest.join('\t');
    if (!filePath) {
      // With -z, a rename writes its old and new paths as two extra NUL fields.
      const oldPath = parts[++index];
      const newPath = parts[++index];
      if (!oldPath || !newPath) continue;
      filePath = newPath;
    }
    const binary = add === '-' || del === '-';
    stats.set(filePath, {
      additions: binary ? null : Number(add ?? 0),
      deletions: binary ? null : Number(del ?? 0),
      binary,
    });
  }
  return stats;
}

export function parseRemotes(raw: string): { name: string; url: string }[] {
  const remotes = new Map<string, string>();
  for (const line of raw.split('\n')) {
    // Local URLs can contain spaces, and a partial clone adds its filter at the end.
    const match = /^(\S+)\s+(.+?)\s+\((fetch|push)\)(?:\s+\[.*\])?$/.exec(line.trim());
    if (!match) continue;
    if (match[3] === 'fetch') remotes.set(match[1]!, match[2]!);
  }
  return [...remotes.entries()].map(([name, url]) => ({ name, url }));
}

async function detectOperation(gitDir: string): Promise<GitOperation> {
  if (!gitDir) return null;
  const exists = async (name: string) => {
    try {
      await fs.access(path.join(gitDir, name));
      return true;
    } catch {
      return false;
    }
  };
  if (await exists('MERGE_HEAD')) return 'merge';
  if ((await exists('rebase-merge')) || (await exists('rebase-apply'))) return 'rebase';
  if (await exists('CHERRY_PICK_HEAD')) return 'cherry-pick';
  if (await exists('REVERT_HEAD')) return 'revert';
  return null;
}

function failure(result: GitCommandResult, command: string): GitActionResult {
  const detail = result.stderr.trim() || result.stdout.trim();
  return { ok: false, message: detail.split('\n')[0] || 'Git command failed.', stderr: detail || command };
}

/** The message for each step that opens an editor. A squash chain opens it once, at its last step. */
function rebaseMessages(steps: GitRebaseStep[]): Array<[sha: string, message: string]> {
  const messages: Array<[string, string]> = [];
  let chain: string | undefined;
  for (const step of steps) {
    if (step.action === 'drop') continue;
    if (step.action === 'squash') chain = step.message ?? chain;
    else if (step.action !== 'fixup') chain = undefined;
    const message = step.action === 'reword' ? step.message : chain;
    if (message !== undefined) messages.push([step.sha, message]);
  }
  return messages;
}

function uniquePaths(entries: GitPathParam[]): string[] {
  const paths = new Set<string>();
  for (const entry of entries) {
    if (entry.path) paths.add(entry.path);
    if (entry.origPath) paths.add(entry.origPath);
  }
  return [...paths];
}

function diffPathArgs(filePath: string, origPath?: string): string[] {
  const args = [filePath];
  if (origPath && origPath !== filePath) args.push(origPath);
  return args;
}

/** Git reads names like `[id].tsx` or `:name` as patterns; this marks them as plain names. */
function literalPath(file: string): string {
  return /^:|[*?[\\]/.test(file) ? `:(literal)${file}` : file;
}

/** Windows allows about 32,000 characters per command line, other systems far more. */
const MAX_PATH_BYTES = process.platform === 'win32' ? 24_000 : 400_000;

export function batchPaths(paths: string[], limit = MAX_PATH_BYTES): string[][] {
  const batches: string[][] = [];
  let size = limit;
  for (const file of new Set(paths.filter(Boolean))) {
    const spec = literalPath(file);
    // Room for the separator and quotes.
    const length = Buffer.byteLength(spec) + 3;
    if (size + length > limit) {
      batches.push([]);
      size = 0;
    }
    batches.at(-1)!.push(spec);
    size += length;
  }
  return batches;
}

/** A part of a file takes only its lines along, not a changed executable bit. */
function withoutMode(diff: FileDiff): FileDiff {
  return { ...diff, patchPrefix: diff.patchPrefix.replace(/^(?:old|new) mode \d+\n/gm, '') };
}

function hasHunks(diff: FileDiff, ids: string[]): boolean {
  return ids.every((id) => diff.hunks.some((hunk) => hunk.id === id));
}

/** An absolute path below the repository root, or null. The root itself is never a valid target. */
function safeJoin(root: string, relative: string): string | null {
  const resolved = path.resolve(root, relative);
  const inside = path.relative(path.resolve(root), resolved);
  if (!inside || inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside))
    return null;
  return resolved;
}

async function exists(target: string): Promise<boolean> {
  return (await fs.lstat(target).catch(() => null)) !== null;
}

async function isSameFile(first: string, second: string): Promise<boolean> {
  const [a, b] = await Promise.all(
    [first, second].map((file) => fs.lstat(file, { bigint: true }).catch(() => null)),
  );
  return !!a && !!b && a.ino === b.ino && a.dev === b.dev;
}

async function synthesizeUntrackedDiff(root: string, relative: string): Promise<FileDiff | null> {
  const target = safeJoin(root, relative);
  if (!target) return null;
  try {
    const stat = await fs.stat(target);
    if (!stat.isFile() || stat.size > 5 * 1024 * 1024) return null;
    const buffer = await fs.readFile(target);
    if (buffer.includes(0)) return null;
    const text = buffer.toString('utf8');
    const hasFinalNewline = text.endsWith('\n');
    const lines = (hasFinalNewline ? text.slice(0, -1) : text).split('\n');
    const mode = stat.mode & 0o111 ? '100755' : '100644';
    const header = [
      `diff --git a/${relative} b/${relative}`,
      `new file mode ${mode}`,
      '--- /dev/null',
      `+++ b/${relative}`,
    ];
    if (text.length === 0) {
      header.push('@@ -0,0 +1,0 @@');
      return parseUnifiedDiff(header.join('\n'))[0] ?? null;
    }
    header.push(`@@ -0,0 +1,${lines.length} @@`);
    for (const line of lines) header.push(`+${line}`);
    if (!hasFinalNewline) header.push('\\ No newline at end of file');
    return parseUnifiedDiff(header.join('\n'))[0] ?? null;
  } catch {
    return null;
  }
}

export { unquotePath };
