import type { EditorTheme } from './theme';
import type { UiConfig } from './ui';

export type GitChangeStatus =
  'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'type-changed' | 'unmerged' | 'untracked';

export interface GitStatusEntry {
  path: string;
  origPath?: string;
  /** Raw staged status character from `git status --porcelain=v2` ('.' when unchanged). */
  index: string;
  /** Raw worktree status character from `git status --porcelain=v2` ('.' when unchanged). */
  worktree: string;
  status: GitChangeStatus;
  conflicted: boolean;
}

export type GitRefKind = 'head' | 'local' | 'remote' | 'tag';

export interface GitRef {
  name: string;
  fullName: string;
  kind: GitRefKind;
  sha: string;
  isCurrent: boolean;
  upstream?: string;
  ahead: number;
  behind: number;
  subject?: string;
  authorEmail?: string;
}

export interface GitRefLabel {
  name: string;
  kind: GitRefKind;
}

export interface GitCommit {
  sha: string;
  parents: string[];
  author: string;
  email: string;
  authorTime: number;
  commitTime: number;
  subject: string;
  body: string;
  refs: GitRefLabel[];
}

export interface GitReflogEntry {
  sha: string;
  /** `HEAD@{3}` as shown in the tool window. */
  selector: string;
  /** `commit`, `checkout`, `reset`, `rebase`, … */
  action: string;
  /** The full reflog subject, including the action prefix. */
  subject: string;
  time: number;
}

export type GitOperation = 'merge' | 'rebase' | 'cherry-pick' | 'revert' | null;

export interface GitRemote {
  name: string;
  url: string;
}

export interface GitUser {
  name: string;
  email: string;
}

export interface GitRepoState {
  isRepo: boolean;
  root: string;
  name: string;
  head: string | null;
  branch: string | null;
  detached: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  entries: GitStatusEntry[];
  refs: GitRef[];
  stashCount: number;
  operation: GitOperation;
  conflicted: boolean;
  remotes: GitRemote[];
  user: GitUser | null;
  hasCommits: boolean;
  /** Contents of the repository's configured `commit.template`, when present. */
  commitTemplate?: string | null;
}

export type GitAutoFetchMode = 'off' | 'default' | 'all';
export type GitAutoFetchTags = 'auto' | 'all' | 'none';

export interface GitAutoFetchConfig {
  mode: GitAutoFetchMode;
  /** Seconds between automatic fetches while the window is focused. */
  interval: number;
  prune: boolean;
  tags: GitAutoFetchTags;
}

export interface GitAutoFetchStatus {
  running: boolean;
  /** Epoch milliseconds of the last finished attempt, success or failure. */
  lastAttemptAt: number | null;
  lastSuccessAt: number | null;
  lastError: string | null;
  /** Epoch milliseconds of the next scheduled attempt; null while paused. */
  nextRunAt: number | null;
}

export const DEFAULT_AUTO_FETCH_CONFIG: GitAutoFetchConfig = {
  mode: 'default',
  interval: 180,
  prune: true,
  tags: 'auto',
};

export const AUTO_FETCH_MIN_INTERVAL = 15;
export const AUTO_FETCH_MAX_INTERVAL = 86_400;

export function normalizeAutoFetchConfig(input?: Partial<GitAutoFetchConfig> | null): GitAutoFetchConfig {
  const mode: GitAutoFetchMode =
    input?.mode === 'off' || input?.mode === 'all' || input?.mode === 'default'
      ? input.mode
      : DEFAULT_AUTO_FETCH_CONFIG.mode;
  const rawInterval = Number(input?.interval);
  const interval = Number.isFinite(rawInterval)
    ? Math.max(AUTO_FETCH_MIN_INTERVAL, Math.min(AUTO_FETCH_MAX_INTERVAL, Math.round(rawInterval)))
    : DEFAULT_AUTO_FETCH_CONFIG.interval;
  const tags: GitAutoFetchTags =
    input?.tags === 'auto' || input?.tags === 'all' || input?.tags === 'none'
      ? input.tags
      : DEFAULT_AUTO_FETCH_CONFIG.tags;
  return {
    mode,
    interval,
    prune: typeof input?.prune === 'boolean' ? input.prune : DEFAULT_AUTO_FETCH_CONFIG.prune,
    tags,
  };
}

/** Human fetch interval: "45 sec", "3 min", "1 hr 30 min". */
export function formatAutoFetchInterval(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total} sec`;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  const parts: string[] = [];
  if (hours) parts.push(`${hours} hr`);
  if (minutes) parts.push(`${minutes} min`);
  if (rest && !hours) parts.push(`${rest} sec`);
  return parts.join(' ') || '0 sec';
}

export interface GitConfig {
  logLimit: number;
  pullMode: 'merge' | 'rebase' | 'ff-only';
  confirmDestructive: boolean;
  runHooks: boolean;
  autoFetch: GitAutoFetchConfig;
  hosting: GitHostingConfig;
  ui: UiConfig;
}

/** How the merge request and pipeline lists load. */
export interface GitHostingConfig {
  /** Seconds between refreshes while a pipeline runs; 0 refreshes only on request. */
  refreshInterval: number;
  /** Merge requests and pipelines to load, the most recent first. */
  limit: number;
  /** Merge requests shown first: all of them, or the user's own and those waiting for them. */
  reviewFilter: 'all' | 'mine';
  /** Merge requests shown first, by state. */
  reviewState: GitReviewState | 'all';
  /** Pipelines shown first: of every branch, or of the current one. */
  pipelineBranch: 'all' | 'current';
}

export const DEFAULT_HOSTING_CONFIG: GitHostingConfig = {
  refreshInterval: 15,
  limit: 30,
  reviewFilter: 'all',
  reviewState: 'open',
  pipelineBranch: 'all',
};

export function normalizeHostingConfig(input?: Partial<GitHostingConfig> | null): GitHostingConfig {
  const interval = Number(input?.refreshInterval);
  const limit = Number(input?.limit);
  return {
    refreshInterval: Number.isFinite(interval)
      ? Math.max(0, Math.min(3600, Math.round(interval)))
      : DEFAULT_HOSTING_CONFIG.refreshInterval,
    limit: Number.isFinite(limit)
      ? Math.max(5, Math.min(100, Math.round(limit)))
      : DEFAULT_HOSTING_CONFIG.limit,
    reviewFilter: input?.reviewFilter === 'mine' ? 'mine' : 'all',
    reviewState:
      input?.reviewState === 'merged' || input?.reviewState === 'closed' || input?.reviewState === 'all'
        ? input.reviewState
        : 'open',
    pipelineBranch: input?.pipelineBranch === 'current' ? 'current' : 'all',
  };
}

export type GitHostingKind = 'github' | 'gitlab';

/** A remote whose server Lattice can read merge requests and pipelines from. */
export interface GitHostingProject {
  remote: string;
  kind: GitHostingKind;
  /** Web host, with the port when it is not the default one. */
  host: string;
  /** `owner/repo`, or `group/subgroup/project` on GitLab. */
  path: string;
  webUrl: string;
  /** Where to create a token; absent where the editor signs in, as for github.com. */
  tokenUrl?: string;
}

/** Closed means closed without a merge, as GitLab counts it. */
export type GitReviewState = 'open' | 'merged' | 'closed';

export interface GitMergeRequest {
  number: number;
  title: string;
  state: GitReviewState;
  url: string;
  author: string;
  sourceBranch: string;
  targetBranch: string;
  /** The source branch lives in another repository. */
  fork: boolean;
  draft: boolean;
  /** Seconds since the epoch. */
  updated: number;
  labels: string[];
  /** Written by, assigned to or waiting for a review from the signed-in user. */
  mine: boolean;
}

export type GitPipelineStatus =
  'running' | 'pending' | 'success' | 'failed' | 'canceled' | 'skipped' | 'manual';

export interface GitPipeline {
  id: number;
  url: string;
  status: GitPipelineStatus;
  /** Branch or tag. */
  ref: string;
  sha: string;
  /** Workflow or pipeline name, or the commit's subject. */
  title: string;
  /** What started it: push, merge_request_event, schedule… */
  source: string;
  user?: string;
  /** Seconds since the epoch. */
  created: number;
}

/** One job of a pipeline; GitHub has no stages, so its jobs share one. */
export interface GitPipelineJob {
  id: number;
  name: string;
  stage: string;
  status: GitPipelineStatus;
  url: string;
  /** Seconds it ran, when it has run. */
  duration?: number;
  /** A failure that does not fail the pipeline. */
  allowFailure?: boolean;
}

export interface GitHostingParams {
  /** Remote to read; the current branch's remote or `origin` when absent. */
  remote?: string;
  list: 'reviews' | 'pipelines';
  /** Merge requests in this state; open ones when absent. */
  state?: GitReviewState | 'all';
  /** Pipelines of this branch only. */
  branch?: string;
}

export interface GitHostingResult {
  /** Every remote on a server Lattice can read. */
  projects: GitHostingProject[];
  project: GitHostingProject | null;
  /** `signin`: the server needs a token or a sign-in first. */
  state: 'ok' | 'signin' | 'none';
  /**
   * Why a sign-in is needed: the requests allowed without one are used up, the project is
   * private or missing, or the server refused the saved token.
   */
  reason?: 'limit' | 'private' | 'refused';
  /** When requests without a sign-in are allowed again, in seconds since the epoch. */
  resetAt?: number;
  /** The signed-in user. */
  user?: string;
  reviews?: GitMergeRequest[];
  pipelines?: GitPipeline[];
}

/** A merge request to check out or compare. */
export interface GitReviewParams {
  remote: string;
  number: number;
  sourceBranch: string;
  targetBranch: string;
  fork: boolean;
  state: GitReviewState;
}

export interface GitReviewFetchResult extends GitActionResult {
  /** The revisions to compare once fetched: the target branch and the merge request's head. */
  base?: string;
  head?: string;
}

export type GitOpenViewPayload =
  { kind: 'blame'; path: string } | { kind: 'history'; path: string } | { kind: 'commit'; sha: string };

/** Commit text that is not committed yet; the host keeps it per repository. */
export interface GitCommitDraft {
  message: string;
  amend: boolean;
  author: string;
  /** HEAD when it was saved: `amend` is only meant for this commit. */
  head: string | null;
}

export interface GitSaveDraftParams {
  root: string;
  /** Null when there is nothing left to keep. */
  draft: GitCommitDraft | null;
}

export interface GitInitPayload {
  state: GitRepoState | null;
  draft?: GitCommitDraft;
  config: GitConfig;
  version?: string;
  view?: GitOpenViewPayload;
  /** Active editor theme, so the diff can colour code like the editor does. */
  theme?: EditorTheme;
  /** Current background fetch state, so the fetch menu starts in sync. */
  autoFetch?: GitAutoFetchStatus;
}

/** A branch whose history contains the selected commit. */
export interface GitContainingBranch {
  name: string;
  kind: 'local' | 'remote';
  /** The branch HEAD currently points at. */
  isCurrent?: boolean;
}

/** `git openFile`: a worktree path, optionally opening the read-only revision at `sha`. */
export interface GitOpenFileParams {
  path: string;
  sha?: string;
  /** Open the content as it was at `sha` instead of the worktree file. */
  revision?: boolean;
}

export interface GitLogParams {
  limit: number;
  /** Include every ref instead of only the current branch's history. */
  all?: boolean;
  /** Only commits that the upstream does not have yet (`@{upstream}..HEAD`). */
  unpushed?: boolean;
  branch?: string;
  path?: string;
  author?: string;
  since?: string;
  until?: string;
  firstParent?: boolean;
  noMerges?: boolean;
  sort?: 'topo' | 'date';
}

export interface GitLogResult {
  commits: GitCommit[];
  refs: GitRef[];
  hasMore: boolean;
}

export interface GitCommitFilesParams {
  sha: string;
  /** Show the diff against this parent instead of the first parent. */
  parent?: string;
}

export interface GitCommitFile {
  path: string;
  origPath?: string;
  status: GitChangeStatus;
  additions: number | null;
  deletions: number | null;
  binary: boolean;
}

export interface GitPathParam {
  path: string;
  origPath?: string;
}

export interface GitDiscardParams {
  path: string;
  origPath?: string;
  /** 'all' reverts index and worktree, 'worktree' only reverts unstaged changes. */
  scope?: 'all' | 'worktree';
}

export interface GitDiscardManyEntry extends GitPathParam {
  /** Per-entry override of the batch scope. */
  scope?: 'all' | 'worktree';
}

export interface GitDiscardManyParams {
  entries: GitDiscardManyEntry[];
  scope?: 'all' | 'worktree';
}

/** Resolve a conflicted file by taking one side and staging the result. */
export interface GitResolveConflictParams {
  path: string;
  side: 'ours' | 'theirs';
}

export interface GitFileDiffParams {
  path: string;
  origPath?: string;
  scope: 'worktree' | 'staged' | 'commit' | 'compare';
  sha?: string;
  /** Commit diff parent override (merge commits). */
  parent?: string;
  /** Compare scope: left side ref and right side ref or working tree. */
  base?: string;
  head?: string;
  workingTree?: boolean;
  /** Compare scope: the working tree on the left, `base` on the right. */
  reverse?: boolean;
  /** Compare scope: only what `head` changed since it split from `base` (`base...head`). */
  mergeBase?: boolean;
}

export interface GitHunkSelection {
  path: string;
  origPath?: string;
  hunkIds: string[];
}

export interface GitLineSelection {
  path: string;
  origPath?: string;
  hunks: Array<{ hunkId: string; lines: number[] }>;
}

export interface GitCommitParams {
  message: string;
  amend?: boolean;
  signoff?: boolean;
  push?: boolean;
  /** Override the author (`Name <email>`). */
  author?: string;
  /** Skip pre-commit and commit-msg hooks. */
  noVerify?: boolean;
  /** Commit only these paths (`git commit --only -- …`). */
  paths?: GitPathParam[];
}

export interface GitPushParams {
  forceWithLease?: boolean;
  setUpstream?: boolean;
  tags?: boolean;
  /** Push every tag (`--tags`). */
  allTags?: boolean;
  remote?: string;
  branch?: string;
}

export interface GitPullParams {
  rebase?: boolean;
  mode?: 'merge' | 'rebase' | 'ff-only';
}

export interface GitCheckoutParams {
  ref: string;
  /** Create a new branch at `ref` when set. */
  newBranch?: string;
}

export interface GitBranchParams {
  name: string;
  startPoint?: string;
  checkout?: boolean;
}

export interface GitDeleteBranchParams {
  name: string;
  force?: boolean;
  remote?: string;
  remoteBranch?: string;
}

export interface GitDeleteBranchesParams {
  names: string[];
  force?: boolean;
}

export interface GitRenameBranchParams {
  from: string;
  to: string;
}

export interface GitMergeParams {
  ref: string;
  noFf?: boolean;
}

export interface GitRebaseParams {
  ref: string;
}

export interface GitResetParams {
  sha: string;
  mode: 'soft' | 'mixed' | 'hard' | 'keep';
}

export interface GitStashParams {
  action: 'push' | 'pop' | 'apply' | 'drop' | 'list';
  message?: string;
  /** The stash to pop, apply or drop. */
  sha?: string;
  includeUntracked?: boolean;
}

export interface GitTagParams {
  name: string;
  sha?: string;
  message?: string;
}

export interface GitStashEntry {
  index: number;
  ref: string;
  message: string;
  sha: string;
  time: number;
}

export interface GitBlameLine {
  line: number;
  sha: string;
  author: string;
  email: string;
  time: number;
  summary: string;
  originalLine: number;
  content: string;
  uncommitted: boolean;
}

export interface GitBlameResult {
  path: string;
  lines: GitBlameLine[];
}

export interface GitFileHistoryEntry {
  sha: string;
  subject: string;
  author: string;
  time: number;
  status: string;
}

export interface GitFileHistoryResult {
  path: string;
  entries: GitFileHistoryEntry[];
}

export interface GitActionResult {
  ok: boolean;
  /** Set when the commit exists although a later step failed. */
  committed?: boolean;
  message?: string;
  stderr?: string;
  /** Present when `git/undo` can reverse the action. */
  undo?: string;
}

/** Figures about the history of the current branch. */
export interface GitInsights {
  authors: { name: string; email: string }[];
  /** Commits of the last year, newest first: time in seconds and position in `authors`. */
  commits: [time: number, author: number][];
  /** Files with the most commits in the last 90 days. */
  files: { path: string; commits: number }[];
  /** There are more commits than were read. */
  truncated: boolean;
}

/** History editing actions that rewrite local unpushed commits. */
export interface GitFixupParams {
  sha: string;
  target: string;
}

export interface GitSquashParams {
  shas: string[];
  message: string;
}

export interface GitDropParams {
  shas: string[];
}

export interface GitRebaseStep {
  sha: string;
  action: 'pick' | 'reword' | 'squash' | 'fixup' | 'drop';
  message?: string;
}

export interface GitRebasePlanParams {
  /** Exclusive base commit; omitted with `root` for rebasing from the first commit. */
  base?: string;
  root?: boolean;
}

export interface GitRebaseCommit {
  sha: string;
  subject: string;
  author: string;
  time: number;
}

export interface GitRebasePlan {
  base?: string;
  root: boolean;
  commits: GitRebaseCommit[];
}

export interface GitInteractiveRebaseParams {
  base?: string;
  root: boolean;
  steps: GitRebaseStep[];
}

/** Patches from commits and local changes. */
export interface GitPatchParams {
  scope: 'commit' | 'local' | 'staged';
  sha?: string;
  paths?: GitPathParam[];
}

export interface GitSaveFileParams {
  suggestedName: string;
  content: string;
}

export interface GitSaveFileResult {
  ok: boolean;
  path?: string;
  cancelled?: boolean;
}

export interface GitApplyPatchResult extends GitActionResult {
  cancelled?: boolean;
}

export interface GitCompareParams {
  base: string;
  head?: string;
  workingTree?: boolean;
  /** The working tree on the left, `base` on the right. */
  reverse?: boolean;
  /** Only what `head` changed since it split from `base` (`base...head`), as a merge request shows it. */
  mergeBase?: boolean;
}

export interface GitCompareResult {
  base: string;
  head?: string;
  workingTree?: boolean;
  files: GitCommitFile[];
}

export interface GitWorktree {
  path: string;
  head: string | null;
  branch: string | null;
  isMain: boolean;
  detached: boolean;
  locked?: boolean;
  prunable?: boolean;
}

export interface GitWorktreeAddParams {
  path: string;
  branch: string;
  create?: boolean;
}

export interface GitWorktreeRemoveParams {
  path: string;
  force?: boolean;
}

export interface GitConsoleEntry {
  id: number;
  command: string;
  output: string;
  code: number;
  time: number;
  durationMs: number;
}

export interface GitFileChangesParams {
  sha: string;
  path: string;
  origPath?: string;
}

export interface GitAddRemoteParams {
  name: string;
  url: string;
}
